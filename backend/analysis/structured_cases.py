"""Deterministic structured scarce-resource cases for benchmark replay.

These are analysis fixtures, not product data. Structured fields are assigned
explicitly and never parsed from prose, so the original revision and the revised
code can be replayed on byte-identical inputs. Run with the original revision's
``src`` first on ``PYTHONPATH`` to confirm the generator itself only relies on
unchanged demo helpers.
"""

import argparse
import hashlib
import json
import random
from copy import deepcopy
from pathlib import Path
from typing import Any

from haven.allocation_analysis import demo_inputs

SEEDS = (42, 7, 97)
SCENARIOS = (
    "base",
    "resource_shortage",
    "unknown_capacity",
    "shelter_closed",
    "medical_outage",
    "no_open",
)
RESOURCES = ("accessible_spaces", "powered_spaces", "refrigerated_spaces", "pet_spaces")


def structured_families(families: list[dict[str, Any]], seed: int) -> list[dict[str, Any]]:
    """Add explicit structured needs; pet counts come from the fixture, not notes."""
    rng = random.Random(seed * 7919)
    result = []
    for family in families:
        item = deepcopy(family)
        needs = item["needs"]
        pet_count = None
        if needs.get("pets"):
            pet_count = rng.choices([1, 2, 3], weights=[60, 30, 10])[0]
        needs.update(
            {
                "mobility": rng.choices(
                    ["independent", "assisted", "wheelchair"], weights=[84, 9, 7]
                )[0],
                "step_free_access": rng.random() < 0.10,
                "equipment_power": rng.random() < 0.08,
                "refrigeration": rng.random() < 0.07,
                "pickup_required": rng.random() < 0.15,
                "pet_count": pet_count,
            }
        )
        result.append(item)
    return result


def structured_shelters(shelters: list[dict[str, Any]], scenario: str) -> list[dict[str, Any]]:
    result = deepcopy(shelters)
    for site in result:
        total = int(site["capacity"]["total_people"])
        if scenario == "resource_shortage":
            site["capacity"].update(
                {
                    "accessible_spaces": max(1, total // 40),
                    "powered_spaces": max(1, total // 50),
                    "refrigerated_spaces": max(1, total // 60),
                    "pet_spaces": max(1, total // 25),
                }
            )
        else:
            site["capacity"].update(
                {
                    "accessible_spaces": max(4, total // 4),
                    "powered_spaces": max(2, total // 10),
                    "refrigerated_spaces": max(2, total // 8),
                    "pet_spaces": max(2, total // 3),
                }
            )
    if scenario == "unknown_capacity":
        for index, site in enumerate(result):
            if index % 3 == 0:
                for resource in RESOURCES:
                    site["capacity"].pop(resource, None)
    elif scenario == "shelter_closed":
        if result:
            capable = [site for site in result if site["capabilities"].get("medical_staff")]
            max(capable or result, key=lambda site: site["allocation_budget"])["status"] = "closed"
    elif scenario == "medical_outage":
        for site in result:
            site["capabilities"]["medical_staff"] = []
            site["resources"]["medication"] = "unavailable"
    elif scenario == "no_open":
        for site in result:
            site["status"] = "closed"
    elif scenario not in {"base", "resource_shortage"}:
        raise ValueError(f"Unknown structured scenario: {scenario}")
    return result


def build(seeds=SEEDS, scenarios=SCENARIOS) -> dict[str, Any]:
    cases = []
    for seed in seeds:
        families, shelters = demo_inputs(seed)
        families = structured_families(families, seed)
        for scenario in scenarios:
            if scenario == "unknown_capacity":
                annotated = deepcopy(families)
                for index, family in enumerate(annotated):
                    if family["needs"].get("pets") and index % 11 == 0:
                        family["needs"]["pet_count"] = None
            else:
                annotated = families
            cases.append(
                {
                    "seed": seed,
                    "scenario": scenario,
                    "families": annotated,
                    "shelters": structured_shelters(shelters, scenario),
                    "previous": {},
                }
            )
    payload = {
        "assumptions": [
            "Structured fields are synthetic analysis inputs, not observed household data.",
            "Quantified resource counts are total capability for this fixture; no live reservations are modeled beyond allocation_budget.",
            "Unknown counts select provisional outcomes; unknown demand is never counted as a deficit.",
            "Travel is straight-line distance. These cases are not road routes or live conditions.",
        ],
        "seeds": list(seeds),
        "scenarios": list(scenarios),
        "cases": cases,
    }
    payload["cases_sha256"] = hashlib.sha256(json.dumps(cases, sort_keys=True).encode()).hexdigest()
    return payload


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--seeds", default=",".join(str(seed) for seed in SEEDS))
    parser.add_argument("--scenarios", default=",".join(SCENARIOS))
    args = parser.parse_args(argv)
    seeds = tuple(int(value) for value in args.seeds.split(","))
    scenarios = tuple(args.scenarios.split(","))
    payload = build(seeds, scenarios)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(payload, indent=2) + "\n")
    print(f"{len(payload['cases'])} structured cases -> {args.output.resolve()}")
    print(f"cases sha256 {payload['cases_sha256']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
