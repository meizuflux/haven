from copy import deepcopy

from haven.allocation_policy import AllocationDiagnostics, allocate_disaster


def family(identity, size, latitude):
    return {
        "id": identity,
        "adults": size,
        "children": 0,
        "location": {"latitude": latitude, "longitude": 0},
        "needs": {},
        "resources": {"has_car": True},
        "created_at": identity,
    }


def shelter(identity, latitude, budget):
    return {
        "id": identity,
        "name": identity,
        "address": "",
        "status": "open",
        "location": {"latitude": latitude, "longitude": 0},
        "allocation_budget": budget,
        "capacity": {"total_people": budget},
        "capabilities": {},
        "resources": {},
    }


def test_allocator_policy_avoids_unhelpful_moves_without_mutating_inputs():
    incumbent = family("incumbent", 3, 0)
    arriving = family("arriving", 2, 20)
    near = shelter("near", 0, 2)
    far = shelter("far", 20, 2)
    inputs = deepcopy(([incumbent, arriving], [near, far]))

    assigned, remaining = allocate_disaster(
        [incumbent, arriving], [near, far], {"incumbent": "near"}
    )

    assert {
        family_id: (selected["id"] if selected is not None else None)
        for family_id, selected in assigned.items()
    } == {
        "incumbent": "near",
        "arriving": "far",
    }
    assert remaining == {"near": -1, "far": 0}
    assert ([incumbent, arriving], [near, far]) == inputs


def choices(families, shelters, previous=None, **kwargs):
    assigned, remaining = allocate_disaster(families, shelters, previous or {}, **kwargs)
    return {key: value["id"] if value else None for key, value in assigned.items()}, remaining


def assignment(families, shelters, previous=None, **kwargs):
    """Full shelter dictionaries for outcome checks, not just ids."""
    return allocate_disaster(families, shelters, previous or {}, **kwargs)[0]


def test_reassigns_incumbent_to_use_space_instead_of_overflow():
    incumbent, arriving = family("old", 3, 0), family("new", 2, 0)
    near, far = shelter("near", 0, 3), shelter("far", 1, 3)
    assigned, remaining = choices([incumbent, arriving], [near, far], {"old": "near"})
    assert all(value is not None for value in assigned.values())
    assert min(remaining.values()) >= 0
    assert assigned["old"] != assigned["new"]


def test_existing_assignment_is_only_a_tiebreaker():
    person = family("f", 1, 0)
    a, b = shelter("a", 0, 2), shelter("b", 0, 2)
    assert choices([person], [a, b], {"f": "b"})[0] == {"f": "b"}
    b["location"]["latitude"] = 1
    assert choices([person], [a, b], {"f": "b"})[0] == {"f": "a"}


def test_no_car_distance_outranks_smaller_total_distance():
    driver, walker = family("driver", 1, 0), family("walker", 1, 0.04)
    walker["resources"]["has_car"] = False
    assigned, _ = choices([driver, walker], [shelter("near", 0, 1), shelter("far", 0.1, 1)])
    assert assigned == {"driver": "far", "walker": "near"}


def test_required_care_outranks_pet_child_needs_and_capacity():
    person = family("f", 3, 0)
    person.update(children=1, needs={"medical_notes": "Care", "pets": True})
    general, medical = shelter("general", 0, 100), shelter("medical", 1, 1)
    general["capabilities"] = {"pets_allowed": True, "child_friendly": True}
    medical["capabilities"] = {"medical_staff": ["nurse"]}
    assigned, remaining = choices([person], [general, medical], {"f": "general"})
    assert assigned == {"f": "medical"}
    assert remaining["medical"] == -3


def test_preserves_pet_support_even_when_only_supported_shelter_is_full():
    person = family("f", 2, 0)
    person["needs"] = {"pets": True}
    general, pets = shelter("general", 0, 100), shelter("pets", 1, 0)
    pets["status"] = "full"
    pets["capabilities"]["pets_allowed"] = True
    assert choices([person], [general, pets])[0] == {"f": "pets"}


def test_medication_requires_staff_and_supply_label():
    person = family("f", 1, 0)
    person["needs"] = {"immediate_medication": True}
    empty, supported = shelter("empty", 0, 10), shelter("supported", 1, 0)
    for site in [empty, supported]:
        site["capabilities"]["medical_staff"] = ["nurse"]
    empty["resources"]["medication"] = "unavailable"
    supported["resources"]["medication"] = "limited"
    assert choices([person], [empty, supported])[0] == {"f": "supported"}


def test_resource_labels_outrank_travel_but_not_capacity():
    person = family("f", 1, 0)
    near, far = shelter("near", 0, 1), shelter("far", 1, 1)
    near["resources"]["water"] = "unavailable"
    far["resources"]["water"] = "available"
    assert choices([person], [near, far])[0] == {"f": "far"}
    far["allocation_budget"] = 0
    assert choices([person], [near, far])[0] == {"f": "near"}


def test_capacity_uses_bigger_shelter_instead_of_nearest():
    families = [family(str(i), 2, 0) for i in range(5)]
    assigned, remaining = choices(families, [shelter("near", 0, 2), shelter("large", 1, 8)])
    assert list(assigned.values()).count("near") == 1
    assert remaining == {"near": 0, "large": 0}


def test_overflow_is_shared_in_proportion_to_shelter_size():
    families = [family(str(i), 1, 0) for i in range(12)]
    _, remaining = choices(families, [shelter("small", 0, 2), shelter("large", 1, 6)])
    assert remaining == {"small": -1, "large": -3}


def test_capacity_budget_above_physical_total_does_not_hide_overflow():
    near, far = shelter("near", 0, 100), shelter("far", 1, 3)
    near["capacity"]["total_people"] = 1
    assert choices([family("f", 3, 0)], [near, far])[0] == {"f": "far"}


def test_full_shelter_not_preferred_to_open_space():
    full, open_site = shelter("full", 0, 10), shelter("open", 1, 1)
    full["status"] = "full"
    assert choices([family("f", 1, 0)], [full, open_site])[0] == {"f": "open"}


def test_closed_and_absent_shelters_are_excluded():
    closed = shelter("closed", 0, 10)
    closed["status"] = "closed"
    families = [family("f", 1, 0)]
    assert choices(families, [closed]) == ({"f": None}, {"closed": 10})
    assert choices(families, []) == ({"f": None}, {})
    assert choices([], [closed]) == ({}, {"closed": 10})


def test_zero_search_budget_keeps_every_household_and_supported_needs():
    families = [family(str(i), 3, 0) for i in range(70)]
    for person in families:
        person["needs"]["pets"] = True
    general, pets = shelter("general", 0, 1000), shelter("pets", 1, 0)
    pets["capabilities"]["pets_allowed"] = True
    assigned, remaining = choices(families, [general, pets], max_solve_seconds=0)
    assert set(assigned.values()) == {"pets"}
    assert remaining == {"general": 1000, "pets": -210}


def test_unknown_solver_status_keeps_complete_seed(monkeypatch):
    from ortools.sat.python import cp_model

    monkeypatch.setattr(cp_model.CpSolver, "solve", lambda *_: cp_model.UNKNOWN)
    families = [family("f", 2, 0)]
    assert choices(families, [shelter("only", 1, 1)]) == ({"f": "only"}, {"only": -1})


def test_input_order_does_not_change_allocations():
    families = [family("driver", 1, 0), family("walker", 1, 0)]
    families[1]["resources"]["has_car"] = False
    shelters = [shelter("near", 0, 1), shelter("far", 1, 1)]
    assert choices(families, shelters) == choices(families[::-1], shelters[::-1])


def test_solver_matches_exhaustive_optimum_on_small_mixed_pools():
    """Enumeration checks the ordered policy, not a particular layout."""
    from itertools import product
    from random import Random

    from haven.allocation_policy import compatibility_mismatches, distance

    rng = Random(42)
    for _ in range(20):
        families = [family(str(i), rng.randint(1, 4), rng.random() / 10) for i in range(4)]
        shelters = [shelter(str(j), rng.random() / 10, rng.randint(0, 5)) for j in range(3)]
        for person in families:
            person["needs"] = {
                "pets": rng.choice([True, False]),
                "medical_notes": rng.choice(["care", None]),
            }
            person["resources"]["has_car"] = rng.choice([True, False])
        for site in shelters:
            site["capacity"]["total_people"] = rng.randint(0, 6)
            site["status"] = rng.choice(["open", "open", "full"])
            site["capabilities"] = {
                "pets_allowed": rng.choice([True, False]),
                "medical_staff": rng.choice([[], ["nurse"]]),
            }
            site["resources"] = {
                "food": rng.choice(["available", "limited", "unavailable"]),
                "water": "available",
                "clothes": "available",
            }
        previous = {person["id"]: rng.choice(shelters)["id"] for person in families}

        def policy_score(selection, profile):
            clinical, other, supply, no_car_trip, all_trip, moves = 0, 0, 0, 0, 0, 0
            loads = {site["id"]: 0 for site in shelters}
            for person, site in zip(families, selection, strict=True):
                unmet = compatibility_mismatches(person, site)
                clinical += unmet.count("medical_staff")
                other += unmet.count("pets")
                loads[site["id"]] += person["adults"]
                supply += (
                    person["adults"]
                    * {"available": 0, "limited": 1, "unavailable": 3}[site["resources"]["food"]]
                )
                trip = round(distance(person, site) * 1000)
                all_trip += trip
                if not person["resources"]["has_car"]:
                    no_car_trip += trip
                moves += previous[person["id"]] != site["id"]
            physical, budget, peak = 0, 0, 0
            for site in shelters:
                total = site["capacity"]["total_people"]
                over = max(0, loads[site["id"]] - total)
                physical += over
                budget += max(
                    0,
                    loads[site["id"]]
                    - (site["allocation_budget"] if site["status"] == "open" else 0),
                )
                peak = max(peak, (over * 1000 + max(1, total) - 1) // max(1, total))
            capacities = {
                site["id"]: max(0, min(site["capacity"]["total_people"], site["allocation_budget"]))
                if site["status"] == "open"
                else 0
                for site in shelters
            }
            balance = sum(
                max(0, 20 * loads[site["id"]] - step * capacities[site["id"]])
                for site in shelters
                for step in range(1, 20)
            )
            headroom = sum(
                max(0, 20 * loads[site["id"]] - 19 * capacities[site["id"]]) for site in shelters
            )
            prefix = (clinical, other, physical, budget, peak)
            if profile == "balanced":
                return (*prefix, balance, supply, no_car_trip, all_trip, moves)
            if profile == "headroom":
                return (*prefix, headroom, supply, no_car_trip, all_trip, moves)
            if profile == "travel_then_balance":
                return (*prefix, supply, no_car_trip, all_trip, balance, moves)
            return (*prefix, supply, no_car_trip, all_trip, moves)

        for profile in ("needs_first", "balanced", "headroom", "travel_then_balance"):
            assigned, remaining = allocate_disaster(
                families, shelters, previous, priority_profile=profile
            )
            actual = policy_score([assigned[person["id"]] for person in families], profile)
            optimum = min(
                policy_score(selection, profile) for selection in product(shelters, repeat=4)
            )
            assert actual == optimum, profile

        assert sum(remaining.values()) == (
            sum(site["allocation_budget"] for site in shelters)
            - sum(person["adults"] for person in families)
        )


def test_default_keeps_households_at_nearest_compatible_shelter():
    families = [family(str(i), 1, 0) for i in range(5)]
    assigned, remaining = choices(families, [shelter("near", 0, 6), shelter("far", 1, 6)])
    assert remaining == {"near": 1, "far": 6}
    assert len(assigned) == 5


def test_headroom_diverts_overflow_above_ninety_five_percent():
    families = [family(str(i), 1, 0) for i in range(6)]
    assigned, remaining = choices(families, [shelter("near", 0, 6), shelter("far", 1, 6)])
    assert remaining == {"near": 1, "far": 5}
    assert len(assigned) == 6


def test_balanced_profile_balances_compatible_shelters_before_distance():
    families = [family(str(i), 1, 0) for i in range(6)]
    assigned, remaining = choices(
        families, [shelter("near", 0, 6), shelter("far", 1, 6)], priority_profile="balanced"
    )
    assert remaining == {"near": 3, "far": 3}
    assert len(assigned) == 6


def test_balance_accounts_for_different_shelter_sizes():
    families = [family(str(i), 1, 0) for i in range(20)]
    _, remaining = choices(
        families, [shelter("small", 0, 10), shelter("large", 1, 30)], priority_profile="balanced"
    )
    assert remaining == {"small": 5, "large": 15}


def test_balance_cannot_take_away_required_support():
    person = family("f", 4, 0)
    person["needs"]["pets"] = True
    pets, general = shelter("pets", 0, 1), shelter("general", 1, 100)
    pets["capabilities"]["pets_allowed"] = True
    assert choices([person], [pets, general])[0] == {"f": "pets"}


def test_quantified_resource_shortage_is_avoided_before_travel():
    families = [
        family("a", 1, 0) | {"needs": {"mobility": "wheelchair"}},
        family("b", 1, 0) | {"needs": {"step_free_access": True}},
    ]
    near, far = shelter("near", 0, 5), shelter("far", 1, 5)
    for site in (near, far):
        site["capacity"]["accessible_spaces"] = 1
    assigned, _ = choices(families, [near, far])
    # One accessible space each: the capacity objective outranks shorter travel.
    assert sorted(assigned.values()) == ["far", "near"]


def test_zero_quantified_resource_is_unsupported_and_requires_intervention():
    from haven.allocation_policy import compatibility_mismatches, placement_outcomes

    person = family("f", 1, 0) | {"needs": {"mobility": "wheelchair"}}
    site = shelter("only", 0, 5)
    site["capacity"]["accessible_spaces"] = 0
    assert compatibility_mismatches(person, site) == ["accessible_spaces"]
    assert choices([person], [site])[0] == {"f": "only"}
    outcomes = placement_outcomes([person], [site], assignment([person], [site]))
    assert outcomes["f"] == {
        "placement_status": "requires_intervention",
        "reasons": ["accessible_spaces_shortage"],
    }


def test_unknown_resource_count_is_provisional_not_confirmed():
    from haven.allocation_policy import placement_outcomes

    person = family("f", 1, 0) | {"needs": {"equipment_power": True}}
    site = shelter("only", 0, 5)
    outcomes = placement_outcomes([person], [site], assignment([person], [site]))
    assert outcomes["f"] == {
        "placement_status": "provisional",
        "reasons": ["powered_spaces_unknown"],
    }


def test_unknown_pet_count_is_never_invented_or_confirmed():
    from haven.allocation_policy import placement_outcomes, resource_deficits

    person = family("f", 1, 0) | {"needs": {"pets": True, "pet_count": None}}
    site = shelter("only", 0, 5)
    site["capacity"]["pet_spaces"] = 2
    site["capabilities"]["pets_allowed"] = True
    outcomes = placement_outcomes([person], [site], assignment([person], [site]))
    assert outcomes["f"] == {
        "placement_status": "provisional",
        "reasons": ["pet_spaces_demand_unknown"],
    }
    with_count = person | {"needs": {"pets": True, "pet_count": 2}}
    assert placement_outcomes([with_count], [site], {"f": site})["f"] == {
        "placement_status": "confirmed",
        "reasons": [],
    }
    assert resource_deficits([person], [site], {"f": site})["pet_spaces"] == 0


def test_contradictory_pet_fields_use_canonical_demand_and_never_confirm():
    from haven.allocation_policy import (
        compatibility_mismatches,
        placement_outcomes,
        resource_demands,
    )

    pet_count_only = family("count", 1, 0) | {"needs": {"pets": False, "pet_count": 2}}
    pets_without_spaces = family("flag", 1, 0) | {"needs": {"pets": True, "pet_count": 0}}
    assert resource_demands(pet_count_only)["pet_spaces"] == 2
    assert resource_demands(pets_without_spaces)["pet_spaces"] is None

    no_pets = shelter("no-pets", 0, 5)
    no_pets["capacity"]["pet_spaces"] = 5
    assert "pets" in compatibility_mismatches(pet_count_only, no_pets)
    outcomes = placement_outcomes([pet_count_only], [no_pets], {"count": no_pets})
    assert outcomes["count"]["placement_status"] == "requires_intervention"
    assert "unsupported:pets" in outcomes["count"]["reasons"]

    no_spaces = shelter("no-spaces", 0, 5)
    no_spaces["capabilities"]["pets_allowed"] = True
    no_spaces["capacity"]["pet_spaces"] = 0
    assert "pet_spaces" in compatibility_mismatches(pets_without_spaces, no_spaces)
    outcomes = placement_outcomes(
        [pets_without_spaces], [no_spaces], {"flag": no_spaces}
    )
    assert outcomes["flag"]["placement_status"] == "requires_intervention"
    assert "pet_spaces_shortage" in outcomes["flag"]["reasons"]

    unknown_spaces = shelter("unknown-spaces", 0, 5)
    unknown_spaces["capabilities"]["pets_allowed"] = True
    unknown_spaces["capacity"]["pet_spaces"] = 2
    outcomes = placement_outcomes(
        [pets_without_spaces], [unknown_spaces], {"flag": unknown_spaces}
    )
    assert outcomes["flag"] == {
        "placement_status": "provisional",
        "reasons": ["pet_spaces_demand_unknown"],
    }

    supported = shelter("supported", 0, 5)
    supported["capabilities"]["pets_allowed"] = True
    supported["capacity"]["pet_spaces"] = 2
    outcomes = placement_outcomes([pet_count_only], [supported], {"count": supported})
    assert outcomes["count"] == {"placement_status": "confirmed", "reasons": []}


def test_explicit_pickup_request_stays_pending_without_transport_confirmation():
    from haven.allocation_policy import placement_outcomes

    person = family("f", 1, 0) | {"needs": {"pickup_required": True}}
    site = shelter("only", 0, 5)
    assigned = assignment([person], [site])
    assert assigned == {"f": site}
    assert placement_outcomes([person], [site], assigned)["f"] == {
        "placement_status": "provisional",
        "reasons": ["pickup_pending"],
    }
    for value in (False, None):
        settled = family("f", 1, 0) | {"needs": {"pickup_required": value}}
        assert placement_outcomes([settled], [site], {"f": site})["f"] == {
            "placement_status": "confirmed",
            "reasons": [],
        }


def test_confirmed_resource_demand_outranks_unknown_demand_and_prior_travel():
    from haven.allocation_policy import placement_outcomes, resource_deficits

    confirmed = family("confirmed", 1, 0) | {"needs": {"pets": True, "pet_count": 2}}
    unknown = family("unknown", 1, 1) | {"needs": {"pets": True, "pet_count": None}}
    near, far = shelter("near", 0, 5), shelter("far", 1, 5)
    near["capacity"]["pet_spaces"] = 1
    far["capacity"]["pet_spaces"] = 2
    for site in (near, far):
        site["capabilities"]["pets_allowed"] = True
    families, shelters = [confirmed, unknown], [near, far]
    previous = {"confirmed": "near", "unknown": "near"}
    # The seed, the bounded solver and stable retention must all move the known
    # two-pet demand to the two-space shelter; the unknown request never becomes
    # invented stock and stays provisional instead of forcing a false overflow.
    for options in ({}, {"max_solve_seconds": 0}, {"stable": True}):
        assigned = assignment(families, shelters, previous, **options)
        assert assigned["confirmed"]["id"] == "far"
        assert resource_deficits(families, shelters, assigned)["pet_spaces"] == 0
        outcomes = placement_outcomes(families, shelters, assigned)
        assert outcomes["confirmed"]["placement_status"] == "confirmed"
        assert outcomes["unknown"] == {
            "placement_status": "provisional",
            "reasons": ["pet_spaces_demand_unknown"],
        }


def test_shared_resource_shortage_marks_every_affected_household_intervention():
    from haven.allocation_policy import placement_outcomes

    families = [
        family(str(index), 1, 0) | {"needs": {"mobility": "assisted"}} for index in range(3)
    ]
    site = shelter("only", 0, 10)
    site["capacity"]["accessible_spaces"] = 2
    assigned = {person["id"]: site for person in families}
    outcomes = placement_outcomes(families, [site], assigned)
    assert {outcome["placement_status"] for outcome in outcomes.values()} == {
        "requires_intervention"
    }
    assert all(
        outcome["reasons"] == ["accessible_spaces_shortage"] for outcome in outcomes.values()
    )


def test_closure_unknown_capacity_and_no_destination_are_never_confirmed():
    from haven.allocation_policy import placement_outcomes

    family_a = family("a", 1, 0)
    family_b = family("b", 1, 0)
    family_c = family("c", 1, 0)
    closed = shelter("closed", 0, 5)
    closed["status"] = "closed"
    unknown = shelter("unknown", 1, 5)
    unknown["capacity"].pop("total_people")
    outcomes = placement_outcomes(
        [family_a, family_b, family_c],
        [closed, unknown],
        {"a": closed, "b": unknown, "c": None},
    )
    assert outcomes["a"] == {
        "placement_status": "requires_intervention",
        "reasons": ["destination_closed_or_invalid", "people_capacity_overflow"],
    }
    assert outcomes["b"] == {
        "placement_status": "provisional",
        "reasons": ["people_capacity_unknown"],
    }
    assert outcomes["c"] == {
        "placement_status": "requires_intervention",
        "reasons": ["no_destination"],
    }


def test_stale_unknown_destination_and_naive_overbooking_are_honest():
    from haven.allocation_policy import placement_outcomes
    from haven.naive_allocation import allocate_nearest

    families = [family("a", 3, 0), family("b", 3, 1)]
    small = shelter("small", 0, 4)
    far = shelter("far", 10, 10)
    stale = shelter("merged", 0, 10)
    outcomes = placement_outcomes(families, [small, far], {"a": stale, "b": far})
    assert outcomes["a"] == {
        "placement_status": "requires_intervention",
        "reasons": ["destination_unknown"],
    }
    naive = allocate_nearest(families, [small, far])
    assert all(selected is not None and selected["id"] == "small" for selected in naive.values())
    evaluated = placement_outcomes(families, [small, far], naive)
    assert all("people_capacity_overflow" in outcome["reasons"] for outcome in evaluated.values())
    assert {outcome["placement_status"] for outcome in evaluated.values()} == {
        "requires_intervention"
    }


def test_stable_retains_prior_destination_ahead_of_travel():
    person = family("f", 1, 0)
    near, far = shelter("near", 0, 5), shelter("far", 1, 5)
    assert choices([person], [near, far], {"f": "far"})[0] == {"f": "near"}
    assert choices([person], [near, far], {"f": "far"}, stable=True)[0] == {"f": "far"}


def test_stable_still_moves_for_required_care_and_capacity():
    person = family("f", 3, 0)
    person["needs"]["medical_notes"] = "care"
    general, medical = shelter("general", 0, 100), shelter("medical", 1, 100)
    medical["capabilities"]["medical_staff"] = ["nurse"]
    assert choices([person], [general, medical], {"f": "general"}, stable=True)[0] == {
        "f": "medical"
    }
    crowded, roomy = shelter("crowded", 0, 1), shelter("roomy", 1, 10)
    assert choices([person], [crowded, roomy], {"f": "crowded"}, stable=True)[0] == {"f": "roomy"}


def test_stable_does_not_confirm_impossible_retention():
    from haven.allocation_policy import placement_outcomes

    person = family("f", 2, 0) | {"needs": {"mobility": "wheelchair"}}
    old, accessible = shelter("old", 0, 5), shelter("accessible", 1, 5)
    old["capacity"]["accessible_spaces"] = 0
    accessible["capacity"]["accessible_spaces"] = 1
    assert choices([person], [old, accessible], {"f": "old"}, stable=True)[0] == {"f": "accessible"}
    blocked = shelter("blocked", 0, 5)
    blocked["capacity"]["accessible_spaces"] = 0
    assigned = assignment([person], [blocked], {"f": "old"}, stable=True)
    assert placement_outcomes([person], [blocked], assigned)["f"]["placement_status"] == (
        "requires_intervention"
    )


def test_timeout_fallback_stays_complete_and_honest_about_shortage():
    from haven.allocation_policy import placement_outcomes

    families = [
        family(str(index), 1, 0) | {"needs": {"mobility": "wheelchair"}} for index in range(4)
    ]
    site = shelter("only", 0, 10)
    site["capacity"]["accessible_spaces"] = 2
    diagnostics = AllocationDiagnostics()
    assigned = assignment(families, [site], max_solve_seconds=0, diagnostics=diagnostics)
    assert {selected["id"] for selected in assigned.values()} == {"only"}
    assert diagnostics.status == "TIME_LIMIT"
    outcomes = placement_outcomes(families, [site], assigned)
    assert all(
        outcome["reasons"] == ["accessible_spaces_shortage"] for outcome in outcomes.values()
    )
