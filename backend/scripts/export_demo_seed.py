"""Export the static browser seed from the seeded demo database.

This is a read-only handoff, not a second scenario generator. Run ``just demo-data``
to recreate the SQLite demo with the existing allocator, then this script reads that
snapshot and writes ``frontend/public/demo/seed.v1.json``. It never seeds, allocates,
or writes the database.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sqlite3
import sys
from pathlib import Path
from typing import Any, cast

from haven.allocation import public_plan
from haven.allocation_analysis import database_inputs
from haven.db import database_path
from haven.demo_data import DEMO_DISASTER_ID
from haven.evacuation_comparison import build_preview
from haven.openapi import Disaster, EvacuationPreview, HurricaneStatus, Update
from haven.routers.alerts import list_alerts
from haven.rows import (
    DISASTER_COLUMNS,
    FAMILY_COLUMNS,
    REPORT_COLUMNS,
    SHELTER_COLUMNS,
    disaster_from_row,
    family_from_row,
    projection,
    report_from_row,
    shelter_from_row,
    update_from_row,
)

SEED_VERSION = 1
# Fixed so identical seeded data produces identical seed bytes on any run.
SEED_GENERATED_AT = "2026-12-02T00:00:00Z"
# Existing seeded household at the demo home. The exporter fails if it has no assignment.
DEMO_RESIDENT_ID = "family_0062"
SEED_PATH = Path("frontend/public/demo/seed.v1.json")
_TIMESTAMP_KEYS = {"generated_at", "created_at", "updated_at", "published_at", "started_at"}


def repository_root() -> Path:
    return Path(__file__).resolve().parents[2]


def _normalize_timestamps(value: Any) -> Any:
    if isinstance(value, dict):
        return {
            key: (
                SEED_GENERATED_AT
                if key in _TIMESTAMP_KEYS and isinstance(item, str) and item
                else _normalize_timestamps(item)
            )
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [_normalize_timestamps(item) for item in value]
    return value


def _read_seed(database: Path) -> dict[str, Any]:
    uri = database.resolve().as_uri() + "?mode=ro"
    with sqlite3.connect(uri, uri=True) as connection:
        row = connection.execute(
            f"SELECT {projection(DISASTER_COLUMNS)} FROM disasters WHERE id = ?",
            (DEMO_DISASTER_ID,),
        ).fetchone()
        if row is None:
            raise SystemExit(f"Demo disaster {DEMO_DISASTER_ID} is not in {database}.")
        disaster = cast(Disaster, disaster_from_row(row))

        shelters = [
            shelter_from_row(shelter_row)
            for shelter_row in connection.execute(
                f"SELECT {projection(SHELTER_COLUMNS)} FROM shelters "
                "WHERE disaster_id = ? ORDER BY name, id",
                (DEMO_DISASTER_ID,),
            )
        ]
        families = [
            family_from_row(family_row)
            for family_row in connection.execute(
                f"SELECT {projection(FAMILY_COLUMNS)} FROM families "
                "WHERE disaster_id = ? ORDER BY created_at, id",
                (DEMO_DISASTER_ID,),
            )
        ]
        plans = [
            public_plan(json.loads(raw_plan))
            for (raw_plan,) in connection.execute(
                "SELECT p.plan_json FROM families f JOIN plans p ON p.family_id = f.id "
                "AND p.version = (SELECT MAX(p2.version) FROM plans p2 WHERE p2.family_id = f.id) "
                "WHERE f.disaster_id = ? ORDER BY f.created_at, f.id",
                (DEMO_DISASTER_ID,),
            )
        ]
        updates = []
        for update_row in connection.execute(
            "SELECT u.id, u.disaster_id, u.title, u.message, u.severity, u.published_at, "
            "t.target_json FROM disaster_updates u "
            "LEFT JOIN broadcast_targets t ON t.update_id = u.id "
            "WHERE u.disaster_id = ? ORDER BY u.published_at DESC, u.id",
            (DEMO_DISASTER_ID,),
        ):
            update = cast(Update, update_from_row(update_row[:6]))
            if update_row[6] is not None:
                update["target"] = json.loads(update_row[6])
            updates.append(update)

        reports = [
            report_from_row(report_row)
            for report_row in connection.execute(
                f"SELECT {projection(tuple(f'r.{column}' for column in REPORT_COLUMNS))} "
                "FROM reports r JOIN families f ON f.id = r.family_id "
                "WHERE f.disaster_id = ? ORDER BY r.created_at DESC, r.id",
                (DEMO_DISASTER_ID,),
            )
        ]
        activity = [
            {
                "id": activity_row[0],
                "disaster_id": activity_row[1],
                "type": activity_row[2],
                "summary": activity_row[3],
                "ref": {"kind": activity_row[4], "id": activity_row[5]},
                "actor": {
                    "kind": activity_row[6],
                    "id": activity_row[7],
                    "name": activity_row[8],
                },
                "created_at": activity_row[9],
            }
            for activity_row in connection.execute(
                "SELECT id, disaster_id, type, summary, ref_kind, ref_id, actor_kind, "
                "actor_id, actor_name, created_at FROM activity WHERE disaster_id = ? "
                "ORDER BY created_at DESC, id DESC",
                (DEMO_DISASTER_ID,),
            )
        ]
        hurricane_row = connection.execute(
            "SELECT phase, hurricane_name, category, started_at, updated_at "
            "FROM hurricane_status WHERE disaster_id = ?",
            (DEMO_DISASTER_ID,),
        ).fetchone()

    if hurricane_row is None or hurricane_row[0] != "active":
        hurricane = cast(
            HurricaneStatus,
            {
                "disaster_id": DEMO_DISASTER_ID,
                "phase": "peace",
                "hurricane": None,
                "started_at": None,
                "updated_at": hurricane_row[4] if hurricane_row else None,
            },
        )
    else:
        hurricane = cast(
            HurricaneStatus,
            {
                "disaster_id": DEMO_DISASTER_ID,
                "phase": "active",
                "hurricane": {"name": hurricane_row[1], "category": hurricane_row[2]},
                "started_at": hurricane_row[3],
                "updated_at": hurricane_row[4],
            },
        )

    previous_env = os.environ.get("DATABASE_PATH")
    os.environ["DATABASE_PATH"] = str(database)
    try:
        alerts = asyncio.run(list_alerts.fn(DEMO_DISASTER_ID, limit=1000, offset=0))
    finally:
        if previous_env is None:
            os.environ.pop("DATABASE_PATH", None)
        else:
            os.environ["DATABASE_PATH"] = previous_env

    preview_families, preview_shelters, assignments = database_inputs(database, DEMO_DISASTER_ID)
    by_shelter = {shelter["id"]: shelter for shelter in preview_shelters}
    personalized = {
        family["id"]: by_shelter.get(assignments.get(family["id"])) for family in preview_families
    }
    preview = cast(
        EvacuationPreview,
        {
            "disaster_id": DEMO_DISASTER_ID,
            "generated_at": SEED_GENERATED_AT,
            **build_preview(preview_families, preview_shelters, personalized),
        },
    )

    family_ids = {family["id"] for family in families}
    if DEMO_RESIDENT_ID not in family_ids:
        raise SystemExit(f"Demo resident {DEMO_RESIDENT_ID} is not in the seeded families.")
    resident_shelter = assignments.get(DEMO_RESIDENT_ID)
    if resident_shelter is None:
        raise SystemExit(f"Demo resident {DEMO_RESIDENT_ID} has no assignment.")
    if resident_shelter not in by_shelter:
        raise SystemExit(f"Demo resident assignment {resident_shelter} is not a seeded shelter.")

    seed = {
        "version": SEED_VERSION,
        "generated_at": SEED_GENERATED_AT,
        "disaster": disaster,
        "shelters": shelters,
        "families": families,
        "updates": updates,
        "reports": reports,
        "activity": activity,
        "alerts": alerts,
        "plans": plans,
        "preview": preview,
        "hurricane": hurricane,
        "demo_resident_id": DEMO_RESIDENT_ID,
    }
    return cast(dict[str, Any], _normalize_timestamps(seed))


def export_demo_seed(
    database: Path | None = None, output: Path | None = None
) -> tuple[Path, dict[str, Any]]:
    """Read the seeded demo database and write the flat version 1 browser seed."""
    source = database or database_path()
    destination = output or repository_root() / SEED_PATH
    if not source.exists():
        raise SystemExit(f"Demo database not found: {source}. Run `just demo-data` first.")
    seed = _read_seed(source)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(
        json.dumps(seed, indent=2, sort_keys=True, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return destination, seed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export the browser seed from the demo database.")
    parser.add_argument("--database", type=Path, default=database_path())
    parser.add_argument("--output", type=Path, default=repository_root() / SEED_PATH)
    args = parser.parse_args(argv)
    destination, seed = export_demo_seed(args.database, args.output)
    residents = sum(1 for plan in seed["plans"] if plan["family_id"] == seed["demo_resident_id"])
    print(
        f"Wrote {destination} from {args.database}: "
        f"{len(seed['families'])} households, {len(seed['shelters'])} shelters, "
        f"{len(seed['plans'])} plans, demo resident {seed['demo_resident_id']} "
        f"({residents} plan)."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
