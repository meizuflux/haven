import asyncio
import hashlib
import json
import os
import sqlite3
from copy import deepcopy

import pytest

from haven.allocation_analysis import (
    analyze,
    canonical_sha256,
    database_inputs,
    distribution,
    main,
    run_case,
    scenario_shelters,
    search_conclusion,
)
from haven.allocation_policy import AllocationDiagnostics, allocate_disaster
from haven.demo_data import DEMO_DISASTER_ID, DEMO_LOCATIONS, DEMO_SEED_VERSION


def household():
    return {
        "id": "family",
        "adults": 2,
        "children": 0,
        "created_at": "now",
        "needs": {"pets": True},
        "resources": {"has_car": False},
        "location": {"latitude": 0, "longitude": 0},
    }


def site(identity="site", pets=True):
    return {
        "id": identity,
        "name": identity,
        "status": "open",
        "allocation_budget": 1,
        "capacity": {"total_people": 1},
        "capabilities": {"pets_allowed": pets},
        "resources": {"food": "available", "water": "available", "clothes": "limited"},
        "location": {"latitude": 0, "longitude": 0},
    }


def test_outcome_accounting_detects_avoidable_and_unavoidable_need_mismatches():
    person, general, pets = household(), site("general", False), site("pets")
    metrics, rows = analyze([person], [general, pets], {"family": general})
    assert metrics["unmet_households"] == 1
    assert metrics["unavoidable_unmet_households"] == 0
    assert metrics["unsupported_despite_compatible_shelter"] == 1
    assert metrics["physical_overflow_people"] == 1
    assert metrics["budget_overflow_people"] == 1
    assert metrics["travel"]["no_car"]["count"] == 1
    assert rows[0]["unmet_requirements"] == "pets"
    metrics, _ = analyze([person], [general], {"family": general})
    assert metrics["unavoidable_unmet_households"] == 1
    assert metrics["unsupported_despite_compatible_shelter"] == 0


def test_zero_capacity_and_no_destination_do_not_look_successful():
    person, full = household(), site()
    full["status"] = "full"
    metrics, _ = analyze([person], [full], {"family": full})
    assert metrics["budget_overflow_people"] == 2
    assert metrics["shelters"][0]["utilization"] is None
    metrics, _ = analyze([person], [], {"family": None})
    assert metrics["unassigned_households"] == 1
    assert metrics["travel"]["no_car"]["mean_km"] is None


def test_stress_scenarios_do_not_modify_inputs():
    shelters = [site()]
    original = deepcopy(shelters)
    assert (
        scenario_shelters(shelters, "medical_outage")[0]["resources"]["medication"] == "unavailable"
    )
    assert scenario_shelters(shelters, "shelter_closed")[0]["status"] == "closed"
    assert scenario_shelters([], "shelter_closed") == []
    assert shelters == original
    assert distribution([])["p95_km"] is None
    assert distribution([1, 2, 3])["p50_km"] == 2


def test_read_only_input_never_creates_missing_database(tmp_path):
    missing = tmp_path / "missing.sqlite3"
    with pytest.raises(sqlite3.OperationalError):
        database_inputs(missing, DEMO_DISASTER_ID)
    assert not missing.exists()


def test_search_diagnostics_distinguish_timeout_from_optimum():
    evidence = AllocationDiagnostics()
    assigned, _ = allocate_disaster(
        [household()], [site("a"), site("b")], {}, max_solve_seconds=0, diagnostics=evidence
    )
    assert assigned["family"] is not None
    assert evidence.status == "TIME_LIMIT"
    assert evidence.initial_score == evidence.final_score
    assert evidence.elapsed_seconds >= 0
    assert search_conclusion(evidence.status) == "timed_out_or_unknown"
    assert search_conclusion("OPTIMAL") == "proven_optimal"
    assert search_conclusion("FEASIBLE") == "feasible_not_proven"
    assert search_conclusion("NO_DESTINATION") == "no_search"


def test_analyze_reports_resource_deficits_and_intervention_outcomes():
    person = household()
    person["needs"] = {
        "pets": True,
        "pet_count": 1,
        "mobility": "wheelchair",
        "step_free_access": False,
        "equipment_power": False,
        "refrigeration": False,
    }
    shelter = site()
    shelter["allocation_budget"] = 10
    shelter["capacity"] = {
        "total_people": 10,
        "accessible_spaces": 0,
        "powered_spaces": 0,
        "refrigerated_spaces": 0,
        "pet_spaces": 1,
    }
    metrics, _ = analyze([person], [shelter], {"family": shelter})
    assert metrics["resource_deficits"] == {
        "accessible_spaces": 1,
        "powered_spaces": 0,
        "refrigerated_spaces": 0,
        "pet_spaces": 0,
    }
    assert metrics["placement_outcomes"] == {"requires_intervention": 1}
    assert "accessible_spaces_shortage" in metrics["placement_reasons"]


def test_analyze_keeps_unknown_resource_counts_provisional_without_deficits():
    person = household()
    person["needs"] = {"pets": False, "mobility": "assisted"}
    shelter = site()
    shelter["allocation_budget"] = 10
    shelter["capacity"] = {"total_people": 10}
    metrics, _ = analyze([person], [shelter], {"family": shelter})
    assert metrics["resource_deficits"] == {
        "accessible_spaces": 0,
        "powered_spaces": 0,
        "refrigerated_spaces": 0,
        "pet_spaces": 0,
    }
    assert metrics["placement_outcomes"] == {"provisional": 1}
    assert metrics["placement_reasons"] == {"accessible_spaces_unknown": 1}


def test_run_case_reports_nearest_runtime_and_timeout_conclusion():
    person = household()
    shelter = site()
    evidence, _ = run_case([person], [shelter], {}, "headroom", 0, stable=True)
    assert evidence["stable"] is True
    assert evidence["nearest_runtime_seconds"] >= 0
    assert evidence["runtime_seconds"] >= 0
    assert evidence["search"]["conclusion"] in {"proven_optimal", "timed_out_or_unknown"}
    assert evidence["nearest_metrics"]["households"] == 1
    assert "resource_deficits" in evidence["nearest_metrics"]
    # An invalid profile is still rejected rather than silently ignored.
    import pytest

    with pytest.raises(ValueError):
        run_case([person], [shelter], {}, "nearest", 0)


def test_cli_fixture_uses_identical_inputs_and_merges_baseline(tmp_path):
    person = household()
    shelter = site()
    shelter["allocation_budget"] = 10
    shelter["capacity"]["total_people"] = 10
    fixture = {
        "cases": [
            {
                "seed": 42,
                "scenario": "base",
                "families": [person],
                "shelters": [shelter],
                "previous": {},
            }
        ]
    }
    fixture_path = tmp_path / "fixture.json"
    fixture_path.write_text(json.dumps(fixture))
    baseline_metrics, _ = analyze([person], [shelter], {"family": shelter})
    fixture_cases = fixture["cases"]
    baseline = {
        "revision": "deadbeef",
        "allocator_sha256": "baseline-allocator-hash",
        "fixture_sha256": hashlib.sha256(fixture_path.read_bytes()).hexdigest(),
        "cases_sha256": canonical_sha256(fixture_cases),
        "cases": [
            {
                "seed": 42,
                "scenario": "base",
                "profile": "balanced",
                "input_sha256": canonical_sha256(
                    {
                        "families": [person],
                        "shelters": [shelter],
                        "previous": {},
                    }
                ),
                "metrics": baseline_metrics,
                "search": {"status": "STORED", "conclusion": "stored_only"},
            }
        ],
    }
    baseline_path = tmp_path / "baseline.json"
    baseline_path.write_text(json.dumps(baseline))
    output = tmp_path / "out"
    assert (
        main(
            [
                "--fixture",
                str(fixture_path),
                "--baseline",
                str(baseline_path),
                "--profiles",
                "balanced",
                "--seconds",
                "0",
                "--output",
                str(output),
            ]
        )
        == 0
    )
    report = json.loads((output / "report.json").read_text())
    assert report["fixture_sha256"]
    assert report["cases_sha256"] == baseline["cases_sha256"]
    assert report["baseline_matched_cases"] == 1
    assert report["baseline_revision"] == "deadbeef"
    assert report["baseline_allocator_sha256"] == "baseline-allocator-hash"
    assert report["cases"][0]["baseline"]["metrics"]["households"] == 1
    rendered = (output / "report.md").read_text()
    assert "Original revision deadbeef versus revised policy" in rendered
    assert "33bca099" not in rendered
    assert "baseline-allocator-hash" in rendered
    assert "Revised `balanced` policy versus nearest shelter" in rendered
    assert "Search diagnostics" in rendered
    assert "provisional" in rendered.casefold() or "resource" in rendered


def test_cli_rejects_mismatched_baseline_hashes(tmp_path):
    person = household()
    shelter = site()
    fixture_path = tmp_path / "fixture.json"
    fixture_path.write_text(
        json.dumps(
            {
                "cases": [
                    {
                        "seed": 42,
                        "scenario": "base",
                        "families": [person],
                        "shelters": [shelter],
                        "previous": {},
                    }
                ]
            }
        )
    )
    baseline_path = tmp_path / "baseline.json"
    baseline_path.write_text(
        json.dumps(
            {
                "revision": "rev",
                "fixture_sha256": "wrong-fixture-hash",
                "cases_sha256": canonical_sha256([]),
                "cases": [{"seed": 42, "scenario": "base", "profile": "balanced"}],
            }
        )
    )
    with pytest.raises(SystemExit) as excinfo:
        main(
            [
                "--fixture",
                str(fixture_path),
                "--baseline",
                str(baseline_path),
                "--profiles",
                "balanced",
                "--seconds",
                "0",
                "--output",
                str(tmp_path / "out"),
            ]
        )
    assert excinfo.value.code == 2


def test_cli_fixture_honors_seeds_and_scenarios(tmp_path):
    person = household()
    shelter = site()
    shelter["allocation_budget"] = 10
    shelter["capacity"]["total_people"] = 10
    cases = [
        {
            "seed": seed,
            "scenario": scenario,
            "families": [person],
            "shelters": [shelter],
            "previous": {},
        }
        for seed, scenario in ((42, "base"), (42, "no_open"), (7, "base"))
    ]
    fixture_path = tmp_path / "fixture.json"
    fixture_path.write_text(json.dumps({"cases": cases}))
    output = tmp_path / "out"
    assert (
        main(
            [
                "--fixture",
                str(fixture_path),
                "--seeds",
                "42",
                "--scenarios",
                "base",
                "--profiles",
                "balanced",
                "--seconds",
                "0",
                "--output",
                str(output),
            ]
        )
        == 0
    )
    report = json.loads((output / "report.json").read_text())
    assert [(case["seed"], case["scenario"]) for case in report["cases"]] == [(42, "base")]
    with pytest.raises(SystemExit) as excinfo:
        main(
            [
                "--fixture",
                str(fixture_path),
                "--seeds",
                "999",
                "--seconds",
                "0",
                "--output",
                str(output),
            ]
        )
    assert excinfo.value.code == 2


def test_cli_database_and_fixture_are_mutually_exclusive(tmp_path):
    fixture_path = tmp_path / "fixture.json"
    fixture_path.write_text(json.dumps({"cases": []}))
    with pytest.raises(SystemExit) as excinfo:
        main(["--fixture", str(fixture_path), "--database", str(tmp_path / "db.sqlite3")])
    assert excinfo.value.code == 2


def test_cli_database_honors_options_and_reports_stored_failures(tmp_path):
    from haven.db import SCHEMA

    database = tmp_path / "existing.sqlite3"
    with sqlite3.connect(database) as db:
        db.executescript(SCHEMA.read_text())
        db.execute(
            "INSERT INTO disasters VALUES (?,?,?,?,?,?)",
            (DEMO_DISASTER_ID, "hurricane", "Demo", "active", "Area", "now"),
        )
        db.execute("INSERT INTO users VALUES ('u','u@example.test','!','family','now')")
        db.execute(
            "INSERT INTO families VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (
                "f",
                "u",
                DEMO_DISASTER_ID,
                1,
                0,
                26.26,
                -81.52,
                "{}",
                '{"has_car":true}',
                "now",
                "now",
            ),
        )
        db.execute(
            "INSERT INTO shelters VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (
                "s",
                DEMO_DISASTER_ID,
                "Open site",
                "Address",
                26.26,
                -81.52,
                "open",
                '{"total_people":10,"available_people":10}',
                "{}",
                "{}",
                "now",
            ),
        )
    output = tmp_path / "out"
    assert (
        main(
            [
                "--database",
                str(database),
                "--profiles",
                "balanced",
                "--scenarios",
                "base,no_open",
                "--seconds",
                "0",
                "--output",
                str(output),
            ]
        )
        == 1
    )
    report = json.loads((output / "report.json").read_text())
    assert report["input"] == str(database.resolve())
    assert {(case["scenario"], case["profile"]) for case in report["cases"]} == {
        ("stored", "stored"),
        ("base", "balanced"),
        ("no_open", "balanced"),
    }


def test_cli_writes_analyzable_reports_without_seeding_database(tmp_path, monkeypatch):
    import haven.allocation_analysis as analysis

    monkeypatch.setattr(analysis, "demo_inputs", lambda seed: ([household()], [site()]))
    output = tmp_path / "results"
    assert (
        main(
            [
                "--seeds",
                "42",
                "--profiles",
                "balanced",
                "--scenarios",
                "base,no_open",
                "--seconds",
                "0",
                "--output",
                str(output),
            ]
        )
        == 0
    )
    report = json.loads((output / "report.json").read_text())
    assert report["cases"][0]["metrics"]["unassigned_households"] == 0
    assert report["cases"][1]["metrics"]["unassigned_households"] == 1
    assert report["cases"][0]["input_sha256"] != report["cases"][1]["input_sha256"]
    assert "balanced" in (output / "report.md").read_text()
    assert "family" in (output / "assignments.csv").read_text()


def test_geography_has_distinct_hubs_and_stable_merge_targets():
    from haven.allocation_policy import distance

    sites = json.loads(DEMO_LOCATIONS.read_text())["shelters"]
    ids = {s["id"] for s in sites}
    merged = {old for s in sites for old in s["replaces"]}
    assert len(ids) == 9
    assert not ids.intersection(merged)
    assert {"shelter_02", "shelter_03", "shelter_07"} <= merged
    snapshots = [
        {"location": {"latitude": s["latitude"], "longitude": s["longitude"]}} for s in sites
    ]
    assert min(distance(a, b) for i, a in enumerate(snapshots) for b in snapshots[i + 1 :]) > 1


def _seed_refresh_database(database, *, marker=True, phase="peace"):
    from haven.db import SCHEMA

    with sqlite3.connect(database) as db:
        db.executescript(SCHEMA.read_text())
        db.execute(
            "INSERT INTO disasters VALUES (?,?,?,?,?,?)",
            (DEMO_DISASTER_ID, "hurricane", "Demo existing", "active", "area", "now"),
        )
        if marker:
            db.execute(
                "INSERT INTO demo_seed VALUES (?, ?, 'now')",
                (DEMO_DISASTER_ID, DEMO_SEED_VERSION),
            )
        db.execute(
            "INSERT INTO hurricane_status VALUES (?, ?, 'Demo', 1, 'now', NULL, 'now')",
            (DEMO_DISASTER_ID, phase),
        )
        db.execute("INSERT INTO users VALUES ('u','u@example.test','preserved','family','now')")
        db.execute(
            "INSERT INTO families VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (
                "f",
                "u",
                DEMO_DISASTER_ID,
                2,
                0,
                26.26,
                -81.52,
                "{}",
                '{"has_car":true}',
                "now",
                "now",
            ),
        )
        db.execute(
            "INSERT INTO shelters VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (
                "shelter_03",
                DEMO_DISASTER_ID,
                "Legacy adjacent site",
                "Address",
                26.26,
                -81.52,
                "open",
                '{"total_people":600,"available_people":598}',
                "{}",
                "{}",
                "now",
            ),
        )
        db.execute(
            "INSERT INTO current_assignments VALUES (?,?,?,?,?)",
            ("f", DEMO_DISASTER_ID, "shelter_03", 2, "now"),
        )
        db.execute(
            "INSERT INTO reports VALUES ('r','f','other','preserve me',NULL,NULL,'key','new','now')"
        )


def test_shelter_refresh_merges_legacy_sites_without_recreating_households(tmp_path, monkeypatch):
    from haven.db import connect
    from haven.refresh_demo_shelters import replace_demo_shelters

    database = tmp_path / "existing.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(database))
    _seed_refresh_database(database)

    async def update():
        async with connect() as connection:
            await connection.execute("BEGIN IMMEDIATE")
            result = await replace_demo_shelters(connection)
            await connection.execute("COMMIT")
            return result

    result = asyncio.run(update())
    assert result == {"curated_shelters": 9, "households_reallocated": 1}
    with sqlite3.connect(database) as db:
        assert db.execute("SELECT COUNT(*) FROM shelters").fetchone()[0] == 9
        assert db.execute("SELECT COUNT(*) FROM shelters WHERE id='shelter_03'").fetchone()[0] == 0
        assert (
            db.execute("SELECT password_hash FROM users WHERE id='u'").fetchone()[0] == "preserved"
        )
        assert db.execute("SELECT message FROM reports WHERE id='r'").fetchone()[0] == "preserve me"
        assert db.execute("SELECT COUNT(*) FROM families").fetchone()[0] == 1
        assert db.execute(
            "SELECT shelter_id FROM current_assignments WHERE family_id='f'"
        ).fetchone()[0]
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []

    assert asyncio.run(update()) == {"curated_shelters": 9, "households_reallocated": 0}


def test_shelter_refresh_refuses_active_operations_and_unmarked_databases(tmp_path, monkeypatch):
    from haven.refresh_demo_shelters import main, replace_demo_shelters

    active_database = tmp_path / "active.sqlite3"
    _seed_refresh_database(active_database, phase="active")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("DATABASE_PATH", str(active_database))

    async def update():
        from haven.db import connect

        async with connect() as connection:
            return await replace_demo_shelters(connection)

    with pytest.raises(ValueError, match="active"):
        asyncio.run(update())
    with pytest.raises(SystemExit) as excinfo:
        main(["--database", str(active_database)])
    assert excinfo.value.code == 2

    unmarked = tmp_path / "unmarked.sqlite3"
    _seed_refresh_database(unmarked, marker=False)
    with pytest.raises(SystemExit) as excinfo:
        main(["--database", str(unmarked)])
    assert excinfo.value.code == 2


def test_shelter_refresh_backup_default_and_environment_restoration(tmp_path, monkeypatch, capsys):
    from haven.refresh_demo_shelters import main

    database = tmp_path / "existing.sqlite3"
    _seed_refresh_database(database)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "application.sqlite3"))
    assert main(["--database", str(database), "--apply"]) == 0
    assert os.environ["DATABASE_PATH"] == str(tmp_path / "application.sqlite3")
    backups = list((tmp_path / ".runtime" / "demo-shelter-backups").glob("*.sqlite3"))
    assert len(backups) == 1
    summary = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert summary["curated_shelters"] == 9
    assert summary["households_reallocated"] == 1
    assert summary["backup"] == str(backups[0].resolve())
