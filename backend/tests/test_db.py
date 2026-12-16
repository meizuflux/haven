import asyncio
import json
import os
import sqlite3

import apsw
import pytest

from haven.db import connect, initialize_schema, paths_alias
from haven.startup import initialize_database


def test_async_database_and_foreign_keys(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "async.sqlite3"))

    async def exercise():
        await initialize_schema()
        async with connect() as connection:
            values = [
                row[0] async for row in await connection.execute("SELECT 1 UNION ALL SELECT 2")
            ]
            assert values == [1, 2]
            with pytest.raises(apsw.ConstraintError):
                await connection.execute(
                    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)",
                    ("session", "missing-user", "hash", "2099-01-01"),
                )

    asyncio.run(exercise())


def test_startup_reconciles_legacy_plans_without_consuming_capacity_twice(tmp_path, monkeypatch):
    path = tmp_path / "legacy.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(path))
    asyncio.run(initialize_database())
    with sqlite3.connect(path) as connection:
        connection.execute(
            "INSERT INTO users VALUES ('owner', 'owner@example.com', 'unused', 'family', '2026-01-01')"
        )
        connection.execute(
            "INSERT INTO disasters VALUES ('disaster', 'flooding', 'Flood', 'active', 'County', '2026-01-01')"
        )
        connection.execute(
            "INSERT INTO families VALUES ('family', 'owner', 'disaster', 2, 1, 28, -82, '{}', '{}', '2026-01-01', '2026-01-01')"
        )
        connection.execute(
            "INSERT INTO shelters VALUES ('shelter', 'disaster', 'Shelter', 'Main Street', 28, -82, 'open', ?, ?, ?, '2026-01-01')",
            (
                json.dumps({"total_people": 5, "available_people": 5}),
                json.dumps({"child_friendly": True}),
                json.dumps({"food": "available", "water": "available"}),
            ),
        )
        connection.execute(
            "INSERT INTO plans VALUES ('legacy', 'family', 7, ?, '2026-01-01')",
            (json.dumps({"family_id": "family", "version": 7, "capacity_reserved": False}),),
        )

    asyncio.run(initialize_database())
    with sqlite3.connect(path) as connection:
        plan = json.loads(
            connection.execute(
                "SELECT plan_json FROM plans ORDER BY version DESC LIMIT 1"
            ).fetchone()[0]
        )
        assert plan["version"] == 8
        assert plan["capacity_reserved"] is True
        assert plan["shelter"]["id"] == "shelter"
        assert (
            json.loads(connection.execute("SELECT capacity_json FROM shelters").fetchone()[0])[
                "available_people"
            ]
            == 2
        )

    asyncio.run(initialize_database())
    with sqlite3.connect(path) as connection:
        assert connection.execute("SELECT MAX(version) FROM plans").fetchone()[0] == 8
        assert (
            json.loads(connection.execute("SELECT capacity_json FROM shelters").fetchone()[0])[
                "available_people"
            ]
            == 2
        )


def test_paths_alias_detects_resolved_symlink_and_inode_aliases(tmp_path):
    database = tmp_path / "database.sqlite3"
    database.write_bytes(b"sqlite")
    assert paths_alias(database, database)
    assert paths_alias(tmp_path / "nested" / ".." / "database.sqlite3", database)
    assert not paths_alias(database, tmp_path / "missing.sqlite3")
    symlink = tmp_path / "symlink.sqlite3"
    symlink.symlink_to(database)
    assert paths_alias(symlink, database)
    hardlink = tmp_path / "hardlink.sqlite3"
    os.link(database, hardlink)
    assert paths_alias(hardlink, database)


def test_initialize_schema_rolls_back_partial_schema_on_failure(tmp_path, monkeypatch):
    import haven.db as db_module

    database = tmp_path / "broken-schema.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(database))
    broken = tmp_path / "broken-schema.sql"
    broken.write_text(
        "CREATE TABLE should_rollback (id INTEGER); "
        "INSERT INTO table_that_does_not_exist VALUES (1);",
        encoding="utf-8",
    )
    monkeypatch.setattr(db_module, "SCHEMA", broken)
    with pytest.raises(apsw.Error):
        asyncio.run(initialize_schema())
    with sqlite3.connect(database) as connection:
        assert (
            connection.execute(
                "SELECT count(*) FROM sqlite_master "
                "WHERE type = 'table' AND name = 'should_rollback'"
            ).fetchone()[0]
            == 0
        )
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 0


def test_startup_skips_reconciliation_when_schema_and_plans_are_current(tmp_path, monkeypatch):
    import haven.startup as startup

    path = tmp_path / "current.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(path))
    asyncio.run(initialize_database())
    calls = []

    async def fake_recompute(connection, disaster_ids):
        calls.append(list(disaster_ids))
        return {}

    monkeypatch.setattr(startup, "recompute_inactive", fake_recompute)
    asyncio.run(initialize_database())
    assert calls == []
