"""Update the demo shelter network without recreating accounts or households.

Preview: python -m haven.refresh_demo_shelters
Apply:   python -m haven.refresh_demo_shelters --apply
A consistent SQLite backup is saved before any edit. Only curated demo shelter
IDs in the demo disaster are changed; household/report/history records survive.
"""

import argparse
import asyncio
import json
import os
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

import apsw

from haven.allocation import recompute_disasters
from haven.auth import now, timestamp
from haven.db import connect, database_path
from haven.demo_data import (
    DEMO_DISASTER_ID,
    DEMO_LOCATIONS,
    DEMO_SEED_VERSION,
    demo_shelter_snapshots,
)


def _require_inactive_demo(
    demo_seed: tuple[int] | None, active: tuple[int] | None
) -> None:
    if demo_seed is None or demo_seed[0] != DEMO_SEED_VERSION:
        raise ValueError(
            "The selected database does not contain the supported demo seed marker."
        )
    if active is not None:
        raise ValueError(
            "The demo hurricane operation is active; finish or reset it before refreshing shelters."
        )


async def replace_demo_shelters(connection: apsw.AsyncConnection) -> dict[str, int]:
    """Caller owns an immediate transaction; preserve non-demo shelter rows."""
    try:
        marker = await (
            await connection.execute(
                "SELECT seed_version FROM demo_seed WHERE disaster_id = ?", (DEMO_DISASTER_ID,)
            )
        ).fetchone()
        active = await (
            await connection.execute(
                "SELECT 1 FROM hurricane_status WHERE disaster_id = ? AND phase = 'active'",
                (DEMO_DISASTER_ID,),
            )
        ).fetchone()
    except apsw.Error:
        marker = active = None
    _require_inactive_demo(tuple(marker) if marker else None, tuple(active) if active else None)
    locations = json.loads(DEMO_LOCATIONS.read_text())
    definitions = demo_shelter_snapshots(locations)
    replacements = {old for site in locations["shelters"] for old in site.get("replaces", [])}
    previous_assignments = dict(
        await (
            await connection.execute(
                "SELECT family_id, shelter_id FROM current_assignments WHERE disaster_id = ?",
                (DEMO_DISASTER_ID,),
            )
        ).fetchall()
    )
    stamp = timestamp(now())
    for site in definitions:
        existing = await (
            await connection.execute("SELECT disaster_id FROM shelters WHERE id=?", (site["id"],))
        ).fetchone()
        if existing is not None and existing[0] != DEMO_DISASTER_ID:
            raise ValueError(f"Shelter {site['id']} belongs to a different disaster.")
        await connection.execute(
            "INSERT INTO shelters (id,disaster_id,name,address,latitude,longitude,status,"
            "capacity_json,capabilities_json,resources_json,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) "
            "ON CONFLICT(id) DO UPDATE SET name=excluded.name,address=excluded.address,"
            "latitude=excluded.latitude,longitude=excluded.longitude,status=excluded.status,"
            "capacity_json=excluded.capacity_json,capabilities_json=excluded.capabilities_json,"
            "resources_json=excluded.resources_json,updated_at=excluded.updated_at",
            (
                site["id"],
                DEMO_DISASTER_ID,
                site["name"],
                site["address"],
                site["location"]["latitude"],
                site["location"]["longitude"],
                "open",
                json.dumps(site["capacity"]),
                json.dumps(site["capabilities"]),
                json.dumps(site["resources"]),
                stamp,
            ),
        )
        await connection.execute(
            "INSERT INTO shelter_capacity_budgets VALUES (?,?) "
            "ON CONFLICT(shelter_id) DO UPDATE SET allocation_budget=excluded.allocation_budget",
            (site["id"], site["allocation_budget"]),
        )
    for identity in sorted(replacements):
        await connection.execute(
            "UPDATE shelters SET status='closed' WHERE id=? AND disaster_id=?",
            (identity, DEMO_DISASTER_ID),
        )
    await recompute_disasters(connection, (DEMO_DISASTER_ID,))
    for identity in sorted(replacements):
        await connection.execute(
            "DELETE FROM shelters WHERE id=? AND disaster_id=?", (identity, DEMO_DISASTER_ID)
        )
    current_assignments = dict(
        await (
            await connection.execute(
                "SELECT family_id, shelter_id FROM current_assignments WHERE disaster_id = ?",
                (DEMO_DISASTER_ID,),
            )
        ).fetchall()
    )
    moved = sum(
        previous_assignments.get(family_id) != current_assignments.get(family_id)
        for family_id in set(previous_assignments) | set(current_assignments)
    )
    return {"curated_shelters": len(definitions), "households_reallocated": moved}


async def apply_update():
    async with connect() as connection:
        await connection.execute("BEGIN IMMEDIATE")
        try:
            result = await replace_demo_shelters(connection)
            await connection.execute("COMMIT")
        except BaseException:
            await connection.execute("ROLLBACK")
            raise
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, default=None)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--backup-dir", type=Path, default=Path(".runtime/demo-shelter-backups"))
    args = parser.parse_args(argv)
    if args.database is None:
        args.database = database_path()
    if not args.database.exists():
        parser.error("Database does not exist. This command never creates or reseeds a database.")
    backup = None
    with closing(
        sqlite3.connect(args.database.resolve().as_uri() + "?mode=ro", uri=True)
    ) as db:
        try:
            marker = db.execute(
                "SELECT seed_version FROM demo_seed WHERE disaster_id=?", (DEMO_DISASTER_ID,)
            ).fetchone()
            active = db.execute(
                "SELECT 1 FROM hurricane_status WHERE disaster_id=? AND phase='active'",
                (DEMO_DISASTER_ID,),
            ).fetchone()
        except sqlite3.OperationalError:
            marker = active = None
        try:
            _require_inactive_demo(marker, active)
        except ValueError as exc:
            parser.error(str(exc))
        before = db.execute(
            "SELECT COUNT(*) FROM shelters WHERE disaster_id=?", (DEMO_DISASTER_ID,)
        ).fetchone()[0]
        desired = demo_shelter_snapshots(json.loads(DEMO_LOCATIONS.read_text()))
        print(f"Demo shelter network: {before} existing sites → {len(desired)} curated hubs.")
        if not args.apply:
            print("Preview only. Add --apply to update shelters and recompute plans.")
            return 0
        args.backup_dir.mkdir(parents=True, exist_ok=True)
        backup = args.backup_dir / (datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ") + ".sqlite3")
        with closing(sqlite3.connect(backup)) as target:
            db.backup(target)
    previous_database = os.environ.get("DATABASE_PATH")
    os.environ["DATABASE_PATH"] = str(args.database.resolve())
    try:
        result = asyncio.run(apply_update())
    finally:
        if previous_database is None:
            os.environ.pop("DATABASE_PATH", None)
        else:
            os.environ["DATABASE_PATH"] = previous_database
    print(json.dumps({**result, "backup": str(backup.resolve())}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
