"""Stable allocation drafts and atomic publication for active operations.

A draft is a reviewed, versioned solution rather than a promise to solve again
later. It records the exact assignment, placement outcomes, support counts and
solver diagnostics. Publication validates the activation and planning snapshot,
then persists that stored solution in the caller's single ``BEGIN IMMEDIATE``
transaction. No solver runs during publication.
"""

import asyncio
import hashlib
import json
from dataclasses import dataclass
from typing import Any, cast

import apsw

from haven.allocation import (
    _ensure_workflow_tables,
    _family_snapshot,
    _snapshot_shelter,
    assignment_fingerprint,
    persist_assignment,
    planning_active,
    solve_pool,
)
from haven.allocation_policy import AllocationDiagnostics, distance, placement_outcomes
from haven.auth import now, timestamp
from haven.openapi import AllocationDraft, AllocationMove
from haven.rows import (
    ALLOCATION_FAMILY_COLUMNS,
    ALLOCATION_SHELTER_COLUMNS,
    allocation_family_from_row,
    allocation_shelter_from_row,
    projection,
    row_mapping,
)

_OUTCOME_ORDER = ("confirmed", "provisional", "requires_intervention")


class AllocationWorkflowError(Exception):
    """A recoverable draft or publication conflict."""

    status_code = 409
    code = "allocation_conflict"


class AllocationInactive(AllocationWorkflowError):
    code = "allocation_inactive"


class AllocationDraftStale(AllocationWorkflowError):
    code = "allocation_draft_stale"


@dataclass(frozen=True)
class PlanningInputs:
    families: list[dict[str, Any]]
    shelters: list[dict[str, Any]]
    prior: dict[str, str | None]
    snapshot_hash: str


def _canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


async def planning_inputs(connection: apsw.AsyncConnection, disaster_id: str) -> PlanningInputs:
    """Load the exact planning inputs and a hash used to reject stale drafts."""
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
    prior_rows = await (
        await connection.execute(
            "SELECT family_id, shelter_id FROM current_assignments "
            "WHERE disaster_id = ? ORDER BY family_id",
            (disaster_id,),
        )
    ).fetchall()
    families = [allocation_family_from_row(row) for row in family_rows]
    budgets = dict(
        cast(
            list[tuple[str, int]],
            await (
                await connection.execute(
                    "SELECT b.shelter_id, b.allocation_budget FROM shelter_capacity_budgets b "
                    "JOIN shelters s ON s.id = b.shelter_id WHERE s.disaster_id = ?",
                    (disaster_id,),
                )
            ).fetchall(),
        )
    )
    shelters = []
    for row in shelter_rows:
        values = row_mapping(row, ALLOCATION_SHELTER_COLUMNS)
        budget = budgets.get(values["id"])
        if budget is None:
            budget = int(json.loads(values["capacity_json"])["available_people"])
        shelters.append(allocation_shelter_from_row(row, max(0, int(budget))))
    prior = dict(cast(list[tuple[str, str | None]], prior_rows))
    snapshot = {
        "families": [{"id": family["id"], **_family_snapshot(family)} for family in families],
        "shelters": [_snapshot_shelter(shelter) for shelter in shelters],
        "prior": prior,
    }
    return PlanningInputs(
        families=families,
        shelters=shelters,
        prior=prior,
        snapshot_hash=hashlib.sha256(_canonical(snapshot).encode()).hexdigest(),
    )


async def _activation_id(connection: apsw.AsyncConnection, disaster_id: str) -> str:
    row = await (
        await connection.execute(
            "SELECT broadcast_update_id, started_at FROM hurricane_status "
            "WHERE disaster_id = ? AND phase = 'active'",
            (disaster_id,),
        )
    ).fetchone()
    if row is None:
        raise AllocationInactive("Allocation drafts require an active evacuation operation.")
    return str(row[0] or row[1] or "active")


def _support_counts(outcomes: dict[str, dict[str, Any]]) -> dict[str, int]:
    counts = dict.fromkeys(_OUTCOME_ORDER, 0)
    for outcome in outcomes.values():
        status = outcome["placement_status"]
        counts[status] = counts.get(status, 0) + 1
    return counts


def _revision(
    activation_id: str,
    snapshot_hash: str,
    counts: dict[str, int],
    solution: dict[str, str | None],
) -> str:
    """Bind a revision to one activation, its support counts and exact solution."""
    token = "".join(ch for ch in activation_id if ch.isalnum() or ch in "_-")[:64] or "active"
    digest = hashlib.sha256(
        _canonical(
            {
                "activation": activation_id,
                "snapshot": snapshot_hash,
                "counts": counts,
                "solution": solution,
            }
        ).encode()
    ).hexdigest()[:24]
    summary = ".".join(str(counts[status]) for status in _OUTCOME_ORDER)
    return f"{token}:{summary}:{digest}"


def _diagnostic_payload(diagnostics: AllocationDiagnostics) -> dict[str, Any]:
    """Project solver evidence onto the public contract, dropping unavailable fields."""
    stages = []
    for stage in diagnostics.stages:
        item: dict[str, Any] = {
            "objective": stage.get("objective"),
            "status": stage.get("status"),
        }
        if stage.get("value") is not None:
            item["value"] = stage["value"]
        if stage.get("bound") is not None:
            item["bound"] = stage["bound"]
        stages.append(item)
    return {
        "profile": diagnostics.profile,
        "status": diagnostics.status,
        "elapsed_seconds": round(max(0.0, float(diagnostics.elapsed_seconds)), 6),
        "stages": stages,
    }


def _diff(
    families: list[dict[str, Any]],
    shelters: list[dict[str, Any]],
    assigned: dict[str, dict[str, Any] | None],
    prior: dict[str, str | None],
) -> tuple[list[AllocationMove], float | None]:
    """Versioned moves in initial family order plus mean travel change per household."""
    by_shelter = {shelter["id"]: shelter for shelter in shelters}
    moves: list[AllocationMove] = []
    deltas: list[float] = []
    for family in families:
        previous_id = prior.get(family["id"])
        target = assigned.get(family["id"])
        target_id = target["id"] if target else None
        previous = by_shelter.get(previous_id) if previous_id else None
        if previous_id != target_id:
            moves.append(
                AllocationMove(
                    family_id=family["id"],
                    from_shelter_id=previous_id,
                    to_shelter_id=target_id,
                )
            )
        if previous is not None and target is not None:
            deltas.append(distance(family, target) - distance(family, previous))
        elif target is not None:
            deltas.append(distance(family, target))
        elif previous is not None:
            deltas.append(-distance(family, previous))
    mean = sum(deltas) / len(deltas) if deltas else None
    return moves, None if mean is None else round(mean, 6)


async def draft_allocation(connection: apsw.AsyncConnection, disaster_id: str) -> AllocationDraft:
    """Solve and store a reviewed stable solution without touching the ledger."""
    if not await planning_active(connection, disaster_id):
        raise AllocationInactive("Allocation drafts require an active evacuation operation.")
    activation_id = await _activation_id(connection, disaster_id)
    await _ensure_workflow_tables(connection)
    inputs = await planning_inputs(connection, disaster_id)
    diagnostics = AllocationDiagnostics()
    assigned, _ = await asyncio.to_thread(
        solve_pool,
        inputs.families,
        inputs.shelters,
        inputs.prior,
        stable=True,
        diagnostics=diagnostics,
    )
    outcomes = placement_outcomes(inputs.families, inputs.shelters, assigned)
    moves, mean_delta = _diff(inputs.families, inputs.shelters, assigned, inputs.prior)
    solution: dict[str, str | None] = {}
    for family in inputs.families:
        selected = assigned[family["id"]]
        solution[family["id"]] = selected["id"] if selected else None
    counts = _support_counts(outcomes)
    revision = _revision(activation_id, inputs.snapshot_hash, counts, solution)
    draft: AllocationDraft = {
        "revision": revision,
        "moves": moves,
        "unresolved_households": counts["provisional"] + counts["requires_intervention"],
        "mean_km_delta": mean_delta,
    }
    stamp = timestamp(now())
    await connection.execute(
        "INSERT INTO allocation_drafts (disaster_id, revision, activation_id, snapshot_hash, "
        "draft_json, solution_json, outcomes_json, support_counts_json, diagnostics_json, "
        "invalidated_destinations_json, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?) "
        "ON CONFLICT(disaster_id) DO UPDATE SET revision = excluded.revision, "
        "activation_id = excluded.activation_id, snapshot_hash = excluded.snapshot_hash, "
        "draft_json = excluded.draft_json, solution_json = excluded.solution_json, "
        "outcomes_json = excluded.outcomes_json, "
        "support_counts_json = excluded.support_counts_json, "
        "diagnostics_json = excluded.diagnostics_json, "
        "invalidated_destinations_json = '[]', created_at = excluded.created_at",
        (
            disaster_id,
            revision,
            activation_id,
            inputs.snapshot_hash,
            _canonical(draft),
            _canonical(solution),
            _canonical(outcomes),
            _canonical(counts),
            _canonical(_diagnostic_payload(diagnostics)),
            stamp,
        ),
    )
    return draft


async def _invalidated_names(
    connection: apsw.AsyncConnection, disaster_id: str, shelter_ids: set[str]
) -> str:
    if not shelter_ids:
        return ""
    marks = ",".join("?" for _ in shelter_ids)
    rows = await (
        await connection.execute(
            f"SELECT name FROM shelters WHERE disaster_id = ? AND id IN ({marks}) ORDER BY id",
            (disaster_id, *sorted(shelter_ids)),
        )
    ).fetchall()
    names = [str(row[0]) for row in rows]
    if not names:
        return ", ".join(sorted(shelter_ids))
    return ", ".join(names)


def _reviewed_assignment(
    inputs: PlanningInputs,
    solution: dict[str, str | None],
    outcomes: dict[str, dict[str, Any]],
) -> dict[str, dict[str, Any] | None]:
    by_id = {shelter["id"]: shelter for shelter in inputs.shelters}
    family_ids = {family["id"] for family in inputs.families}
    if set(solution) != family_ids or set(outcomes) != family_ids:
        raise AllocationDraftStale(
            "The allocation draft does not match the current households. Create a new draft."
        )
    assigned: dict[str, dict[str, Any] | None] = {}
    for family_id, shelter_id in solution.items():
        if shelter_id is None:
            assigned[family_id] = None
            continue
        shelter = by_id.get(shelter_id)
        if shelter is None:
            raise AllocationDraftStale(
                "A reviewed destination is no longer available. Create a new draft."
            )
        assigned[family_id] = shelter
    return assigned


async def publish_allocation(
    connection: apsw.AsyncConnection, disaster_id: str, revision: str
) -> None:
    """Atomically persist the reviewed solution; the solver does not run again.

    The caller owns the ``BEGIN IMMEDIATE`` transaction. Every validation and
    the stored assignment commit together, so a stale revision, reset or failed
    write leaves both the draft and the published plan intact.
    """
    await _ensure_workflow_tables(connection)
    row = await (
        await connection.execute(
            "SELECT revision, activation_id, snapshot_hash, solution_json, outcomes_json, "
            "diagnostics_json, invalidated_destinations_json "
            "FROM allocation_drafts WHERE disaster_id = ?",
            (disaster_id,),
        )
    ).fetchone()
    if row is None:
        raise AllocationDraftStale(
            "No allocation draft exists. Create a new draft before publishing."
        )
    if row[0] != revision:
        raise AllocationDraftStale(
            "The allocation draft revision does not match. Create a new draft before publishing."
        )
    if not await planning_active(connection, disaster_id):
        raise AllocationInactive("The evacuation operation is no longer active.")
    if await _activation_id(connection, disaster_id) != row[1]:
        raise AllocationDraftStale(
            "The allocation draft belongs to an earlier activation. Create a new draft."
        )
    invalidated = set(json.loads(row[6]))
    if not row[2] or invalidated:
        names = await _invalidated_names(connection, disaster_id, invalidated)
        detail = f" Invalidated destinations: {names}." if names else ""
        raise AllocationDraftStale(
            "A planning edit invalidated this allocation draft. Create a new draft." + detail
        )
    inputs = await planning_inputs(connection, disaster_id)
    if inputs.snapshot_hash != row[2]:
        raise AllocationDraftStale(
            "Planning inputs changed after this draft was created. Create a new draft."
        )
    if row[3] is None or row[4] is None or row[5] is None:
        raise AllocationDraftStale(
            "The stored review is incomplete. Create a new draft before publishing."
        )
    solution = cast(dict[str, str | None], json.loads(row[3]))
    outcomes = cast(dict[str, dict[str, Any]], json.loads(row[4]))
    assigned = _reviewed_assignment(inputs, solution, outcomes)
    await persist_assignment(
        connection,
        disaster_id,
        inputs.families,
        inputs.shelters,
        assigned,
        outcomes,
        changed_at=timestamp(now()),
    )
    fingerprint = await assignment_fingerprint(connection, disaster_id)
    await connection.execute(
        "INSERT INTO allocation_published_diagnostics "
        "(disaster_id, revision, assignment_hash, diagnostics_json, updated_at) "
        "VALUES (?, ?, ?, ?, ?) "
        "ON CONFLICT(disaster_id) DO UPDATE SET revision = excluded.revision, "
        "assignment_hash = excluded.assignment_hash, "
        "diagnostics_json = excluded.diagnostics_json, updated_at = excluded.updated_at",
        (disaster_id, revision, fingerprint, row[5], timestamp(now())),
    )
    await connection.execute("DELETE FROM allocation_drafts WHERE disaster_id = ?", (disaster_id,))
