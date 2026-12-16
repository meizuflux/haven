"""Repeatable, read-only experiments for shelter allocation priorities.

Run with ``python -m haven.allocation_analysis --help``. The default inputs are
fictional demo snapshots. Database mode opens SQLite read-only and never seeds,
updates, or reallocates the application's stored plans.
"""

import argparse
import csv
import hashlib
import json
import math
import sqlite3
import sys
import time
from collections import Counter
from copy import deepcopy
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import ortools

from haven.allocation_policy import (
    DEFAULT_SOLVE_SECONDS,
    PRIORITY_PROFILES,
    AllocationDiagnostics,
    allocate_disaster,
    compatibility_mismatches,
    distance,
    household_size,
    placement_outcomes,
    resource_deficits,
)
from haven.demo_data import DEMO_DISASTER_ID, DEMO_LOCATIONS, demo_shelter_snapshots
from haven.demo_households import generate_households
from haven.naive_allocation import allocate_nearest
from haven.rows import (
    ALLOCATION_FAMILY_COLUMNS,
    ALLOCATION_SHELTER_COLUMNS,
    allocation_family_from_row,
    allocation_shelter_from_row,
    projection,
)

SCENARIOS = ("base", "capacity_shortage", "medical_outage", "shelter_closed", "no_open")
DEFAULT_SEEDS = "42,7,97"
DEFAULT_SCENARIOS = "base,capacity_shortage,medical_outage,shelter_closed"


def canonical_sha256(value: Any) -> str:
    """Stable hash used to bind analysis inputs and baseline evidence."""
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def case_input_sha256(
    families: list[dict[str, Any]],
    shelters: list[dict[str, Any]],
    previous: dict[str, str | None],
) -> str:
    return canonical_sha256(
        {"families": families, "shelters": shelters, "previous": previous}
    )


def demo_inputs(seed: int) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    locations = json.loads(DEMO_LOCATIONS.read_text())
    profiles = generate_households(len(locations["households"]), seed=seed)
    families = [
        {
            **profile,
            "id": f"family_{i + 1:04d}",
            "created_at": "2026-11-07T00:00:00Z",
            "location": {"latitude": home["latitude"], "longitude": home["longitude"]},
        }
        for i, (home, profile) in enumerate(zip(locations["households"], profiles, strict=True))
    ]
    return families, demo_shelter_snapshots(locations)


def database_inputs(path: Path, disaster_id: str):
    """Read allocation budgets, not derived free-space counts, from an existing DB."""
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True) as db:
        families = [
            allocation_family_from_row(row)
            for row in db.execute(
                f"SELECT {projection(ALLOCATION_FAMILY_COLUMNS)} FROM families WHERE disaster_id=?",
                (disaster_id,),
            )
        ]
        budgets = dict(
            db.execute("SELECT shelter_id, allocation_budget FROM shelter_capacity_budgets")
        )
        shelters = []
        for row in db.execute(
            f"SELECT {projection(ALLOCATION_SHELTER_COLUMNS)} FROM shelters WHERE disaster_id=?",
            (disaster_id,),
        ):
            # Legacy DBs without a budget row reconstruct it from active reservations.
            if row[0] not in budgets:
                reserved = db.execute(
                    "SELECT COALESCE(SUM(people),0) FROM current_assignments WHERE shelter_id=?",
                    (row[0],),
                ).fetchone()[0]
                budgets[row[0]] = json.loads(row[7])["available_people"] + reserved
            shelters.append(allocation_shelter_from_row(row, budgets[row[0]]))
        previous = dict(
            db.execute(
                "SELECT family_id, shelter_id FROM current_assignments WHERE disaster_id=?",
                (disaster_id,),
            )
        )
    return families, shelters, previous


def scenario_shelters(shelters: list[dict[str, Any]], scenario: str):
    result = deepcopy(shelters)
    if scenario == "capacity_shortage":
        for site in result:
            site["allocation_budget"] = int(site["allocation_budget"] * 0.4)
            site["capacity"]["total_people"] = int(site["capacity"]["total_people"] * 0.4)
    elif scenario == "medical_outage":
        for site in result:
            site["capabilities"]["medical_staff"] = []
            site["resources"]["medication"] = "unavailable"
    elif scenario == "shelter_closed":
        if not result:
            return result
        # Close the largest medical-capable site, not an arbitrary list index.
        capable = [site for site in result if site["capabilities"].get("medical_staff")]
        max(capable or result, key=lambda site: site["allocation_budget"])["status"] = "closed"
    elif scenario == "no_open":
        for site in result:
            site["status"] = "closed"
    elif scenario != "base":
        raise ValueError(f"Unknown scenario: {scenario}")
    return result


def distribution(values: list[float]) -> dict[str, float | int | None]:
    ordered = sorted(values)

    def percentile(fraction: float):
        if not ordered:
            return None
        index = (len(ordered) - 1) * fraction
        lower, upper = math.floor(index), math.ceil(index)
        return round(ordered[lower] + (ordered[upper] - ordered[lower]) * (index - lower), 3)

    return {
        "count": len(values),
        "mean_km": round(sum(values) / len(values), 3) if values else None,
        "p50_km": percentile(0.5),
        "p95_km": percentile(0.95),
        "max_km": round(max(values), 3) if values else None,
        "total_km": round(sum(values), 3),
    }


def analyze(families, shelters, assigned, previous=None):
    """Independent outcome accounting; does not trust solver scores or remaining."""
    previous = previous or {}
    unmet: Counter[str] = Counter()
    loads: Counter[str] = Counter()
    rows = []
    outcomes = placement_outcomes(families, shelters, assigned)
    trips: dict[str, list[float]] = {
        key: [] for key in ("all", "car", "no_car", "clinical", "pets")
    }
    unassigned, unmet_households, moved, unsupported_despite_match = 0, 0, 0, 0
    invalid_destinations, unavoidable_unmet = 0, 0
    essential_exposure, limited_clothes_people = 0, 0
    for family in families:
        selected = assigned.get(family["id"])
        size = household_size(family)
        candidates = [site for site in shelters if site["status"] in {"open", "full"}]
        mismatches = compatibility_mismatches(family, selected) if selected else []
        km = distance(family, selected) if selected else None
        unavoidable_unmet += bool(candidates) and not any(
            not compatibility_mismatches(family, site) for site in candidates
        )
        if selected is not None:
            invalid_destinations += selected["status"] not in {"open", "full"}
        if selected is None:
            unassigned += 1
        else:
            assert km is not None
            loads[selected["id"]] += size
            unmet.update(mismatches)
            unmet_households += bool(mismatches)
            unsupported_despite_match += bool(mismatches) and any(
                not compatibility_mismatches(family, site) for site in candidates
            )
            moved += (
                previous.get(family["id"]) is not None and previous[family["id"]] != selected["id"]
            )
            trips["all"].append(km)
            trips["car" if family["resources"].get("has_car") else "no_car"].append(km)
            if any(
                family["needs"].get(key)
                for key in (
                    "medical_notes",
                    "immediate_medication",
                    "accessibility_notes",
                    "other_special_care",
                )
            ):
                trips["clinical"].append(km)
            if family["needs"].get("pets"):
                trips["pets"].append(km)
            essential = ["food", "water"] + (
                ["medication"] if family["needs"].get("immediate_medication") else []
            )
            essential_exposure += size * sum(
                selected["resources"].get(key, "unknown") in {"unknown", "unavailable"}
                for key in essential
            )
            limited_clothes_people += size * (selected["resources"].get("clothes") == "limited")
        rows.append(
            {
                "family_id": family["id"],
                "people": size,
                "has_car": bool(family["resources"].get("has_car")),
                "shelter_id": selected["id"] if selected else "",
                "distance_km": round(km, 4) if km is not None else "",
                "unmet_requirements": ",".join(mismatches),
                "unassigned": selected is None,
            }
        )
    shelter_rows: list[dict[str, Any]] = []
    for site in shelters:
        total = site["capacity"]["total_people"]
        effective = max(0, min(total, site["allocation_budget"])) if site["status"] == "open" else 0
        load = loads[site["id"]]
        shelter_rows.append(
            {
                "id": site["id"],
                "name": site["name"],
                "status": site["status"],
                "people": load,
                "total_people": total,
                "usable_capacity": effective,
                "utilization": round(load / effective, 4) if effective else None,
                "physical_overflow": max(0, load - total),
                "budget_overflow": max(
                    0, load - (site["allocation_budget"] if site["status"] == "open" else 0)
                ),
            }
        )
    open_rows = [
        row for row in shelter_rows if row["status"] == "open" and row["usable_capacity"] > 0
    ]
    metrics = {
        "households": len(families),
        "people": sum(household_size(f) for f in families),
        "unassigned_households": unassigned,
        "placement_outcomes": dict(
            sorted(Counter(outcome["placement_status"] for outcome in outcomes.values()).items())
        ),
        "placement_reasons": dict(
            sorted(
                Counter(
                    reason for outcome in outcomes.values() for reason in outcome["reasons"]
                ).items()
            )
        ),
        "resource_deficits": resource_deficits(families, shelters, assigned),
        "unmet_households": unmet_households,
        "unavoidable_unmet_households": unavoidable_unmet,
        "invalid_destination_households": invalid_destinations,
        "unmet_requirements": dict(sorted(unmet.items())),
        "unsupported_despite_compatible_shelter": unsupported_despite_match,
        "physical_overflow_people": sum(row["physical_overflow"] for row in shelter_rows),
        "budget_overflow_people": sum(row["budget_overflow"] for row in shelter_rows),
        "empty_open_shelters": sum(row["people"] == 0 for row in open_rows),
        "full_open_shelters": sum(row["people"] >= row["usable_capacity"] for row in open_rows),
        "max_utilization": max((row["utilization"] for row in open_rows), default=None),
        "min_utilization": min((row["utilization"] for row in open_rows), default=None),
        "essential_supply_shortfall_person_labels": essential_exposure,
        "people_with_limited_clothes_label": limited_clothes_people,
        "moved_households": moved,
        "travel": {key: distribution(values) for key, values in trips.items()},
        "shelters": shelter_rows,
    }
    return metrics, rows


def search_conclusion(status: str) -> str:
    """Translate a solver status without claiming unproved optimality."""
    if status == "OPTIMAL":
        return "proven_optimal"
    if status == "FEASIBLE":
        return "feasible_not_proven"
    if status in {"TIME_LIMIT", "UNKNOWN"}:
        return "timed_out_or_unknown"
    if status in {"EMPTY", "NO_DESTINATION"}:
        return "no_search"
    return "unproven"


def run_case(families, shelters, previous, profile, seconds, *, repeat=False, stable=False):
    diagnostics = AllocationDiagnostics()
    solve_started = time.monotonic()
    assigned, _ = allocate_disaster(
        families,
        shelters,
        previous,
        priority_profile=profile,
        max_solve_seconds=seconds,
        diagnostics=diagnostics,
        stable=stable,
    )
    solve_seconds = time.monotonic() - solve_started
    metrics, rows = analyze(families, shelters, assigned, previous)
    nearest_started = time.monotonic()
    nearest = allocate_nearest(families, shelters)
    nearest_metrics, _ = analyze(families, shelters, nearest, {})
    nearest_seconds = time.monotonic() - nearest_started
    search = asdict(diagnostics)
    search["conclusion"] = search_conclusion(diagnostics.status)
    evidence = {
        "metrics": metrics,
        "nearest_metrics": nearest_metrics,
        "search": search,
        "runtime_seconds": round(solve_seconds, 6),
        "nearest_runtime_seconds": round(nearest_seconds, 6),
        "stable": stable,
    }
    if repeat:
        prior = {key: value["id"] if value else None for key, value in assigned.items()}
        repeat_started = time.monotonic()
        again, _ = allocate_disaster(
            families,
            shelters,
            prior,
            priority_profile=profile,
            max_solve_seconds=seconds,
            stable=True,
        )
        evidence["repeat_moved_households"] = sum(
            prior[key] != (value["id"] if value else None) for key, value in again.items()
        )
        evidence["repeat_runtime_seconds"] = round(time.monotonic() - repeat_started, 6)
    return evidence, rows


def recommend(cases):
    """Choose among measured profiles only when the base acceptance gates pass."""
    acceptable = []
    for profile in PRIORITY_PROFILES:
        base = [case for case in cases if case["profile"] == profile and case["scenario"] == "base"]
        if not base:
            continue
        if all(
            not any(
                case["metrics"][key]
                for key in (
                    "unassigned_households",
                    "unmet_households",
                    "physical_overflow_people",
                    "budget_overflow_people",
                    "empty_open_shelters",
                    "full_open_shelters",
                )
            )
            and not case["metrics"]["placement_outcomes"].get("requires_intervention", 0)
            for case in base
        ):
            acceptable.append(
                (
                    sum(case["metrics"]["travel"]["no_car"]["mean_km"] or 0 for case in base),
                    sum(case["metrics"]["travel"]["all"]["mean_km"] or 0 for case in base),
                    profile,
                )
            )
    return {
        "profile": min(acceptable)[2] if acceptable else None,
        "scope": "Measured base scenarios only; not a universal optimum or clinical validation.",
        "criteria": "All households assigned, no unmet listed needs/overflow/empty or full open sites; then lower no-car mean travel and all-household mean travel.",
        "eligible_profiles": sorted(item[2] for item in acceptable),
    }


def _deficits(metrics) -> str:
    if "resource_deficits" not in metrics:
        return "not modeled"
    data = metrics.get("resource_deficits") or {}
    shown = ", ".join(f"{key}={value}" for key, value in data.items() if value)
    return shown or "0"


def render_report(report):
    lines = [
        "# Allocation experiments",
        "",
        f"Input: {report['input']}",
        "",
        "All profiles protect required needs before people and resource capacity, utilization, supplies, and travel.",
        "Search status OPTIMAL proves that profile's objective; FEASIBLE/TIME_LIMIT/UNKNOWN does not.",
        "",
        "| Scenario | Seed | Profile | Unassigned | Unmet | Overflow | Resource deficits | Empty/full sites | Utilization range | No-car mean/p95 km | All mean km | Search (runtime) |",
        "| --- | --- | --- | ---: | ---: | ---: | --- | --- | --- | --- | ---: | --- |",
    ]
    for case in report["cases"]:
        m = case["metrics"]
        no_car, all_trip = m["travel"]["no_car"], m["travel"]["all"]
        utilization = (
            "—"
            if m["min_utilization"] is None
            else f"{m['min_utilization']:.0%}–{m['max_utilization']:.0%}"
        )
        search = case["search"]
        runtime = case.get("runtime_seconds")
        lines.append(
            f"| {case['scenario']} | {case['seed']} | {case['profile']} | "
            f"{m['unassigned_households']} | {m['unmet_households']} | {m['physical_overflow_people']} | "
            f"{_deficits(m)} | "
            f"{m['empty_open_shelters']}/{m['full_open_shelters']} | {utilization} | "
            f"{no_car['mean_km']}/{no_car['p95_km']} | {all_trip['mean_km']} | "
            f"{search['status']} ({search.get('conclusion', 'unproven')}, "
            f"{'n/a' if runtime is None else f'{runtime:.2f}s'}) |"
        )
    recommendation = report.get("recommendation", {})
    focus = recommendation.get("profile") or "headroom"
    lines += [
        "",
        f"Suggested profile: **{recommendation.get('profile') or 'none passes every base gate'}**.",
        recommendation.get("scope", ""),
        "",
        f"## Revised `{focus}` policy versus nearest shelter (identical inputs)",
        "",
        "| Scenario | Seed | Nearest unmet/unassigned/overflow | Policy unmet/unassigned/overflow | Nearest mean/p95 km | Policy mean/p95 km |",
        "| --- | ---: | --- | --- | --- | --- |",
    ]
    for case in report["cases"]:
        if case["profile"] != focus:
            continue
        nearest, policy = case["nearest_metrics"], case["metrics"]
        lines.append(
            f"| {case['scenario']} | {case['seed']} | "
            f"{nearest['unmet_households']}/{nearest['unassigned_households']}/"
            f"{nearest['physical_overflow_people']} | "
            f"{policy['unmet_households']}/{policy['unassigned_households']}/"
            f"{policy['physical_overflow_people']} | "
            f"{nearest['travel']['all']['mean_km']}/{nearest['travel']['all']['p95_km']} | "
            f"{policy['travel']['all']['mean_km']}/{policy['travel']['all']['p95_km']} |"
        )
    baseline_cases = [
        case for case in report["cases"] if case.get("baseline") and case["profile"] == focus
    ]
    if baseline_cases:
        revision = report.get("baseline_revision") or "unknown"
        lines += [
            "",
            f"## Original revision {revision} versus revised policy (same structured inputs)",
            "",
        ]
        if report.get("baseline_allocator_sha256"):
            lines += [
                f"Original allocator sha256 `{report['baseline_allocator_sha256']}`.",
                "",
            ]
        lines += [
            "| Scenario | Seed | Original unmet/unassigned/overflow | Revised unmet/unassigned/overflow | Original deficits | Revised deficits | Original mean/p95 km | Revised mean/p95 km |",
            "| --- | ---: | --- | --- | --- | --- | --- | --- |",
        ]
        for case in baseline_cases:
            before, after = case["baseline"]["metrics"], case["metrics"]
            lines.append(
                f"| {case['scenario']} | {case['seed']} | "
                f"{before['unmet_households']}/{before['unassigned_households']}/"
                f"{before['physical_overflow_people']} | "
                f"{after['unmet_households']}/{after['unassigned_households']}/"
                f"{after['physical_overflow_people']} | "
                f"{_deficits(before)} | {_deficits(after)} | "
                f"{before['travel']['all']['mean_km']}/{before['travel']['all']['p95_km']} | "
                f"{after['travel']['all']['mean_km']}/{after['travel']['all']['p95_km']} |"
            )
    diagnostics_cases = [
        case for case in report["cases"] if case["scenario"] == "base" and case["profile"] == focus
    ]
    if diagnostics_cases:
        case = diagnostics_cases[0]
        search = case["search"]
        lines += [
            "",
            f"## Search diagnostics: {focus}, {case['scenario']}, seed {case['seed']}",
            "",
            f"Profile `{search.get('profile') or focus}`, status `{search['status']}`, "
            f"conclusion `{search.get('conclusion', 'unproven')}`, "
            f"elapsed {search['elapsed_seconds']:.3f}s.",
            "",
            "| Objective | Status | Value | Bound | Seconds |",
            "| --- | --- | ---: | ---: | ---: |",
        ]
        for stage in search.get("stages", []):
            lines.append(
                f"| {stage['objective']} | {stage['status']} | "
                f"{'—' if stage.get('value') is None else stage['value']} | "
                f"{'—' if stage.get('bound') is None else stage['bound']} | "
                f"{stage.get('seconds', 0.0):.3f} |"
            )
        lines.append(
            "Stage values are the solver's reported objective values, not independent outcome checks."
        )
    lines += [
        "",
        "## Per-site base results",
        "",
    ]
    base_cases = [case for case in report["cases"] if case["scenario"] == "base"]
    if base_cases:
        first_seed = base_cases[0]["seed"]
        for case in (case for case in base_cases if case["seed"] == first_seed):
            lines += [
                f"### {case['profile']} (seed {first_seed})",
                "",
                "| Shelter | Assigned people | Usable capacity | Utilization |",
                "| --- | ---: | ---: | ---: |",
            ]
            for site in case["metrics"]["shelters"]:
                ratio = "—" if site["utilization"] is None else f"{site['utilization']:.1%}"
                lines.append(
                    f"| {site['name']} | {site['people']} | {site['usable_capacity']} | {ratio} |"
                )
            lines.append("")
    lines += [
        "",
        "## Interpretation",
        "",
        "- Zero unmet needs means every assigned household matches the current broad capability flags; specific treatments and inventory are not verified.",
        "- Resource demand uses explicit structured counts only. Unknown counts are provisional and are never converted into deficits or confirmed placements.",
        "- Quantified resource overbooking and people overflow require intervention; unresolved placements never count as confirmed.",
        "- Missing medical support and closed-site scenarios expose infrastructure gaps. Priority changes cannot create missing capabilities or destinations.",
        "- Travel is straight-line distance. Balance can increase travel and exposure to limited supply labels; compare those columns before choosing a profile.",
        "- `stable=True` keeps previous destinations ahead of utilization, supply and travel preferences, after requirements and capacity.",
        "- assignments.csv contains every per-household result; report.json includes per-site loads, unmet requirements, resource deficits, repeat moves, and full solver stages.",
        "",
    ]
    return "\n".join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument(
        "--database", type=Path, help="Existing SQLite database, opened read-only"
    )
    source.add_argument(
        "--fixture",
        type=Path,
        help="JSON cases with explicit families, shelters and prior assignments",
    )
    parser.add_argument("--disaster-id", default=DEMO_DISASTER_ID)
    parser.add_argument(
        "--seeds",
        default=None,
        help=(
            "Comma-separated synthetic household seeds (default: 42,7,97; "
            "with --fixture: all fixture cases)"
        ),
    )
    parser.add_argument("--profiles", default=",".join(PRIORITY_PROFILES))
    parser.add_argument(
        "--scenarios",
        default=None,
        help=(
            "Comma-separated scenarios (default: "
            f"{DEFAULT_SCENARIOS}; with --fixture: all fixture cases)"
        ),
    )
    parser.add_argument(
        "--seconds", type=float, default=DEFAULT_SOLVE_SECONDS, help="Search seconds per case"
    )
    parser.add_argument(
        "--repeat",
        action="store_true",
        help="Measure stable repeat-run assignment changes in the base scenario",
    )
    parser.add_argument(
        "--stable",
        action="store_true",
        help="Prefer retention after requirements and capacity in every case",
    )
    parser.add_argument(
        "--baseline",
        type=Path,
        help="Baseline results JSON from analysis/baseline_replay.py to compare",
    )
    parser.add_argument("--output", type=Path, default=Path(".runtime/allocation-analysis/latest"))
    args = parser.parse_args(argv)
    profiles = [profile.strip() for profile in args.profiles.split(",") if profile.strip()]
    if not profiles or any(profile not in PRIORITY_PROFILES for profile in profiles):
        parser.error(f"Profiles must be chosen from {', '.join(PRIORITY_PROFILES)}")
    if not math.isfinite(args.seconds) or args.seconds < 0:
        parser.error("--seconds must be finite and nonnegative")

    def parse_seeds(raw: str) -> list[int]:
        parts = [value.strip() for value in raw.split(",")]
        if not parts or any(not value for value in parts):
            parser.error("--seeds must contain integers")
        try:
            return [int(value) for value in parts]
        except ValueError:
            parser.error("--seeds must contain integers")

    fixture_hash = None
    cases_hash = None
    report_input = "synthetic demo fixture"
    inputs: list[tuple[Any, str, Any, Any, Any]] | None
    database_scenarios: list[str] = []
    if args.database:
        if args.seeds is not None:
            parser.error("--seeds cannot be used with --database")
        database_scenarios = [
            scenario.strip()
            for scenario in (args.scenarios or DEFAULT_SCENARIOS).split(",")
            if scenario.strip()
        ]
        if not database_scenarios or any(
            scenario not in SCENARIOS for scenario in database_scenarios
        ):
            parser.error(f"Scenarios must be chosen from {', '.join(SCENARIOS)}")
        inputs = None
        report_input = str(args.database.resolve())
    elif args.fixture:
        raw_fixture = args.fixture.read_bytes()
        fixture_hash = hashlib.sha256(raw_fixture).hexdigest()
        try:
            payload = json.loads(raw_fixture)
        except ValueError:
            parser.error("--fixture must contain valid JSON")
        fixture_cases = payload.get("cases") if isinstance(payload, dict) else payload
        if not isinstance(fixture_cases, list) or not fixture_cases:
            parser.error("--fixture must contain a non-empty list of cases")
        for case in fixture_cases:
            if (
                not isinstance(case, dict)
                or not {"seed", "scenario", "families", "shelters"} <= set(case)
            ):
                parser.error(
                    "--fixture cases need seed, scenario, families and shelters fields"
                )
        cases_hash = canonical_sha256(fixture_cases)
        if (
            isinstance(payload, dict)
            and "cases_sha256" in payload
            and payload["cases_sha256"] != cases_hash
        ):
            parser.error("--fixture cases_sha256 does not match its cases")
        seed_filter = set(parse_seeds(args.seeds)) if args.seeds is not None else None
        scenario_filter = None
        if args.scenarios is not None:
            scenario_filter = [
                scenario.strip()
                for scenario in args.scenarios.split(",")
                if scenario.strip()
            ]
            if not scenario_filter:
                parser.error("--scenarios must contain scenario names")
        selected_cases = [
            case
            for case in fixture_cases
            if (seed_filter is None or case["seed"] in seed_filter)
            and (scenario_filter is None or case["scenario"] in scenario_filter)
        ]
        if not selected_cases:
            parser.error("No fixture cases match the requested --seeds/--scenarios")
        inputs = [
            (
                case["seed"],
                case["scenario"],
                case["families"],
                case["shelters"],
                case.get("previous") or {},
            )
            for case in selected_cases
        ]
        report_input = f"structured fixture {args.fixture.resolve()}"
    else:
        seeds = parse_seeds(args.seeds if args.seeds is not None else DEFAULT_SEEDS)
        scenarios = [
            scenario.strip()
            for scenario in (
                args.scenarios if args.scenarios is not None else DEFAULT_SCENARIOS
            ).split(",")
            if scenario.strip()
        ]
        if not scenarios or any(scenario not in SCENARIOS for scenario in scenarios):
            parser.error(f"Scenarios must be chosen from {', '.join(SCENARIOS)}")
        inputs = [
            (
                seed,
                scenario,
                families,
                scenario_shelters(shelters, scenario),
                previous,
            )
            for seed, families, shelters, previous in (
                (seed, *demo_inputs(seed), {}) for seed in seeds
            )
            for scenario in scenarios
        ]
    report = {
        "input": report_input,
        "created_at": datetime.now(UTC).isoformat(),
        "seconds_per_case": args.seconds,
        "stable": args.stable,
        "fixture_sha256": fixture_hash,
        "cases_sha256": cases_hash,
        "allocator_sha256": hashlib.sha256(
            Path(__file__).with_name("allocation_policy.py").read_bytes()
        ).hexdigest(),
        "ortools_version": ortools.__version__,
        "python_version": sys.version.split()[0],
        "priorities": PRIORITY_PROFILES,
        "cases": [],
    }
    all_rows = []
    if inputs is None:
        seed = "database"
        families, shelters, previous = database_inputs(args.database, args.disaster_id)
        if not families:
            parser.error("No households were found; refusing to report an empty run as success")
        by_id = {site["id"]: site for site in shelters}
        stored = {family["id"]: by_id.get(previous.get(family["id"])) for family in families}
        metrics, rows = analyze(families, shelters, stored, previous)
        report["cases"].append(
            {
                "seed": seed,
                "scenario": "stored",
                "profile": "stored",
                "metrics": metrics,
                "search": {"status": "STORED", "conclusion": "stored_only"},
            }
        )
        all_rows.extend(
            {"seed": seed, "scenario": "stored", "profile": "stored", **row} for row in rows
        )
        for scenario in database_scenarios:
            stress_shelters = scenario_shelters(shelters, scenario)
            for profile in profiles:
                start = time.monotonic()
                evidence, rows = run_case(
                    families,
                    stress_shelters,
                    previous,
                    profile,
                    args.seconds,
                    repeat=args.repeat and scenario == "base",
                    stable=args.stable,
                )
                case = {
                    "seed": seed,
                    "scenario": scenario,
                    "profile": profile,
                    **evidence,
                    "input_sha256": case_input_sha256(families, stress_shelters, previous),
                }
                report["cases"].append(case)
                all_rows.extend(
                    {"seed": seed, "scenario": scenario, "profile": profile, **row}
                    for row in rows
                )
                m = evidence["metrics"]
                print(
                    f"{seed}/{scenario}/{profile}: unassigned={m['unassigned_households']} "
                    f"unmet={m['unmet_households']} overflow={m['physical_overflow_people']} "
                    f"deficits={_deficits(m)} "
                    f"outcomes={m['placement_outcomes']} "
                    f"status={evidence['search']['status']} seconds={time.monotonic() - start:.2f}",
                    flush=True,
                )
        inputs = []
    for seed, scenario, families, shelters, previous in inputs:
        if not families:
            parser.error("No households were found; refusing to report an empty run as success")
        for profile in profiles:
            start = time.monotonic()
            evidence, rows = run_case(
                families,
                shelters,
                previous,
                profile,
                args.seconds,
                repeat=args.repeat and scenario == "base",
                stable=args.stable,
            )
            case = {
                "seed": seed,
                "scenario": scenario,
                "profile": profile,
                **evidence,
                "input_sha256": case_input_sha256(families, shelters, previous),
            }
            report["cases"].append(case)
            all_rows.extend(
                {"seed": seed, "scenario": scenario, "profile": profile, **row} for row in rows
            )
            m = evidence["metrics"]
            print(
                f"{seed}/{scenario}/{profile}: unassigned={m['unassigned_households']} "
                f"unmet={m['unmet_households']} overflow={m['physical_overflow_people']} "
                f"deficits={_deficits(m)} "
                f"outcomes={m['placement_outcomes']} "
                f"status={evidence['search']['status']} seconds={time.monotonic() - start:.2f}",
                flush=True,
            )
    if args.baseline:
        try:
            payload = json.loads(args.baseline.read_text())
        except (OSError, ValueError):
            parser.error("--baseline must be readable baseline results JSON")
        baseline_cases = payload.get("cases") if isinstance(payload, dict) else None
        if not isinstance(baseline_cases, list) or not baseline_cases:
            parser.error("--baseline must contain a non-empty list of cases")
        if args.fixture:
            if not isinstance(payload, dict) or payload.get("fixture_sha256") != fixture_hash:
                parser.error("--baseline fixture_sha256 does not match --fixture")
            if payload.get("cases_sha256") != cases_hash:
                parser.error("--baseline cases_sha256 does not match --fixture")
        elif isinstance(payload, dict) and payload.get("fixture_sha256") is not None:
            parser.error("--baseline was measured on a fixture, not synthetic/database inputs")
        by_key = {}
        for case in baseline_cases:
            if not isinstance(case, dict):
                parser.error("--baseline cases must be objects")
            key = (case.get("seed"), case.get("scenario"), case.get("profile"))
            if None in key:
                parser.error("--baseline cases need seed, scenario and profile")
            by_key[key] = case
        matched = 0
        for case in report["cases"]:
            before = by_key.get((case["seed"], case["scenario"], case["profile"]))
            if before is None:
                continue
            baseline_input = before.get("input_sha256")
            if not baseline_input:
                parser.error(
                    "--baseline cases must record input_sha256; regenerate with baseline_replay.py"
                )
            if baseline_input != case.get("input_sha256"):
                parser.error(
                    "--baseline input_sha256 does not match this case's inputs "
                    f"({case['seed']}/{case['scenario']}/{case['profile']})"
                )
            case["baseline"] = before
            matched += 1
        if matched == 0:
            parser.error("--baseline has no cases matching this run")
        report["baseline_input"] = str(args.baseline.resolve())
        report["baseline_revision"] = payload.get("revision") if isinstance(payload, dict) else None
        report["baseline_allocator_sha256"] = (
            payload.get("allocator_sha256") if isinstance(payload, dict) else None
        )
        report["baseline_matched_cases"] = matched
    report["recommendation"] = recommend(report["cases"])
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    (args.output / "report.md").write_text(render_report(report))
    with (args.output / "assignments.csv").open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(all_rows[0]))
        writer.writeheader()
        writer.writerows(all_rows)
    print(f"Reports saved to {args.output.resolve()}")
    failed = any(
        case["metrics"]["unsupported_despite_compatible_shelter"]
        or case["metrics"]["invalid_destination_households"]
        or (
            case["metrics"]["unassigned_households"]
            and any(site["status"] in {"open", "full"} for site in case["metrics"]["shelters"])
        )
        for case in report["cases"]
    )
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
