"""Replay the 33bca099 allocation policy on committed analysis fixtures.

Run with the original revision's ``backend/src`` first on ``PYTHONPATH`` so the
imports below resolve to the unrevised solver and metrics. The fixture JSON is
produced by ``structured_cases.py`` and shared with the revised benchmark, which
keeps both sides on identical families, shelters and prior assignments.
"""

import argparse
import hashlib
import json
import sys
import time
from dataclasses import asdict
from pathlib import Path
from typing import Any

import ortools

from haven import allocation_policy
from haven.allocation_analysis import analyze
from haven.allocation_policy import (
    PRIORITY_PROFILES,
    AllocationDiagnostics,
    allocate_disaster,
)
from haven.naive_allocation import allocate_nearest


def conclusion(status: str) -> str:
    if status == "OPTIMAL":
        return "proven_optimal"
    if status == "FEASIBLE":
        return "feasible_not_proven"
    if status in {"TIME_LIMIT", "UNKNOWN"}:
        return "timed_out_or_unknown"
    if status in {"EMPTY", "NO_DESTINATION"}:
        return "no_search"
    return "unproven"


def canonical_sha256(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture", type=Path)
    parser.add_argument("--profiles", default=",".join(PRIORITY_PROFILES))
    parser.add_argument("--seconds", type=float, default=1.0)
    parser.add_argument("--revision", default="33bca099")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    profiles = [profile.strip() for profile in args.profiles.split(",") if profile.strip()]
    if not profiles or any(profile not in PRIORITY_PROFILES for profile in profiles):
        parser.error(f"Profiles must be chosen from {', '.join(PRIORITY_PROFILES)}")
    fixture_bytes = args.fixture.read_bytes()
    payload = json.loads(fixture_bytes)
    cases = payload.get("cases") if isinstance(payload, dict) else payload
    if not isinstance(cases, list) or not cases:
        parser.error("Fixture contains no cases")
    fixture_sha256 = hashlib.sha256(fixture_bytes).hexdigest()
    cases_sha256 = canonical_sha256(cases)
    if (
        isinstance(payload, dict)
        and "cases_sha256" in payload
        and payload["cases_sha256"] != cases_sha256
    ):
        parser.error("Fixture cases_sha256 does not match its cases")

    results: list[dict[str, Any]] = []
    for fixture_case in cases:
        families = fixture_case["families"]
        shelters = fixture_case["shelters"]
        previous = fixture_case.get("previous") or {}
        input_sha256 = canonical_sha256(
            {"families": families, "shelters": shelters, "previous": previous}
        )
        nearest = allocate_nearest(families, shelters)
        nearest_metrics, _ = analyze(families, shelters, nearest, {})
        for profile in profiles:
            diagnostics = AllocationDiagnostics()
            started = time.monotonic()
            assigned, _ = allocate_disaster(
                families,
                shelters,
                previous,
                priority_profile=profile,
                max_solve_seconds=args.seconds,
                diagnostics=diagnostics,
            )
            runtime = time.monotonic() - started
            metrics, _ = analyze(families, shelters, assigned, previous)
            search = asdict(diagnostics)
            search["conclusion"] = conclusion(diagnostics.status)
            results.append(
                {
                    "seed": fixture_case["seed"],
                    "scenario": fixture_case["scenario"],
                    "profile": profile,
                    "metrics": metrics,
                    "nearest_metrics": nearest_metrics,
                    "search": search,
                    "runtime_seconds": round(runtime, 6),
                    "revision": args.revision,
                    "input_sha256": input_sha256,
                }
            )
            print(
                f"{fixture_case['seed']}/{fixture_case['scenario']}/{profile}: "
                f"unassigned={metrics['unassigned_households']} "
                f"unmet={metrics['unmet_households']} "
                f"overflow={metrics['physical_overflow_people']} "
                f"status={diagnostics.status} seconds={runtime:.2f}",
                flush=True,
            )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(
            {
                "revision": args.revision,
                "allocator_path": str(Path(allocation_policy.__file__).resolve()),
                "allocator_sha256": hashlib.sha256(
                    Path(allocation_policy.__file__).read_bytes()
                ).hexdigest(),
                "fixture_path": str(args.fixture.resolve()),
                "fixture_sha256": fixture_sha256,
                "cases_sha256": cases_sha256,
                "ortools_version": ortools.__version__,
                "python_version": sys.version.split()[0],
                "seconds_per_case": args.seconds,
                "cases": results,
            },
            indent=2,
        )
        + "\n"
    )
    print(f"Baseline results -> {args.output.resolve()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
