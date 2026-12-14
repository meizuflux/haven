import asyncio
import json
import sqlite3

import apsw
import pytest

from haven.migrations import migrate_database
from haven.startup import initialize_database


def test_legacy_database_is_migrated_once_without_losing_data():
    async def exercise():
        connection = await apsw.Connection.as_async(":memory:")
        try:
            await connection.execute("PRAGMA foreign_keys = ON")
            async for _ in await connection.execute(
                "CREATE TABLE disasters (id TEXT PRIMARY KEY); "
                "CREATE TABLE families (id TEXT PRIMARY KEY); "
                "CREATE TABLE shelters (id TEXT PRIMARY KEY, capacity_json TEXT NOT NULL); "
                "INSERT INTO disasters VALUES ('disaster'); "
                "INSERT INTO families VALUES ('family'); "
                "INSERT INTO shelters VALUES ('shelter', '{\"total_people\": 10}');"
            ):
                pass

            await migrate_database(connection)
            await migrate_database(connection)

            version = await (await connection.execute("PRAGMA user_version")).fetchone()
            assert version == (6,)
            tables = await (
                await connection.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
                )
            ).fetchall()
            assert ("current_assignments",) in tables
            assert ("shelter_capacity_budgets",) in tables
            assert ("activity",) in tables
            assert ("broadcast_targets",) in tables
            assert ("hurricane_status",) in tables
            assert ("demo_seed",) in tables
            index = await (
                await connection.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'reports_family_created_idx'"
                )
            ).fetchone()
            assert index == ("reports_family_created_idx",)
            assert not {
                ("organizations",),
                ("resource_types",),
                ("inventory",),
                ("needs",),
                ("shipments",),
            } & set(tables)
            assert await (await connection.execute("SELECT id FROM disasters")).fetchone() == (
                "disaster",
            )
            assert await (await connection.execute("SELECT id FROM shelters")).fetchone() == (
                "shelter",
            )
        finally:
            await connection.aclose()

    asyncio.run(exercise())


def test_additive_household_fields_do_not_rewrite_legacy_json(tmp_path, monkeypatch):
    path = tmp_path / "legacy-json.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(path))
    asyncio.run(initialize_database())
    needs = {
        "pets": True,
        "immediate_medication": False,
        "medical_notes": "Recorded before structured requirements existed.",
        "accessibility_notes": None,
        "other_special_care": None,
    }
    capacity = {"total_people": 10, "available_people": 4}
    with sqlite3.connect(path) as connection:
        connection.execute(
            "INSERT INTO users VALUES ('owner', 'owner@example.com', 'unused', 'family', "
            "'2026-01-01')"
        )
        connection.execute(
            "INSERT INTO disasters VALUES ('disaster', 'flood', 'Flood', 'active', 'County', "
            "'2026-01-01')"
        )
        connection.execute(
            "INSERT INTO families VALUES ('family', 'owner', 'disaster', 2, 0, 28, -82, ?, "
            "'{\"has_car\": false}', '2026-01-01', '2026-01-01')",
            (json.dumps(needs),),
        )
        connection.execute(
            "INSERT INTO shelters VALUES ('shelter', 'disaster', 'Shelter', 'Road', 28, -82, "
            "'open', ?, '{}', '{}', '2026-01-01')",
            (json.dumps(capacity),),
        )
        connection.execute("DROP INDEX reports_family_created_idx")
        connection.execute("PRAGMA user_version = 5")

    asyncio.run(initialize_database())

    with sqlite3.connect(path) as connection:
        stored_needs = json.loads(
            connection.execute("SELECT needs_json FROM families").fetchone()[0]
        )
        assert stored_needs == needs
        stored_capacity = json.loads(
            connection.execute("SELECT capacity_json FROM shelters").fetchone()[0]
        )
        assert set(stored_capacity) == {"total_people", "available_people"}
        assert stored_capacity["total_people"] == 10
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 6
        assert connection.execute(
            "SELECT name FROM sqlite_master "
            "WHERE type = 'index' AND name = 'reports_family_created_idx'"
        ).fetchone() == ("reports_family_created_idx",)


def test_newer_schema_version_is_rejected():
    async def exercise():
        connection = await apsw.Connection.as_async(":memory:")
        try:
            await connection.execute("PRAGMA user_version = 99")
            with pytest.raises(RuntimeError, match="newer than supported"):
                await migrate_database(connection)
        finally:
            await connection.aclose()

    asyncio.run(exercise())


def test_startup_rejects_newer_schema_before_creating_tables(tmp_path, monkeypatch):
    path = tmp_path / "future.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(path))
    with sqlite3.connect(path) as connection:
        connection.execute("PRAGMA user_version = 99")

    with pytest.raises(RuntimeError, match="newer than supported"):
        asyncio.run(initialize_database())

    with sqlite3.connect(path) as connection:
        table_count = connection.execute(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table'"
        ).fetchone()[0]
    assert table_count == 0


def test_broadcasts_without_activity_are_backfilled():
    async def exercise():
        connection = await apsw.Connection.as_async(":memory:")
        try:
            async for _ in await connection.execute(
                "CREATE TABLE disasters (id TEXT PRIMARY KEY); "
                "CREATE TABLE families (id TEXT PRIMARY KEY); "
                "CREATE TABLE shelters (id TEXT PRIMARY KEY, capacity_json TEXT NOT NULL); "
                "INSERT INTO disasters VALUES ('disaster');"
            ):
                pass
            await migrate_database(connection)
            await connection.execute("PRAGMA user_version = 2")
            await connection.execute(
                "INSERT INTO disaster_updates VALUES "
                "('update', 'disaster', 'Boil water', 'Boil it.', 'warning', '2026-11-07T00:00:00Z')"
            )

            await migrate_database(connection)
            await migrate_database(connection)

            rows = await (
                await connection.execute(
                    "SELECT type, summary, ref_kind, ref_id, actor_name, created_at FROM activity"
                )
            ).fetchall()
            assert rows == [
                (
                    "update_published",
                    "Broadcast sent: Boil water",
                    "update",
                    "update",
                    "System",
                    "2026-11-07T00:00:00Z",
                )
            ]
        finally:
            await connection.aclose()

    asyncio.run(exercise())
