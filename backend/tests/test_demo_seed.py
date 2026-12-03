"""Contract coverage for the read-only browser seed exported from demo-data."""

import asyncio
import json
import subprocess
import sys
from pathlib import Path

from haven.allocation_policy import household_size
from haven.db import database_path
from haven.demo_data import DEMO_DISASTER_ID, seed_demo_data

BACKEND = Path(__file__).resolve().parents[1]
SCRIPT = BACKEND / "scripts" / "export_demo_seed.py"
SEED = BACKEND.parent / "frontend" / "public" / "demo" / "seed.v1.json"
EXPECTED_KEYS = {
    "activity",
    "alerts",
    "demo_resident_id",
    "disaster",
    "families",
    "generated_at",
    "hurricane",
    "plans",
    "preview",
    "reports",
    "shelters",
    "updates",
    "version",
}


def test_demo_data_exports_the_versioned_browser_seed(tmp_path, monkeypatch):
    database = tmp_path / "demo.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(database))
    asyncio.run(seed_demo_data())
    output = tmp_path / "seed.v1.json"
    result = subprocess.run(
        [sys.executable, str(SCRIPT), "--database", str(database), "--output", str(output)],
        cwd=BACKEND,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    seed = json.loads(output.read_text(encoding="utf-8"))

    assert set(seed) == EXPECTED_KEYS
    assert seed["version"] == 1
    assert seed["generated_at"] == "2026-12-02T00:00:00Z"
    assert "meta" not in seed and "seed_version" not in seed
    assert seed["disaster"]["id"] == DEMO_DISASTER_ID
    assert len(seed["families"]) == 1000
    assert len(seed["shelters"]) == 9
    assert len(seed["plans"]) == 1000
    assert seed["hurricane"]["phase"] == "peace"
    assert seed["alerts"]["total"] == len(seed["alerts"]["alerts"])

    resident = seed["demo_resident_id"]
    families = {family["id"]: family for family in seed["families"]}
    shelters = {shelter["id"]: shelter for shelter in seed["shelters"]}
    plans = {plan["family_id"]: plan for plan in seed["plans"]}
    assert resident in families
    assert resident in plans
    assigned = plans[resident]["shelter"]
    assert assigned is not None and assigned["id"] in shelters
    assert seed["preview"]["personalized"]["households"] == 1000
    assert seed["preview"]["personalized"]["people"] == sum(
        household_size(family) for family in families.values()
    )
    assert seed["preview"]["personalized"]["unmet_households"] == 0
    assert seed["preview"]["personalized"]["people_over_capacity"] == 0
    assert seed["preview"]["naive"]["unmet_households"] == 450
    assert seed["preview"]["naive"]["people_over_capacity"] == 308
    for household in seed["preview"]["households"]:
        plan = plans[household["family_id"]]["shelter"]
        assert household["personalized"]["shelter_id"] == (plan["id"] if plan else None)

    # Regenerating from a fresh demo-data run must produce the committed bytes.
    assert output.read_text(encoding="utf-8") == SEED.read_text(encoding="utf-8")
    assert json.loads(SEED.read_text(encoding="utf-8")) == seed


def test_export_reads_the_seeded_database_without_changing_it(tmp_path, monkeypatch):
    database = tmp_path / "demo.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(database))
    asyncio.run(seed_demo_data())
    assert database_path() == database
    before = database.read_bytes()
    subprocess.run(
        [
            sys.executable,
            str(SCRIPT),
            "--database",
            str(database),
            "--output",
            str(tmp_path / "s.json"),
        ],
        cwd=BACKEND,
        capture_output=True,
        text=True,
        check=True,
    )
    assert database.read_bytes() == before
