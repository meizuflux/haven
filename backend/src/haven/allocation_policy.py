"""Coordinated household allocation with Google OR-Tools CP-SAT.

Every household gets one open/full destination whenever one exists. Requirements
outrank people and quantified resource capacity, balanced utilization, supplies,
travel without a car, all travel, and finally moves.
Capacity is soft: shortages produce overflow rather than dropped households.
Resource demand is counted from explicit structured fields only; unknown counts
are never invented and are reported as provisional by ``placement_outcomes``.
The bounded solver starts from complete assignments and never returns a result
worse than its seed under the same lexicographic objective.
"""

import logging
import math
import time
from dataclasses import dataclass, field
from typing import Any

from ortools.sat.python import cp_model

logger = logging.getLogger(__name__)
DEFAULT_SOLVE_SECONDS = 5.0
_CLINICAL_REQUIREMENTS = {"medical_staff", "medication", "wheelchair_accessible", "special_care"}
_SUPPLY_PENALTY = {"available": 0, "limited": 1, "unknown": 2, "unavailable": 3}


# Capacity objectives are the hard-priority prefix of every profile. Resource
# limits join people capacity here, before utilization and travel preferences.
_CAPACITY_OBJECTIVES = (
    "physical_overflow",
    "budget_overflow",
    "peak_overflow",
    "resource_overflow",
)
# Care and other required needs are protected before every profile below.
PRIORITY_PROFILES = {
    "needs_first": (
        "physical_overflow",
        "budget_overflow",
        "peak_overflow",
        "resource_overflow",
        "supplies",
        "no_car_distance",
        "distance",
        "moves",
    ),
    "headroom": (
        "physical_overflow",
        "budget_overflow",
        "peak_overflow",
        "resource_overflow",
        "headroom",
        "supplies",
        "no_car_distance",
        "distance",
        "moves",
    ),
    "balanced": (
        "physical_overflow",
        "budget_overflow",
        "peak_overflow",
        "resource_overflow",
        "utilization",
        "supplies",
        "no_car_distance",
        "distance",
        "moves",
    ),
    "travel_then_balance": (
        "physical_overflow",
        "budget_overflow",
        "peak_overflow",
        "resource_overflow",
        "supplies",
        "no_car_distance",
        "distance",
        "utilization",
        "moves",
    ),
}
DEFAULT_PRIORITY_PROFILE = "headroom"

# Quantified shelter resources. Demand is one unit per requesting household,
# except pet spaces, which use the declared pet count.
_RESOURCE_REQUIREMENTS = (
    "accessible_spaces",
    "powered_spaces",
    "refrigerated_spaces",
    "pet_spaces",
)
_OUTCOME_RANK = {"confirmed": 0, "provisional": 1, "requires_intervention": 2}


@dataclass
class AllocationDiagnostics:
    """Optional search evidence for evaluation tools; never part of a family plan."""

    profile: str = ""
    status: str = "NOT_RUN"
    elapsed_seconds: float = 0.0
    stages: list[dict[str, Any]] = field(default_factory=list)
    initial_score: dict[str, int] = field(default_factory=dict)
    final_score: dict[str, int] = field(default_factory=dict)


def household_size(family: dict[str, Any]) -> int:
    return family["adults"] + family["children"]


def compatible(family: dict[str, Any], shelter: dict[str, Any]) -> bool:
    """Return whether an open shelter satisfies the family's listed needs."""
    return shelter["status"] == "open" and not compatibility_mismatches(family, shelter)


def _pet_spaces_demand(needs: dict[str, Any]) -> int | None:
    """Canonical pet demand: ``pets`` or a positive ``pet_count`` requests space.

    Contradictory legacy input such as ``pets=True`` with ``pet_count=0`` still
    represents a pet request, but its count is unknown rather than silently zero.
    """
    pets_requested = needs.get("pets") is True
    raw_count = needs.get("pet_count")
    count: int | None = None
    if isinstance(raw_count, int) and not isinstance(raw_count, bool):
        count = max(0, raw_count)
    elif isinstance(raw_count, float) and raw_count.is_integer():
        count = max(0, int(raw_count))
    if count is not None and count > 0:
        return count
    if pets_requested:
        return None
    return 0


def resource_demands(family: dict[str, Any]) -> dict[str, int | None]:
    """Units of each quantified resource the household declares needing.

    Needs come from explicit structured fields only; prose notes, availability
    labels and missing values are never parsed into quantities. ``pets`` or a
    positive ``pet_count`` requests pet space; an absent or contradictory count
    means at least one pet but an unknown count, reported as ``None`` so callers
    cannot silently confirm it.
    """
    needs = family["needs"]
    return {
        "accessible_spaces": int(
            needs.get("mobility") in {"assisted", "wheelchair"}
            or needs.get("step_free_access") is True
        ),
        "powered_spaces": int(needs.get("equipment_power") is True),
        "refrigerated_spaces": int(needs.get("refrigeration") is True),
        "pet_spaces": _pet_spaces_demand(needs),
    }


def compatibility_mismatches(family: dict[str, Any], shelter: dict[str, Any]) -> list[str]:
    """List unmet requirements without excluding a possible overflow destination."""
    needs = family["needs"]
    capabilities = shelter["capabilities"]
    mismatches = []
    demands = resource_demands(family)
    pet_spaces = demands["pet_spaces"]
    if (pet_spaces is None or pet_spaces > 0) and not capabilities.get("pets_allowed"):
        mismatches.append("pets")
    if family["children"] > 0 and not capabilities.get("child_friendly"):
        mismatches.append("child_friendly")
    if needs.get("accessibility_notes") and not capabilities.get("wheelchair_accessible"):
        mismatches.append("wheelchair_accessible")
    if (needs.get("immediate_medication") or needs.get("medical_notes")) and not capabilities.get(
        "medical_staff"
    ):
        mismatches.append("medical_staff")
    if needs.get("other_special_care") and not capabilities.get("special_care_notes"):
        mismatches.append("special_care")
    # Availability labels are only a compatibility signal for an explicit
    # immediate-medication need. They are never counted or reserved as stock.
    if needs.get("immediate_medication") and shelter["resources"].get("medication") not in {
        "available",
        "limited",
    }:
        mismatches.append("medication")
    # A quantified zero is a known unsupported requirement. Missing counts stay
    # unknown and are assessed by placement_outcomes, never inferred.
    capacity = shelter.get("capacity") or {}
    for resource, quantity in demands.items():
        if (quantity is None or quantity > 0) and capacity.get(resource) == 0:
            mismatches.append(resource)
    return mismatches


def resource_deficits(
    families: list[dict[str, Any]],
    shelters: list[dict[str, Any]],
    assigned: dict[str, dict[str, Any] | None],
) -> dict[str, int]:
    """Units by which known demand exceeds quantified counts, per resource.

    Shelters without an explicit count are unknown and contribute no invented
    deficit. Unknown household demand is likewise excluded here; placement
    outcomes report it as provisional.
    """
    by_id = {shelter["id"]: shelter for shelter in shelters}
    totals: dict[str, dict[str, int]] = {}
    for family in families:
        selected = assigned.get(family["id"])
        if selected is None or selected["id"] not in by_id:
            continue
        shelter_totals = totals.setdefault(selected["id"], dict.fromkeys(_RESOURCE_REQUIREMENTS, 0))
        for resource, quantity in resource_demands(family).items():
            if quantity is not None:
                shelter_totals[resource] += quantity
    deficits = dict.fromkeys(_RESOURCE_REQUIREMENTS, 0)
    for shelter_id, shelter_totals in totals.items():
        capacity = by_id[shelter_id].get("capacity") or {}
        for resource, limit in capacity.items():
            if resource in deficits and limit is not None:
                deficits[resource] += max(0, shelter_totals[resource] - int(limit))
    return deficits


def placement_outcomes(
    families: list[dict[str, Any]],
    shelters: list[dict[str, Any]],
    assigned: dict[str, dict[str, Any] | None],
) -> dict[str, dict[str, Any]]:
    """Independently classify each assignment, including arbitrary stale plans.

    ``assigned`` maps each family id to a shelter dictionary or ``None``.
    Outcomes are recomputed from the assignment and the supplied shelters, so a
    stale published plan and a nearest-shelter baseline are judged exactly like
    a fresh solve. ``confirmed`` means a live destination with known people
    capacity, no quantified resource shortage, and no outstanding transport
    request. Unknown counts and an explicit pickup request with no recorded
    transport confirmation are ``provisional``; quantified overbooking,
    missing/closed destinations and unmet requirements
    ``requires_intervention``. Unknown demand is never invented or counted as a
    deficit.
    """
    by_id = {shelter["id"]: shelter for shelter in shelters}
    loads: dict[str, int] = {}
    demand: dict[str, dict[str, int]] = {}
    for family in families:
        selected = assigned.get(family["id"])
        if selected is None or selected["id"] not in by_id:
            continue
        totals = demand.setdefault(selected["id"], dict.fromkeys(_RESOURCE_REQUIREMENTS, 0))
        loads[selected["id"]] = loads.get(selected["id"], 0) + household_size(family)
        for resource, quantity in resource_demands(family).items():
            if quantity is not None:
                totals[resource] += quantity

    outcomes: dict[str, dict[str, Any]] = {}
    for family in families:
        selected = assigned.get(family["id"])
        if selected is None:
            outcomes[family["id"]] = {
                "placement_status": "requires_intervention",
                "reasons": ["no_destination"],
            }
            continue
        current = by_id.get(selected["id"])
        if current is None:
            outcomes[family["id"]] = {
                "placement_status": "requires_intervention",
                "reasons": ["destination_unknown"],
            }
            continue
        reasons: list[str] = []
        status = "confirmed"

        def note(level: str, reason: str) -> None:
            nonlocal status
            if reason not in reasons:
                reasons.append(reason)
            if _OUTCOME_RANK[level] > _OUTCOME_RANK[status]:
                status = level

        # No transport confirmation is stored, so an explicit pickup request
        # always remains pending rather than being promised by a plan.
        if family["needs"].get("pickup_required") is True:
            note("provisional", "pickup_pending")

        capacity = current.get("capacity") or {}
        if current["status"] not in {"open", "full"}:
            note("requires_intervention", "destination_closed_or_invalid")
        for mismatch in compatibility_mismatches(family, current):
            # Resource keys are reported below with their quantified details.
            if mismatch not in _RESOURCE_REQUIREMENTS:
                note("requires_intervention", f"unsupported:{mismatch}")

        total = capacity.get("total_people")
        budget = current.get("allocation_budget")
        if total is None or budget is None:
            note("provisional", "people_capacity_unknown")
        else:
            # A full or closed site offers no new allocation budget.
            effective_budget = int(budget) if current["status"] == "open" else 0
            limit = max(0, min(int(total), effective_budget))
            if loads.get(current["id"], 0) > limit:
                note("requires_intervention", "people_capacity_overflow")

        demands = resource_demands(family)
        for resource in _RESOURCE_REQUIREMENTS:
            quantity = demands[resource]
            count = capacity.get(resource)
            if quantity is None:
                if count == 0:
                    note("requires_intervention", f"{resource}_shortage")
                elif count is None:
                    note("provisional", f"{resource}_unknown")
                else:
                    note("provisional", f"{resource}_demand_unknown")
            elif quantity > 0:
                if count is None:
                    note("provisional", f"{resource}_unknown")
                elif demand[current["id"]][resource] > int(count):
                    note("requires_intervention", f"{resource}_shortage")
        outcomes[family["id"]] = {"placement_status": status, "reasons": reasons}
    return outcomes


def distance(family: dict[str, Any], shelter: dict[str, Any]) -> float:
    """Great-circle distance in kilometers for the travel objectives."""
    start, end = family["location"], shelter["location"]
    lat1, lat2 = math.radians(start["latitude"]), math.radians(end["latitude"])
    dlat = lat2 - lat1
    dlon = math.radians(end["longitude"] - start["longitude"])
    a = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 6371.0088 * 2 * math.asin(math.sqrt(min(1.0, max(0.0, a))))


def _needs_score(family: dict[str, Any], shelter: dict[str, Any]) -> tuple[int, int]:
    unmet = compatibility_mismatches(family, shelter)
    clinical = sum(item in _CLINICAL_REQUIREMENTS for item in unmet)
    return clinical, len(unmet) - clinical


def _supply_cost(family: dict[str, Any], shelter: dict[str, Any]) -> int:
    fields = ["food", "water", "clothes"]
    if family["needs"].get("immediate_medication"):
        fields.append("medication")
    return household_size(family) * sum(
        _SUPPLY_PENALTY[shelter["resources"].get(field, "unknown")] for field in fields
    )


def allocate_disaster(
    families: list[dict[str, Any]],
    shelters: list[dict[str, Any]],
    prior_shelter: dict[str, str | None],
    *,
    max_solve_seconds: float | None = None,
    priority_profile: str | None = None,
    diagnostics: AllocationDiagnostics | None = None,
    stable: bool = False,
) -> tuple[dict[str, dict[str, Any] | None], dict[str, int]]:
    """Return complete choices and remaining budgets without mutating inputs.

    Minimum unmet clinical requirements, then other requirements, are determined
    per household. Because capacities are soft, these minima can all be achieved
    simultaneously; eliminating worse matches makes them hard solver guarantees,
    including on timeout. Subsequent objectives are solved in order, fixing each
    optimum before starting the next. An unproved stage stops the search.

    Distance is rounded to meters and summed per household. Supply labels are
    preferences weighted by household size, never invented inventory quantities.
    Quantified resource counts are hard capacity preferences: a proven zero
    deficit is fixed, while unavoidable shortage stays visible as overflow.
    Closed/absent shelters are the only reason a destination can be None.
    ``stable`` keeps the prior destination ahead of travel and supply preferences
    (after requirements and capacity) for an active operation; prior assignments
    also seed and hint the search.
    """
    started = time.monotonic()
    profile = DEFAULT_PRIORITY_PROFILE if priority_profile is None else priority_profile
    if profile not in PRIORITY_PROFILES:
        raise ValueError(f"Unknown allocation priority profile: {profile}")
    objective_names = PRIORITY_PROFILES[profile]
    if stable:
        # Retention follows every capacity objective and precedes utilization,
        # supplies and travel during an active plan's recomputation.
        stable_names = tuple(name for name in objective_names if name != "moves")
        insertion = max(stable_names.index(name) for name in _CAPACITY_OBJECTIVES) + 1
        objective_names = (*stable_names[:insertion], "moves", *stable_names[insertion:])
    if diagnostics is not None:
        diagnostics.profile = profile
        diagnostics.stages.clear()
        diagnostics.initial_score.clear()
        diagnostics.final_score.clear()
    remaining = {s["id"]: s["allocation_budget"] for s in shelters}
    destinations = sorted(
        (s for s in shelters if s["status"] in {"open", "full"}), key=lambda s: s["id"]
    )
    if not families or not destinations:
        if diagnostics is not None:
            diagnostics.status = "EMPTY" if not families else "NO_DESTINATION"
            diagnostics.elapsed_seconds = time.monotonic() - started
        return {f["id"]: None for f in families}, remaining

    ordered = sorted(families, key=lambda f: (f["created_at"], f["id"]))
    sizes = [household_size(f) for f in ordered]
    total_people = sum(sizes)
    totals = [int(s["capacity"]["total_people"]) for s in destinations]
    # A full shelter offers no new budget even if its stored count is positive.
    budgets = [s["allocation_budget"] if s["status"] == "open" else 0 for s in destinations]
    effective_capacity = [max(0, min(totals[j], budgets[j])) for j in range(len(destinations))]
    demands = [resource_demands(family) for family in ordered]
    resource_totals = {
        resource: sum(max(0, quantity.get(resource) or 0) for quantity in demands)
        for resource in _RESOURCE_REQUIREMENTS
    }
    # Missing counts are unknown, never a zero or invented stock level.
    resource_limits = [
        {
            resource: int(limit) if limit is not None else None
            for resource in _RESOURCE_REQUIREMENTS
            for limit in [destinations[j].get("capacity", {}).get(resource)]
        }
        for j in range(len(destinations))
    ]
    options: list[list[int]] = []
    trips: list[dict[int, int]] = []
    supplies: list[dict[int, int]] = []
    moves: list[dict[int, int]] = []
    for family in ordered:
        scores = [_needs_score(family, shelter) for shelter in destinations]
        best_needs = min(scores)
        eligible = [j for j, score in enumerate(scores) if score == best_needs]
        options.append(eligible)
        trips.append({j: round(distance(family, destinations[j]) * 1000) for j in eligible})
        supplies.append({j: _supply_cost(family, destinations[j]) for j in eligible})
        previous = prior_shelter.get(family["id"])
        moves.append(
            {j: int(previous is not None and previous != destinations[j]["id"]) for j in eligible}
        )

    def loads_for(selection: list[int]) -> list[int]:
        loads = [0] * len(destinations)
        for i, j in enumerate(selection):
            loads[j] += sizes[i]
        return loads

    def score(selection: list[int]) -> tuple[int, ...]:
        loads = loads_for(selection)
        physical = [max(0, loads[j] - totals[j]) for j in range(len(destinations))]
        by_name = {
            "physical_overflow": sum(physical),
            "budget_overflow": sum(max(0, loads[j] - budgets[j]) for j in range(len(destinations))),
            "peak_overflow": max(
                (1000 * physical[j] + max(1, totals[j]) - 1) // max(1, totals[j])
                for j in range(len(destinations))
            ),
            "resource_overflow": sum(
                max(
                    0,
                    sum(
                        demands[i].get(resource) or 0
                        for i, selected in enumerate(selection)
                        if selected == j
                    )
                    - limit,
                )
                for j in range(len(destinations))
                for resource, limit in resource_limits[j].items()
                if limit is not None
            ),
            "no_car_distance": sum(
                trips[i][j]
                for i, j in enumerate(selection)
                if not ordered[i]["resources"].get("has_car")
            ),
            "distance": sum(trips[i][j] for i, j in enumerate(selection)),
            "supplies": sum(supplies[i][j] for i, j in enumerate(selection)),
            "moves": sum(moves[i][j] for i, j in enumerate(selection)),
            "utilization": sum(
                max(0, 20 * loads[j] - step * effective_capacity[j])
                for j in range(len(destinations))
                for step in range(1, 20)
            ),
            "headroom": sum(
                max(0, 20 * loads[j] - 19 * effective_capacity[j]) for j in range(len(destinations))
            ),
        }
        return tuple(by_name[name] for name in objective_names)

    # Always have a complete, needs-respecting placement before calling CP-SAT.
    best = [0] * len(ordered)
    loads = [0] * len(destinations)
    resource_loads = [dict.fromkeys(_RESOURCE_REQUIREMENTS, 0) for _ in destinations]
    for i in sorted(
        range(len(ordered)),
        key=lambda i: (
            len(options[i]),
            not ordered[i]["needs"].get("immediate_medication", False),
            bool(ordered[i]["resources"].get("has_car")),
            -sizes[i],
            i,
        ),
    ):

        def seed_key(j: int) -> tuple[int, ...]:
            projected = loads[j] + sizes[i]
            marginal = {
                "physical_overflow": max(0, projected - totals[j]) - max(0, loads[j] - totals[j]),
                "budget_overflow": max(0, projected - budgets[j]) - max(0, loads[j] - budgets[j]),
                "peak_overflow": (1000 * max(0, projected - totals[j]) + max(1, totals[j]) - 1)
                // max(1, totals[j]),
                "resource_overflow": sum(
                    max(0, resource_loads[j][resource] + (demands[i].get(resource) or 0) - limit)
                    - max(0, resource_loads[j][resource] - limit)
                    for resource, limit in resource_limits[j].items()
                    if limit is not None
                ),
                "utilization": sum(
                    max(0, 20 * projected - step * effective_capacity[j])
                    - max(0, 20 * loads[j] - step * effective_capacity[j])
                    for step in range(1, 20)
                ),
                "headroom": max(0, 20 * projected - 19 * effective_capacity[j])
                - max(0, 20 * loads[j] - 19 * effective_capacity[j]),
                "supplies": supplies[i][j],
                "no_car_distance": trips[i][j] if not ordered[i]["resources"].get("has_car") else 0,
                "distance": trips[i][j],
                "moves": moves[i][j],
            }
            return tuple(marginal[name] for name in objective_names) + (j,)

        best[i] = min(options[i], key=seed_key)
        loads[best[i]] += sizes[i]
        for resource, quantity in demands[i].items():
            resource_loads[best[i]][resource] += quantity or 0

    # A prior complete result can be better than the greedy seed, particularly
    # after a bounded run. Retain it unless this invocation improves the score;
    # in stable mode an exact tie keeps the prior plan.
    previous = [
        next(
            (j for j in options[i] if destinations[j]["id"] == prior_shelter.get(f["id"])), best[i]
        )
        for i, f in enumerate(ordered)
    ]
    previous_score = score(previous)
    if previous_score < score(best) or (stable and previous_score == score(best)):
        best = previous
    best_score = score(best)

    if diagnostics is not None:
        diagnostics.initial_score = dict(zip(objective_names, best_score, strict=True))
        diagnostics.status = "OPTIMAL"

    global_utilization_bound = sum(
        max(0, 20 * total_people - step * sum(effective_capacity)) for step in range(1, 20)
    )
    # Jensen's lower bound is attainable when every site lies in the same 5%
    # utilization band. Then plain per-site bounds express the optimum exactly,
    # avoiding 19 auxiliary congestion variables per site in the common case.
    band_optimum = (
        profile == "balanced"
        and all(best_score[objective_names.index(name)] == 0 for name in _CAPACITY_OBJECTIVES)
        and best_score[objective_names.index("utilization")] == global_utilization_bound
        and sum(effective_capacity) > 0
    )
    band = min(19, 20 * total_people // max(1, sum(effective_capacity)))
    model = cp_model.CpModel()
    choices = [
        {j: model.new_bool_var(f"assign_{i}_{j}") for j in eligible}
        for i, eligible in enumerate(options)
    ]
    for row in choices:
        model.add_exactly_one(row.values())
    physical_overflow = []
    utilization = []
    headroom = []
    budget_overflow = []
    resource_overflow = []
    peak_overflow = model.new_int_var(0, total_people * 1000, "peak_overflow_per_thousand")
    for j in range(len(destinations)):
        load = cp_model.LinearExpr.sum(
            [sizes[i] * row[j] for i, row in enumerate(choices) if j in row]
        )
        physical = model.new_int_var(0, total_people, f"physical_overflow_{j}")
        budget = model.new_int_var(0, total_people, f"budget_overflow_{j}")
        model.add_max_equality(physical, [0, load - totals[j]])
        model.add_max_equality(budget, [0, load - budgets[j]])
        model.add(peak_overflow * max(1, totals[j]) >= physical * 1000)
        if "resource_overflow" in objective_names:
            for resource, limit in resource_limits[j].items():
                if limit is None:
                    continue
                used = cp_model.LinearExpr.sum(
                    [
                        (demands[i].get(resource) or 0) * row[j]
                        for i, row in enumerate(choices)
                        if j in row
                    ]
                )
                excess = model.new_int_var(
                    0,
                    resource_totals[resource],
                    f"{resource}_overflow_{j}",
                )
                model.add(excess >= used - limit)
                resource_overflow.append(excess)
        if "headroom" in objective_names:
            excess = model.new_int_var(0, total_people * 20, f"headroom_{j}")
            model.add(excess >= 20 * load - 19 * effective_capacity[j])
            headroom.append(excess)
        if band_optimum:
            model.add(20 * load >= band * effective_capacity[j])
            if band < 19:
                model.add(20 * load <= (band + 1) * effective_capacity[j])
        elif "utilization" in objective_names:
            for step in range(1, 20):
                excess = model.new_int_var(0, total_people * 20, f"utilization_{j}_{step}")
                model.add(excess >= 20 * load - step * effective_capacity[j])
                utilization.append(excess)
        physical_overflow.append(physical)
        budget_overflow.append(budget)

    def assignment_cost(
        costs: list[dict[int, int]], *, without_car: bool = False
    ) -> cp_model.LinearExpr:
        return cp_model.LinearExpr.sum(
            [
                costs[i][j] * variable
                for i, row in enumerate(choices)
                for j, variable in row.items()
                if not without_car or not ordered[i]["resources"].get("has_car")
            ]
        )

    objective_map = {
        "physical_overflow": cp_model.LinearExpr.sum(physical_overflow),
        "budget_overflow": cp_model.LinearExpr.sum(budget_overflow),
        "peak_overflow": peak_overflow,
        "resource_overflow": cp_model.LinearExpr.sum(resource_overflow),
        "no_car_distance": assignment_cost(trips, without_car=True),
        "distance": assignment_cost(trips),
        "supplies": assignment_cost(supplies),
        "moves": assignment_cost(moves),
        "headroom": cp_model.LinearExpr.sum(headroom),
        "utilization": (
            cp_model.LinearExpr.constant(global_utilization_bound)
            if band_optimum
            else cp_model.LinearExpr.sum(utilization)
        ),
    }
    lower_bounds = {
        "physical_overflow": max(0, total_people - sum(totals)),
        "budget_overflow": max(0, total_people - sum(budgets)),
        "peak_overflow": (
            1000 * max(0, total_people - sum(totals)) + sum(max(1, total) for total in totals) - 1
        )
        // sum(max(1, total) for total in totals),
        "resource_overflow": 0,
        "utilization": global_utilization_bound,
        "headroom": max(0, 20 * total_people - 19 * sum(effective_capacity)),
        "supplies": sum(min(row.values()) for row in supplies),
        "distance": sum(min(row.values()) for row in trips),
        "no_car_distance": sum(
            min(trips[i].values())
            for i, family in enumerate(ordered)
            if not family["resources"].get("has_car")
        ),
    }
    objectives = [objective_map[name] for name in objective_names]
    solver = cp_model.CpSolver()
    solver.parameters.num_search_workers = 1
    solver.parameters.random_seed = 0
    seconds = DEFAULT_SOLVE_SECONDS if max_solve_seconds is None else max_solve_seconds
    deadline = time.monotonic() + max(0.0, seconds)
    for index, objective in enumerate(objectives):
        # An attained valid lower bound proves optimality without search.
        lower_bound = lower_bounds.get(objective_names[index], 0)
        if best_score[index] == lower_bound:
            model.add(objective == lower_bound)
            if diagnostics is not None:
                diagnostics.stages.append(
                    {
                        "objective": objective_names[index],
                        "status": "OPTIMAL",
                        "value": lower_bound,
                        "bound": lower_bound,
                        "seconds": 0.0,
                    }
                )
            continue
        time_left = deadline - time.monotonic()
        if time_left <= 0:
            if diagnostics is not None:
                diagnostics.status = "TIME_LIMIT"
            logger.info("Allocation search budget exhausted; retaining complete best placement.")
            break
        model.clear_hints()
        for i, row in enumerate(choices):
            for j, variable in row.items():
                model.add_hint(variable, int(best[i] == j))
        model.add(objective <= best_score[index])
        model.minimize(objective)
        solver.parameters.max_time_in_seconds = time_left
        stage_started = time.monotonic()
        status = solver.solve(model)
        if diagnostics is not None:
            diagnostics.status = solver.status_name(status)
            diagnostics.stages.append(
                {
                    "objective": objective_names[index],
                    "status": solver.status_name(status),
                    "value": solver.objective_value
                    if status in {cp_model.OPTIMAL, cp_model.FEASIBLE}
                    else None,
                    "bound": solver.best_objective_bound,
                    "seconds": round(time.monotonic() - stage_started, 6),
                }
            )
        if status == cp_model.MODEL_INVALID or status == cp_model.INFEASIBLE:
            raise RuntimeError(f"Invalid allocation model: {solver.status_name(status)}")
        if status not in {cp_model.OPTIMAL, cp_model.FEASIBLE}:
            logger.info("Allocation search stopped without a solution; retaining complete seed.")
            break
        candidate = [
            next(j for j, variable in row.items() if solver.boolean_value(variable))
            for row in choices
        ]
        candidate_score = score(candidate)
        if candidate_score < best_score:
            best, best_score = candidate, candidate_score
        if status != cp_model.OPTIMAL:
            logger.info("Allocation stage %s not proved optimal; retaining best placement.", index)
            break
        model.add(objective == best_score[index])

    assigned: dict[str, dict[str, Any] | None] = {}
    for i, family in enumerate(ordered):
        selected = destinations[best[i]]
        assigned[family["id"]] = selected
        remaining[selected["id"]] -= sizes[i]
    if diagnostics is not None:
        diagnostics.final_score = dict(zip(objective_names, best_score, strict=True))
        diagnostics.elapsed_seconds = time.monotonic() - started
    return assigned, remaining
