"""Deterministic scarce-resource household fixtures.

These scenarios describe planning inputs only: structured household needs and
finite, explicitly stated shelter support counts. Placement, deficits and
status interpretation belong to the allocation lane, so these tests assert the
data layer can represent each backlog condition without solving it.
"""

import json
from typing import Any

from haven.demo_data import DEMO_LOCATIONS, demo_shelter_snapshots
from haven.demo_households import DemoHousehold, generate_households, household

SUPPORTS = ("accessible_spaces", "powered_spaces", "refrigerated_spaces", "pet_spaces")


def _shelter(
    identity: str,
    *,
    status: str = "open",
    total: int = 10,
    available: int | None = None,
    resources: dict[str, str] | None = None,
    **spaces: int | None,
) -> dict[str, Any]:
    # Supports not mentioned in a scenario are known to be zero, not unknown.
    capacity: dict[str, Any] = dict.fromkeys(SUPPORTS, 0)
    capacity.update(
        {
            "total_people": total,
            "available_people": total if available is None else available,
        }
    )
    capacity.update(spaces)
    shelter: dict[str, Any] = {"id": identity, "status": status, "capacity": capacity}
    if resources is not None:
        shelter["resources"] = resources
    return shelter


def _household(**needs: Any) -> DemoHousehold:
    return household(2, 0, has_car=False, **needs)


def household_demand(profile: DemoHousehold) -> dict[str, int]:
    """One place per requested support; animal demand uses the explicit count.

    A household requests accessible space when it declares wheelchair mobility or
    step-free access. Powered and refrigerated space are requested only when the
    household says the support is required (``True``); ``None`` is unknown and is
    not counted as a request.
    """
    needs = profile["needs"]
    return {
        "accessible_spaces": int(
            needs.get("mobility") == "wheelchair" or needs.get("step_free_access") is True
        ),
        "powered_spaces": int(needs.get("equipment_power") is True),
        "refrigerated_spaces": int(needs.get("refrigeration") is True),
        "pet_spaces": needs.get("pet_count") or 0,
    }


def scenario_demand(profiles: list[DemoHousehold]) -> dict[str, int]:
    totals = dict.fromkeys(SUPPORTS, 0)
    for profile in profiles:
        for support, amount in household_demand(profile).items():
            totals[support] += amount
    return totals


def known_supply(
    shelters: list[dict[str, Any]],
) -> tuple[dict[str, int], set[str]]:
    """Open-shelter support counts, keeping unknown counts out of the totals."""
    known = dict.fromkeys(SUPPORTS, 0)
    unknown: set[str] = set()
    for shelter in shelters:
        if shelter["status"] != "open":
            continue
        for support in SUPPORTS:
            value = shelter["capacity"].get(support)
            if value is None:
                unknown.add(support)
            else:
                known[support] += value
    return known, unknown


SCENARIOS: dict[str, dict[str, Any]] = {
    "normal_load": {
        "households": [
            _household(mobility="wheelchair", step_free_access=True),
            _household(equipment_power=True, refrigeration=True, pets=True, pet_count=2),
        ],
        "shelters": [
            _shelter(
                "shelter_open",
                accessible_spaces=2,
                powered_spaces=1,
                refrigerated_spaces=1,
                pet_spaces=2,
            )
        ],
    },
    "closure": {
        "households": [
            _household(mobility="wheelchair"),
            _household(mobility="wheelchair", step_free_access=True),
        ],
        "shelters": [
            _shelter("shelter_open", accessible_spaces=1),
            _shelter("shelter_closed", status="closed", accessible_spaces=9),
        ],
    },
    "missing_data": {
        "households": [
            _household(mobility="wheelchair"),
            _household(equipment_power=True),
        ],
        "shelters": [
            _shelter("shelter_unknown", accessible_spaces=None, powered_spaces=None),
        ],
    },
    "medical_outage": {
        "households": [
            _household(
                immediate_medication=True,
                equipment_power=True,
                refrigeration=True,
            )
        ],
        "shelters": [
            _shelter(
                "shelter_without_medical_support",
                powered_spaces=0,
                refrigerated_spaces=0,
                resources={"medication": "unavailable"},
            )
        ],
    },
    "shortage": {
        "households": [_household(mobility="wheelchair") for _ in range(3)],
        "shelters": [_shelter("shelter_small", accessible_spaces=1)],
    },
    "no_open_shelter": {
        "households": [_household(mobility="wheelchair", pets=True, pet_count=1)],
        "shelters": [
            _shelter("shelter_a", status="closed", accessible_spaces=4),
            _shelter("shelter_b", status="closed", pet_spaces=2),
        ],
    },
}


def test_normal_load_has_enough_declared_support():
    demand = scenario_demand(SCENARIOS["normal_load"]["households"])
    supply, unknown = known_supply(SCENARIOS["normal_load"]["shelters"])
    assert demand == {
        "accessible_spaces": 1,
        "powered_spaces": 1,
        "refrigerated_spaces": 1,
        "pet_spaces": 2,
    }
    assert not unknown
    assert all(demand[support] <= supply[support] for support in SUPPORTS)


def test_closure_removes_capacity_of_closed_shelters():
    demand = scenario_demand(SCENARIOS["closure"]["households"])
    supply, unknown = known_supply(SCENARIOS["closure"]["shelters"])
    assert demand["accessible_spaces"] == 2
    assert supply["accessible_spaces"] == 1
    assert not unknown


def test_missing_capacity_stays_unknown_and_is_not_zero():
    _, unknown = known_supply(SCENARIOS["missing_data"]["shelters"])
    assert unknown == {"accessible_spaces", "powered_spaces"}
    supply, _ = known_supply(SCENARIOS["missing_data"]["shelters"])
    assert supply["accessible_spaces"] == 0
    assert supply["powered_spaces"] == 0


def test_medical_resource_outage_is_explicit():
    demand = scenario_demand(SCENARIOS["medical_outage"]["households"])
    supply, unknown = known_supply(SCENARIOS["medical_outage"]["shelters"])
    shelter = SCENARIOS["medical_outage"]["shelters"][0]
    assert demand["powered_spaces"] == demand["refrigerated_spaces"] == 1
    assert supply["powered_spaces"] == supply["refrigerated_spaces"] == 0
    assert shelter["resources"]["medication"] == "unavailable"
    assert not unknown


def test_shortage_reports_an_explicit_deficit():
    demand = scenario_demand(SCENARIOS["shortage"]["households"])
    supply, _ = known_supply(SCENARIOS["shortage"]["shelters"])
    assert demand["accessible_spaces"] == 3
    assert supply["accessible_spaces"] == 1
    assert demand["accessible_spaces"] - supply["accessible_spaces"] == 2


def test_no_open_shelter_has_no_available_capacity():
    supply, _ = known_supply(SCENARIOS["no_open_shelter"]["shelters"])
    assert supply == dict.fromkeys(SUPPORTS, 0)
    assert {shelter["status"] for shelter in SCENARIOS["no_open_shelter"]["shelters"]} == {"closed"}


def test_featured_multi_need_household_is_deterministic():
    profiles = generate_households(1000)
    featured = [
        profile
        for profile in profiles
        if profile["needs"]["mobility"] == "wheelchair"
        and profile["needs"]["step_free_access"] is True
        and profile["needs"]["equipment_power"] is True
        and profile["needs"]["refrigeration"] is True
        and profile["needs"]["pickup_required"] is True
    ]
    assert featured
    assert sum(household_demand(featured[0]).values()) >= 3
    assert profiles == generate_households(1000)


def test_demo_shelter_inventory_is_finite_and_scarce():
    locations = json.loads(DEMO_LOCATIONS.read_text(encoding="utf-8"))
    shelters = demo_shelter_snapshots(locations)
    profiles = generate_households(len(locations["households"]))
    demand = scenario_demand(profiles)
    supply, unknown = known_supply(shelters)
    assert not unknown
    for shelter in shelters:
        for support in SUPPORTS:
            assert isinstance(shelter["capacity"][support], int)
            assert shelter["capacity"][support] >= 0
    # The seeded 1,000-household fixture is deliberately short only on pet
    # spaces. Keep the measured counts rather than growing inventory to fit.
    assert {support for support in SUPPORTS if demand[support] > supply[support]} == {"pet_spaces"}
    assert (demand["pet_spaces"], supply["pet_spaces"]) == (737, 666)
