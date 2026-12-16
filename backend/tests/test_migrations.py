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


def test_migrate_database_upgrades_realistic_version_one_schema_directly():
    async def exercise():
        connection = await apsw.Connection.as_async(":memory:")
        try:
            await connection.execute("PRAGMA foreign_keys = ON")
            async for _ in await connection.execute(
                """
                CREATE TABLE users (
                    id TEXT PRIMARY KEY,
                    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
                    password_hash TEXT NOT NULL,
                    role TEXT NOT NULL CHECK (role IN ('family', 'operator')),
                    created_at TEXT NOT NULL
                );
                CREATE TABLE sessions (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL REFERENCES users(id),
                    token_hash TEXT NOT NULL UNIQUE,
                    expires_at TEXT NOT NULL,
                    revoked_at TEXT
                );
                CREATE TABLE disasters (
                    id TEXT PRIMARY KEY,
                    type TEXT NOT NULL,
                    name TEXT NOT NULL,
                    status TEXT NOT NULL,
                    affected_area TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE families (
                    id TEXT PRIMARY KEY,
                    owner_user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
                    disaster_id TEXT NOT NULL REFERENCES disasters(id),
                    adults INTEGER NOT NULL CHECK (adults >= 0),
                    children INTEGER NOT NULL CHECK (children >= 0),
                    latitude REAL NOT NULL,
                    longitude REAL NOT NULL,
                    needs_json TEXT NOT NULL,
                    resources_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE shelters (
                    id TEXT PRIMARY KEY,
                    disaster_id TEXT NOT NULL REFERENCES disasters(id),
                    name TEXT NOT NULL,
                    address TEXT NOT NULL,
                    latitude REAL NOT NULL,
                    longitude REAL NOT NULL,
                    status TEXT NOT NULL,
                    capacity_json TEXT NOT NULL,
                    capabilities_json TEXT NOT NULL,
                    resources_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE plans (
                    id TEXT PRIMARY KEY,
                    family_id TEXT NOT NULL REFERENCES families(id),
                    version INTEGER NOT NULL,
                    plan_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE (family_id, version)
                );
                CREATE TABLE shelter_capacity_budgets (
                    shelter_id TEXT PRIMARY KEY REFERENCES shelters(id) ON DELETE CASCADE,
                    allocation_budget INTEGER NOT NULL CHECK (allocation_budget >= 0)
                );
                CREATE TABLE current_assignments (
                    family_id TEXT PRIMARY KEY REFERENCES families(id) ON DELETE CASCADE,
                    disaster_id TEXT NOT NULL REFERENCES disasters(id) ON DELETE CASCADE,
                    shelter_id TEXT REFERENCES shelters(id) ON DELETE SET NULL,
                    people INTEGER NOT NULL CHECK (people >= 0),
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE disaster_updates (
                    id TEXT PRIMARY KEY,
                    disaster_id TEXT NOT NULL REFERENCES disasters(id),
                    title TEXT NOT NULL,
                    message TEXT NOT NULL,
                    severity TEXT NOT NULL,
                    published_at TEXT NOT NULL
                );
                INSERT INTO users VALUES ('owner', 'owner@example.com', 'unused', 'family', '2026-01-01');
                INSERT INTO disasters VALUES ('disaster', 'hurricane', 'Storm', 'active', 'County', '2026-01-01');
                INSERT INTO families VALUES ('family', 'owner', 'disaster', 2, 0, 26.3, -81.5, '{}', '{}', '2026-01-01', '2026-01-01');
                INSERT INTO shelters VALUES ('shelter', 'disaster', 'Shelter', 'Road', 26.3, -81.5, 'open', '{"total_people": 10, "available_people": 10}', '{}', '{}', '2026-01-01');
                INSERT INTO disaster_updates VALUES ('update', 'disaster', 'Boil water', 'Boil it.', 'warning', '2026-11-07T00:00:00Z');
                PRAGMA user_version = 1;
                """
            ):
                pass

            await migrate_database(connection)
            await migrate_database(connection)

            assert await (await connection.execute("PRAGMA user_version")).fetchone() == (6,)
            tables = {
                row[0]
                async for row in await connection.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'"
                )
            }
            assert {
                "activity",
                "broadcast_targets",
                "hurricane_status",
                "demo_seed",
                "shelter_capacity_budgets",
                "current_assignments",
            } <= tables
            activity = await (
                await connection.execute(
                    "SELECT id, summary, ref_kind, ref_id FROM activity WHERE ref_id = 'update'"
                )
            ).fetchone()
            assert activity == (
                "act_backfill_update",
                "Broadcast sent: Boil water",
                "update",
                "update",
            )
            await connection.execute(
                "INSERT INTO broadcast_targets VALUES ('update', '{\"type\": \"all\"}')"
            )
            assert await (await connection.execute("PRAGMA foreign_key_check")).fetchall() == []
        finally:
            await connection.aclose()

    asyncio.run(exercise())


def test_migrate_database_rolls_back_all_pending_migrations_on_failure(monkeypatch):
    import haven.migrations as migrations

    original = migrations._MIGRATIONS
    failing = (
        original[0],
        (
            2,
            "CREATE TABLE partial_step (id INTEGER); "
            "INSERT INTO table_that_does_not_exist VALUES (1);",
        ),
    )
    monkeypatch.setattr(migrations, "_MIGRATIONS", failing)
    monkeypatch.setattr(migrations, "_LATEST_VERSION", 2)

    async def exercise():
        connection = await apsw.Connection.as_async(":memory:")
        try:
            await connection.execute("PRAGMA foreign_keys = ON")
            async for _ in await connection.execute(
                "CREATE TABLE disasters (id TEXT PRIMARY KEY); "
                "CREATE TABLE families (id TEXT PRIMARY KEY); "
                "CREATE TABLE shelters (id TEXT PRIMARY KEY, capacity_json TEXT NOT NULL);"
            ):
                pass
            with pytest.raises(apsw.Error):
                await migrate_database(connection)
            assert await (await connection.execute("PRAGMA user_version")).fetchone() == (0,)
            tables = {
                row[0]
                async for row in await connection.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'"
                )
            }
            assert "partial_step" not in tables
            assert "shelter_capacity_budgets" not in tables
            assert "current_assignments" not in tables
        finally:
            await connection.aclose()

    asyncio.run(exercise())
