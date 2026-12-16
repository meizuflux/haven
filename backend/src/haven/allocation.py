"""Database orchestration for family-to-shelter allocation.

Call :func:`recompute_disasters` inside the caller's ``BEGIN IMMEDIATE``
transaction. ``current_assignments`` is the active reservation ledger;
``plans`` remains the versioned family-facing history. Shelter
``capacity.available_people`` is derived free space, while
``shelter_capacity_budgets`` retains the operator-set allocation budget.

Active operations use the workflow helpers in this module and
:mod:`haven.workflows`: drafts are isolated from the published ledger, and a
planning edit invalidates a draft instead of silently republishing a new plan.
"""

import asyncio
import hashlib
import json
from collections.abc import Iterable
from typing import Any, cast
from uuid import uuid4

import apsw

from haven.allocation_policy import (
    AllocationDiagnostics,
    allocate_disaster,
    compatibility_mismatches,
    household_size,
    placement_outcomes,
    resource_demands,
)
from haven.auth import now, timestamp
from haven.openapi import Plan
from haven.rows import (
    ALLOCATION_FAMILY_COLUMNS,
    ALLOCATION_SHELTER_COLUMNS,
    allocation_family_from_row,
    allocation_shelter_from_row,
    projection,
    row_mapping,
)

# Workflow state lives in dedicated tables created on demand. Keeping the
# definitions here avoids touching the versioned application schema while
# remaining idempotent for every database that uses the allocation API.
_DRAFT_TABLE = "allocation_drafts"
_PUBLISHED_DIAGNOSTICS_TABLE = "allocation_published_diagnostics"


def _loads(value: str) -> dict[str, Any]:
    return json.loads(value)


async def planning_active(connection: apsw.AsyncConnection, disaster_id: str) -> bool:
    """Return whether operators have issued an evacuation order for the disaster."""
    row = await (
        await connection.execute(
            "SELECT 1 FROM hurricane_status WHERE disaster_id = ? AND phase = 'active'",
            (disaster_id,),
        )
    ).fetchone()
    return row is not None


async def load_allocation_budgets(
    connection: apsw.AsyncConnection,
    shelter_ids: Iterable[str],
    *,
    persist_missing: bool = True,
) -> dict[str, int]:
    """Resolve each shelter's total allocation budget.

    Legacy databases may lack a budget row while ``capacity_json.available_people``
    already reflects active reservations. The missing budget is therefore the
    current free space plus the reservations recorded in the ledger, never just
    the post-reservation free value. Read-only callers such as the evacuation
    preview pass ``persist_missing=False`` so they remain write-free.
    """
    ids = sorted(set(shelter_ids))
    if not ids:
        return {}
    marks = ",".join("?" for _ in ids)
    rows = await (
        await connection.execute(
            "SELECT s.id, s.capacity_json, b.allocation_budget, "
            "COALESCE((SELECT SUM(a.people) FROM current_assignments a "
            "WHERE a.shelter_id = s.id), 0) "
            "FROM shelters s LEFT JOIN shelter_capacity_budgets b ON b.shelter_id = s.id "
            f"WHERE s.id IN ({marks})",
            ids,
        )
    ).fetchall()
    budgets: dict[str, int] = {}
    missing: list[tuple[str, int]] = []
    for shelter_id, capacity_json, budget, reserved in rows:
        if budget is not None:
            budgets[shelter_id] = max(0, int(budget))
            continue
        capacity = json.loads(capacity_json) if capacity_json else {}
        available = capacity.get("available_people")
        if available is None:
            available = capacity.get("total_people", 0)
        derived = max(0, int(available or 0) + int(reserved or 0))
        budgets[shelter_id] = derived
        missing.append((shelter_id, derived))
    if persist_missing:
        for shelter_id, budget in missing:
            await connection.execute(
                "INSERT INTO shelter_capacity_budgets (shelter_id, allocation_budget) "
                "VALUES (?, ?) ON CONFLICT(shelter_id) DO NOTHING",
                (shelter_id, budget),
            )
    return budgets


async def _ensure_column(
    connection: apsw.AsyncConnection, table: str, column: str, declaration: str
) -> None:
    rows = await (await connection.execute(f"PRAGMA table_info({table})")).fetchall()
    if column not in {row[1] for row in rows}:
        await connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} {declaration}")


async def _ensure_workflow_tables(connection: apsw.AsyncConnection) -> None:
    """Create isolated workflow state without changing the application schema version."""
    await connection.execute(
        f"CREATE TABLE IF NOT EXISTS {_DRAFT_TABLE} ("
        "disaster_id TEXT PRIMARY KEY REFERENCES disasters(id) ON DELETE CASCADE, "
        "revision TEXT NOT NULL, activation_id TEXT, snapshot_hash TEXT NOT NULL, "
        "draft_json TEXT NOT NULL, solution_json TEXT, outcomes_json TEXT, "
        "support_counts_json TEXT, diagnostics_json TEXT, "
        "invalidated_destinations_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL)"
    )
    await connection.execute(
        f"CREATE TABLE IF NOT EXISTS {_PUBLISHED_DIAGNOSTICS_TABLE} ("
        "disaster_id TEXT PRIMARY KEY REFERENCES disasters(id) ON DELETE CASCADE, "
        "revision TEXT NOT NULL, assignment_hash TEXT NOT NULL, "
        "diagnostics_json TEXT NOT NULL, updated_at TEXT NOT NULL)"
    )
    await _ensure_column(connection, _PUBLISHED_DIAGNOSTICS_TABLE, "assignment_hash", "TEXT")
    await _ensure_column(connection, _DRAFT_TABLE, "activation_id", "TEXT")
    await _ensure_column(connection, _DRAFT_TABLE, "solution_json", "TEXT")
    await _ensure_column(connection, _DRAFT_TABLE, "outcomes_json", "TEXT")
    await _ensure_column(connection, _DRAFT_TABLE, "support_counts_json", "TEXT")
    await _ensure_column(connection, _DRAFT_TABLE, "diagnostics_json", "TEXT")
    await _ensure_column(
        connection, _DRAFT_TABLE, "invalidated_destinations_json", "TEXT NOT NULL DEFAULT '[]'"
    )


async def clear_workflow_state(connection: apsw.AsyncConnection, disaster_id: str) -> None:
    """Remove draft and diagnostics state for a new or reset operation."""
    await _ensure_workflow_tables(connection)
    await connection.execute(f"DELETE FROM {_DRAFT_TABLE} WHERE disaster_id = ?", (disaster_id,))
    await connection.execute(
        f"DELETE FROM {_PUBLISHED_DIAGNOSTICS_TABLE} WHERE disaster_id = ?", (disaster_id,)
    )


async def invalidate_allocation_draft(
    connection: apsw.AsyncConnection, disaster_id: str
) -> list[str]:
    """Invalidate a draft after a planning edit and flag its former destinations.

    The published plan and the existing ``current_assignments`` ledger are left
    untouched. The returned shelter IDs are the former destinations that the
    edit may have affected, so callers can surface them to an operator.
    """
    await _ensure_workflow_tables(connection)
    row = await (
        await connection.execute(
            f"SELECT draft_json, invalidated_destinations_json FROM {_DRAFT_TABLE} "
            "WHERE disaster_id = ?",
            (disaster_id,),
        )
    ).fetchone()
    if row is None:
        return []
    draft = json.loads(row[0])
    invalidated = set(json.loads(row[1]))
    for move in draft.get("moves", []):
        if move.get("to_shelter_id"):
            invalidated.add(move["to_shelter_id"])
    await connection.execute(
        f"UPDATE {_DRAFT_TABLE} SET snapshot_hash = '', invalidated_destinations_json = ? "
        "WHERE disaster_id = ?",
        (json.dumps(sorted(invalidated)), disaster_id),
    )
    return sorted(invalidated)


async def assignment_fingerprint(connection: apsw.AsyncConnection, disaster_id: str) -> str:
    """Hash the exact published family-to-shelter ledger for diagnostics freshness."""
    rows = await (
        await connection.execute(
            "SELECT family_id, shelter_id, people FROM current_assignments "
            "WHERE disaster_id = ? ORDER BY family_id",
            (disaster_id,),
        )
    ).fetchall()
    canonical = json.dumps([list(row) for row in rows], separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


async def published_diagnostics_for(
    connection: apsw.AsyncConnection, disaster_id: str
) -> dict[str, Any] | None:
    """Return diagnostics only when they describe the currently displayed ledger.

    Read-only demo databases may predate the isolated workflow tables, so a
    missing table means diagnostics are simply unavailable.
    """
    try:
        row = await (
            await connection.execute(
                f"SELECT assignment_hash, diagnostics_json FROM {_PUBLISHED_DIAGNOSTICS_TABLE} "
                "WHERE disaster_id = ?",
                (disaster_id,),
            )
        ).fetchone()
    except apsw.Error:
        return None
    if row is None:
        return None
    if await assignment_fingerprint(connection, disaster_id) != row[0]:
        return None
    return cast(dict[str, Any], json.loads(row[1]))


async def set_shelter_allocation_budget(
    connection: apsw.AsyncConnection,
    shelter_id: str,
    requested_available: int,
    *,
    exclude_disaster_id: str | None = None,
) -> int:
    """Set free capacity from an operator PATCH without evicting reservations.

    The API's ``available_people`` value is the currently unreserved amount.
    Thus PATCHing that value back unchanged reconstructs the same budget by
    adding the active reservations. Reservations that the same edit releases
    (for example moving a shelter to another disaster) are excluded so they are
    never counted twice. The budget may exceed physical capacity when existing
    reservations or forced placements already do so.
    """
    row = await (
        await connection.execute(
            "SELECT 1 FROM shelters WHERE id = ?",
            (shelter_id,),
        )
    ).fetchone()
    if row is None:
        return 0
    reserved_sql = "SELECT COALESCE(SUM(people), 0) FROM current_assignments WHERE shelter_id = ?"
    reserved_params: list[Any] = [shelter_id]
    if exclude_disaster_id is not None:
        reserved_sql += " AND disaster_id != ?"
        reserved_params.append(exclude_disaster_id)
    reserved_row = await (await connection.execute(reserved_sql, reserved_params)).fetchone()
    if reserved_row is None:
        raise RuntimeError("The shelter reservation aggregate returned no row.")
    # Existing reservations may already exceed physical capacity. Keep their
    # full accounting budget so a capacity edit cannot silently discard them.
    budget = max(0, int(requested_available)) + int(reserved_row[0])
    await connection.execute(
        "INSERT INTO shelter_capacity_budgets (shelter_id, allocation_budget) VALUES (?, ?) "
        "ON CONFLICT(shelter_id) DO UPDATE SET allocation_budget = excluded.allocation_budget",
        (shelter_id, budget),
    )
    return budget


def _snapshot_shelter(shelter: dict[str, Any]) -> dict[str, Any]:
    """Include selected-shelter inputs while excluding derived free capacity."""
    return {
        "id": shelter["id"],
        "location": shelter["location"],
        "status": shelter["status"],
        "capacity": {
            "total_people": shelter["capacity"]["total_people"],
            "allocation_budget": shelter["allocation_budget"],
        },
        "capabilities": shelter["capabilities"],
        "resources": shelter["resources"],
    }


def _family_snapshot(family: dict[str, Any]) -> dict[str, Any]:
    return {
        "adults": family["adults"],
        "children": family["children"],
        "location": family["location"],
        "needs": family["needs"],
        "resources": family["resources"],
    }


def _plan(
    family: dict[str, Any],
    selected: dict[str, Any] | None,
    *,
    updated_at: str,
    alerts: list[dict[str, Any]],
    placement_status: str,
    placement_reasons: list[str],
) -> dict[str, Any]:
    reasons = list(placement_reasons)
    # A full or otherwise non-open destination never promises space, even if a
    # caller somehow supplies a confirmed outcome.
    unresolved = placement_status != "confirmed" or bool(reasons)
    if selected is not None and selected["status"] != "open":
        unresolved = True
        if selected["status"] == "full" and "destination_full" not in reasons:
            reasons.append("destination_full")
    if unresolved:
        code = (
            "placement_provisional"
            if placement_status == "provisional" and selected is not None
            else "placement_requires_intervention"
        )
        detail = ", ".join(reasons) if reasons else placement_status
        alerts = [
            *alerts,
            {
                "code": code,
                "severity": "warning" if code == "placement_provisional" else "critical",
                **(
                    {"shelter_id": selected["id"], "shelter_name": selected["name"]}
                    if selected
                    else {}
                ),
                "message": (
                    "This placement is not confirmed. "
                    f"Placement reasons: {detail}. "
                    "Do not assume space or that all listed needs will be met; "
                    "confirm support before traveling."
                ),
            },
        ]

    instructions = ["Check official local emergency updates."]
    pickup_required = bool(family["needs"].get("pickup_required"))
    if selected is None:
        reason = "No open or full shelter is currently listed as a possible destination. Contact emergency management to arrange a safe alternative."
        status = "no_match"
    else:
        mismatch = any(alert["code"] == "shelter_needs_mismatch" for alert in alerts)
        overflow = any(alert["code"] == "shelter_capacity_overflow" for alert in alerts)
        if unresolved and placement_status == "provisional":
            reason = (
                "This is a provisional destination. Some capacity, resource or transport "
                "details are unknown, so space and support are not confirmed. Review the "
                "placement alert and confirm them before traveling."
            )
        elif unresolved:
            reason = (
                "This is an unresolved destination. Do not assume that space or all of your "
                "listed needs will be met. Review the placement alert and coordinate support "
                "before traveling."
            )
        elif mismatch and overflow:
            reason = "Assigned to this shelter to provide a destination; review the capacity and needs alerts and coordinate support."
        elif mismatch:
            reason = "This is the best listed destination available, but it may not match all your needs. Review the critical alert."
        elif overflow:
            reason = "Assigned to this shelter despite its reported capacity limit. Coordinate overflow support using the alert."
        else:
            reason = "Has space for your whole household and matches your listed shelter needs."
        status = "recommended"
        if unresolved:
            instructions.insert(
                0,
                f"Confirm space and support at {selected['name']} before traveling there.",
            )
        else:
            instructions.insert(
                0, f"Travel to {selected['name']} if local officials say it is safe to do so."
            )
        if mismatch:
            instructions.append(
                "Confirm support for your listed needs at this shelter before traveling."
            )
        if overflow:
            instructions.append(
                "This shelter may be over its reported capacity; coordinate overflow support."
            )
        if selected["status"] == "full":
            instructions.append(
                "This shelter is marked full; do not assume an open space is available."
            )
        if pickup_required:
            instructions.append(
                "Arrange pickup transportation with the shelter or emergency management; "
                "pickup is not guaranteed."
            )
        if family["needs"].get("immediate_medication") or family["needs"].get("medical_notes"):
            instructions.append("Bring your medication and any required medical supplies.")
        pet_spaces = resource_demands(family)["pet_spaces"]
        if pet_spaces is None or pet_spaces > 0:
            instructions.append("Bring supplies for your pets.")
        if not family["resources"].get("has_car"):
            instructions.append("Check official transportation assistance before traveling.")
    return {
        "family_id": family["id"],
        "disaster_id": family["disaster_id"],
        "status": status,
        "placement_status": placement_status,
        "shelter": {
            "id": selected["id"],
            "name": selected["name"],
            "address": selected["address"],
            "location": selected["location"],
            "status": selected["status"],
            "capacity": {"total_people": selected["capacity"]["total_people"]},
            "capabilities": selected["capabilities"],
            "resources": selected["resources"],
        }
        if selected
        else None,
        "reason": reason,
        "instructions": instructions,
        "alerts": alerts,
        "capacity_reserved": selected is not None,
        "_allocation_fingerprint": _fingerprint(family, selected),
        "updated_at": updated_at,
    }


def _assignment_alerts(
    family: dict[str, Any],
    selected: dict[str, Any] | None,
    remaining_by_shelter: dict[str, int],
) -> list[dict[str, Any]]:
    if selected is None:
        return [
            {
                "code": "no_open_shelter",
                "severity": "critical",
                "message": "No open or full shelter is listed. Arrange a safe destination immediately.",
            }
        ]

    effective_budget = selected["allocation_budget"] if selected["status"] == "open" else 0
    used = effective_budget - remaining_by_shelter[selected["id"]]
    total = int(selected["capacity"]["total_people"])
    physical_overflow = max(0, used - total)
    budget_overflow = max(0, used - effective_budget)
    alerts = []
    if budget_overflow or physical_overflow or selected["status"] == "full":
        if physical_overflow:
            message = (
                f"{selected['name']} is over its listed capacity by {physical_overflow} people. "
                "Coordinate overflow support."
            )
        else:
            message = (
                f"{selected['name']} has no reported free capacity. "
                "Coordinate overflow support for this placement."
            )
        alerts.append(
            {
                "code": "shelter_capacity_overflow",
                "severity": "critical" if physical_overflow else "warning",
                "shelter_id": selected["id"],
                "shelter_name": selected["name"],
                "assigned_people": used,
                "total_people": total,
                "people_over_capacity": physical_overflow,
                "people_over_allocation_budget": budget_overflow,
                "message": message,
            }
        )

    mismatches = compatibility_mismatches(family, selected)
    if mismatches:
        alerts.append(
            {
                "code": "shelter_needs_mismatch",
                "severity": "critical",
                "shelter_id": selected["id"],
                "shelter_name": selected["name"],
                "unmet_requirements": mismatches,
                "message": (
                    f"{selected['name']} does not list support for all of this household's needs. "
                    "Confirm the placement and coordinate support."
                ),
            }
        )
    return alerts


def _fingerprint(family: dict[str, Any], selected: dict[str, Any] | None) -> str:
    inputs = {
        "family": _family_snapshot(family),
        "selected_shelter": _snapshot_shelter(selected) if selected else None,
    }
    canonical = json.dumps(inputs, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def public_plan(plan: dict[str, Any]) -> Plan:
    """Return the family-facing plan without its internal version fingerprint."""
    return cast(
        Plan, {key: value for key, value in plan.items() if key != "_allocation_fingerprint"}
    )


def _same_plan(candidate: dict[str, Any], previous: dict[str, Any]) -> bool:
    return all(candidate.get(key) == previous.get(key) for key in candidate if key != "updated_at")


def solve_pool(
    families: list[dict[str, Any]],
    shelters: list[dict[str, Any]],
    prior_shelter: dict[str, str | None],
    *,
    stable: bool = False,
    diagnostics: AllocationDiagnostics | None = None,
) -> tuple[dict[str, dict[str, Any] | None], dict[str, int]]:
    """Call the solver with reviewed-assignment semantics.

    ``stable`` asks it to prefer previous assignments after requirements and
    capacity during an active operation. Diagnostics are optional solver
    evidence; they are persisted with a draft and reused when it is published.
    """
    return allocate_disaster(
        families,
        shelters,
        prior_shelter,
        stable=stable,
        diagnostics=diagnostics,
    )


async def persist_assignment(
    connection: apsw.AsyncConnection,
    disaster_id: str,
    families: list[dict[str, Any]],
    shelters: list[dict[str, Any]],
    assigned: dict[str, dict[str, Any] | None],
    outcomes: dict[str, dict[str, Any]],
    *,
    changed_at: str | None = None,
) -> dict[str, Plan]:
    """Persist one reviewed assignment without solving.

    Used by ordinary recomputation and by draft publication. The caller owns
    the immediate transaction, so reservations, derived free capacity, plans,
    outcomes and diagnostics commit together.
    """
    now_text = changed_at or timestamp(now())
    await connection.execute(
        "DELETE FROM current_assignments WHERE disaster_id = ?", (disaster_id,)
    )
    remaining_by_shelter = {
        shelter["id"]: shelter["allocation_budget"] if shelter["status"] == "open" else 0
        for shelter in shelters
    }
    for family in families:
        selected = assigned[family["id"]]
        people = household_size(family) if selected else 0
        if selected is not None:
            remaining_by_shelter[selected["id"]] -= people
        await connection.execute(
            "INSERT INTO current_assignments (family_id, disaster_id, shelter_id, people, updated_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (family["id"], disaster_id, selected["id"] if selected else None, people, now_text),
        )

    # Keep the existing public capacity field meaningful: free, unreserved
    # places. Non-open shelters offer no effective capacity and cannot expose
    # positive free space. The baseline stays in shelter_capacity_budgets.
    for shelter in shelters:
        capacity = dict(shelter["capacity"])
        if shelter["status"] == "open":
            free = remaining_by_shelter[shelter["id"]]
            capacity["available_people"] = max(0, min(int(capacity["total_people"]), free))
        else:
            capacity["available_people"] = 0
        await connection.execute(
            "UPDATE shelters SET capacity_json = ? WHERE id = ?",
            (json.dumps(capacity, sort_keys=True), shelter["id"]),
        )

    # Persist only material changes, preserving plan version and timestamp on
    # repeated generation or empty/identical updates.
    result: dict[str, Plan] = {}
    for family in families:
        row = await (
            await connection.execute(
                "SELECT version, plan_json FROM plans WHERE family_id = ? "
                "ORDER BY version DESC LIMIT 1",
                (family["id"],),
            )
        ).fetchone()
        previous = (int(row[0]), _loads(row[1])) if row is not None else None
        selected = assigned[family["id"]]
        outcome = outcomes[family["id"]]
        candidate = _plan(
            family,
            selected,
            updated_at=now_text,
            alerts=_assignment_alerts(family, selected, remaining_by_shelter),
            placement_status=outcome["placement_status"],
            placement_reasons=list(outcome["reasons"]),
        )
        if previous and _same_plan(candidate, previous[1]):
            result[family["id"]] = public_plan(previous[1])
            continue
        version = previous[0] + 1 if previous else 1
        candidate["version"] = version
        await connection.execute(
            "INSERT INTO plans (id, family_id, version, plan_json, updated_at) VALUES (?, ?, ?, ?, ?)",
            (
                "plan_" + uuid4().hex,
                family["id"],
                version,
                json.dumps(candidate, sort_keys=True),
                now_text,
            ),
        )
        result[family["id"]] = public_plan(candidate)
    return result


def _pending_plan(family: dict[str, Any], *, updated_at: str) -> dict[str, Any]:
    """Safe placeholder plan for a household added during an active operation.

    It reserves nothing and promises no destination until an operator reviews
    and publishes an allocation draft.
    """
    return {
        "family_id": family["id"],
        "disaster_id": family["disaster_id"],
        "status": "no_match",
        "placement_status": "provisional",
        "shelter": None,
        "reason": (
            "Your household was added during an active evacuation. An operator must "
            "review and publish your shelter assignment before you travel."
        ),
        "instructions": [
            "Wait for an operator to publish your shelter assignment before traveling.",
            "Check official local emergency updates.",
            "Contact emergency management if you need immediate assistance.",
        ],
        "alerts": [
            {
                "code": "assignment_pending",
                "severity": "warning",
                "message": (
                    "Your shelter assignment is pending operator review. "
                    "Do not assume space at any shelter yet."
                ),
            }
        ],
        "capacity_reserved": False,
        "_allocation_fingerprint": _fingerprint(family, None),
        "updated_at": updated_at,
    }


async def persist_pending_plan(connection: apsw.AsyncConnection, family_id: str) -> Plan:
    """Persist a provisional pending plan without touching the active ledger."""
    row = await (
        await connection.execute(
            f"SELECT {projection(ALLOCATION_FAMILY_COLUMNS)} FROM families WHERE id = ?",
            (family_id,),
        )
    ).fetchone()
    if row is None:
        raise RuntimeError("Cannot persist a pending plan for a missing family.")
    family = allocation_family_from_row(row)
    now_text = timestamp(now())
    previous_row = await (
        await connection.execute(
            "SELECT version, plan_json FROM plans WHERE family_id = ? "
            "ORDER BY version DESC LIMIT 1",
            (family_id,),
        )
    ).fetchone()
    previous = (int(previous_row[0]), _loads(previous_row[1])) if previous_row else None
    candidate = _pending_plan(family, updated_at=now_text)
    if previous and _same_plan(candidate, previous[1]):
        return public_plan(previous[1])
    version = previous[0] + 1 if previous else 1
    candidate["version"] = version
    await connection.execute(
        "INSERT INTO plans (id, family_id, version, plan_json, updated_at) VALUES (?, ?, ?, ?, ?)",
        (
            "plan_" + uuid4().hex,
            family_id,
            version,
            json.dumps(candidate, sort_keys=True),
            now_text,
        ),
    )
    return public_plan(candidate)


async def refresh_active_assignment(
    connection: apsw.AsyncConnection,
    disaster_id: str,
    *,
    changed_at: str | None = None,
) -> dict[str, Plan]:
    """Repersist the published active ledger after a household-only edit.

    Destinations are preserved exactly, but household sizes, derived free
    capacity, placement outcomes, plans and alerts are reconciled together.
    """
    family_rows = await (
        await connection.execute(
            f"SELECT {projection(ALLOCATION_FAMILY_COLUMNS)} FROM families "
            "WHERE disaster_id = ? ORDER BY created_at, id",
            (disaster_id,),
        )
    ).fetchall()
    shelter_rows = await (
        await connection.execute(
            f"SELECT {projection(ALLOCATION_SHELTER_COLUMNS)} FROM shelters "
            "WHERE disaster_id = ? ORDER BY id",
            (disaster_id,),
        )
    ).fetchall()
    families = [allocation_family_from_row(row) for row in family_rows]
    shelter_values = [row_mapping(row, ALLOCATION_SHELTER_COLUMNS) for row in shelter_rows]
    budgets = await load_allocation_budgets(
        connection, (values["id"] for values in shelter_values), persist_missing=True
    )
    shelters = [
        allocation_shelter_from_row(row, budgets[values["id"]])
        for row, values in zip(shelter_rows, shelter_values, strict=True)
    ]
    by_id = {shelter["id"]: shelter for shelter in shelters}
    assignment_rows = await (
        await connection.execute(
            "SELECT family_id, shelter_id FROM current_assignments WHERE disaster_id = ?",
            (disaster_id,),
        )
    ).fetchall()
    current = dict(cast(list[tuple[str, str | None]], assignment_rows))
    # Households added during an active operation have no ledger row until an
    # operator publishes a draft; leave their pending plans untouched.
    ledger_families = [family for family in families if family["id"] in current]
    assigned = {family["id"]: by_id.get(current.get(family["id"])) for family in ledger_families}
    outcomes = placement_outcomes(ledger_families, shelters, assigned)
    return await persist_assignment(
        connection,
        disaster_id,
        ledger_families,
        shelters,
        assigned,
        outcomes,
        changed_at=changed_at or timestamp(now()),
    )


async def recompute_disasters(
    connection: apsw.AsyncConnection,
    disaster_ids: Iterable[str],
    *,
    changed_at: str | None = None,
) -> dict[str, Plan]:
    """Rebuild inactive assignments and material plan versions for given pools.

    The caller owns an immediate write transaction. All prior reservations in
    the supplied disasters are read before allocation. All households are
    reconsidered together; retaining a reservation is a final tie-breaker after
    needs, capacity, supplies, and travel. Reservations are released when their
    shelter closes or moves to another disaster.
    Capacity limits may be exceeded to give every household a destination;
    affected plans carry alerts. If no compatible shelter is available, the
    best clinical/other-needs match is selected with a critical alert.
    A family moved between disasters or shelters cannot consume capacity twice.
    The returned map contains each affected family's current persisted plan.

    Active operations must be reallocated through a reviewed draft instead; see
    :func:`recompute_after_edit` and :mod:`haven.workflows`.
    """
    ids = sorted(set(disaster_ids))
    if not ids:
        return {}
    now_text = changed_at or timestamp(now())
    marks = ",".join("?" for _ in ids)

    prior_rows = await (
        await connection.execute(
            f"SELECT family_id, shelter_id FROM current_assignments WHERE disaster_id IN ({marks})",
            ids,
        )
    ).fetchall()
    prior_shelter = dict(cast(list[tuple[str, str | None]], prior_rows))

    family_rows = await (
        await connection.execute(
            f"SELECT {projection(ALLOCATION_FAMILY_COLUMNS)} "
            f"FROM families WHERE disaster_id IN ({marks}) ORDER BY disaster_id, created_at, id",
            ids,
        )
    ).fetchall()
    families_by_disaster: dict[str, list[dict[str, Any]]] = {disaster_id: [] for disaster_id in ids}
    for row in family_rows:
        family = allocation_family_from_row(row)
        families_by_disaster[family["disaster_id"]].append(family)

    shelter_rows = await (
        await connection.execute(
            f"SELECT {projection(ALLOCATION_SHELTER_COLUMNS)} "
            f"FROM shelters WHERE disaster_id IN ({marks}) ORDER BY disaster_id, id",
            ids,
        )
    ).fetchall()
    shelter_values = [row_mapping(row, ALLOCATION_SHELTER_COLUMNS) for row in shelter_rows]
    budgets = await load_allocation_budgets(
        connection, (values["id"] for values in shelter_values), persist_missing=True
    )
    shelters_by_disaster: dict[str, list[dict[str, Any]]] = {disaster_id: [] for disaster_id in ids}
    for row, values in zip(shelter_rows, shelter_values, strict=True):
        shelter = allocation_shelter_from_row(row, budgets[values["id"]])
        shelters_by_disaster[values["disaster_id"]].append(shelter)

    solved: list[tuple[str, dict[str, dict[str, Any] | None], dict[str, dict[str, Any]]]] = []
    for disaster_id in ids:
        families = families_by_disaster[disaster_id]
        shelters = shelters_by_disaster[disaster_id]
        assigned, _ = await asyncio.to_thread(solve_pool, families, shelters, prior_shelter)
        outcomes = placement_outcomes(families, shelters, assigned)
        solved.append((disaster_id, assigned, outcomes))

    result: dict[str, Plan] = {}
    await connection.execute(f"DELETE FROM current_assignments WHERE disaster_id IN ({marks})", ids)
    for disaster_id, assigned, outcomes in solved:
        result.update(
            await persist_assignment(
                connection,
                disaster_id,
                families_by_disaster[disaster_id],
                shelters_by_disaster[disaster_id],
                assigned,
                outcomes,
                changed_at=now_text,
            )
        )
    return result


async def reallocate_disaster(
    connection: apsw.AsyncConnection,
    disaster_id: str,
    *,
    changed_at: str | None = None,
) -> dict[str, Plan]:
    """Single-pool convenience wrapper retained for startup reconciliation."""
    return await recompute_disasters(connection, (disaster_id,), changed_at=changed_at)


async def recompute_inactive(
    connection: apsw.AsyncConnection, disaster_ids: Iterable[str]
) -> dict[str, Plan]:
    """Recompute only pools without an active evacuation operation."""
    ids = sorted(set(disaster_ids))
    active = {disaster_id for disaster_id in ids if await planning_active(connection, disaster_id)}
    return await recompute_disasters(
        connection, (disaster_id for disaster_id in ids if disaster_id not in active)
    )


async def recompute_after_edit(
    connection: apsw.AsyncConnection, disaster_ids: Iterable[str]
) -> dict[str, Plan]:
    """Recompute inactive pools and invalidate drafts for active operations.

    Planning edits must never silently publish new assignments once an
    evacuation order is active. The published ledger and plans stay untouched;
    a pending draft is marked stale until an operator creates a new one.
    """
    ids = sorted(set(disaster_ids))
    active = [disaster_id for disaster_id in ids if await planning_active(connection, disaster_id)]
    for disaster_id in active:
        await invalidate_allocation_draft(connection, disaster_id)
    return await recompute_inactive(connection, ids)
