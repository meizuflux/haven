"""Application startup orchestration for database setup and reconciliation."""

import json

import apsw

from haven.allocation import recompute_inactive
from haven.db import connect, initialize_schema
from haven.migrations import migrate_database, validate_schema_version


async def _needs_reconciliation(connection: apsw.AsyncConnection) -> bool:
    """Whether any inactive disaster has legacy or missing plan/ledger state."""
    rows = await (
        await connection.execute(
            "SELECT f.id, p.plan_json, a.family_id, a.shelter_id FROM families f "
            "LEFT JOIN plans p ON p.id = ("
            "  SELECT id FROM plans WHERE family_id = f.id ORDER BY version DESC LIMIT 1"
            ") "
            "LEFT JOIN current_assignments a ON a.family_id = f.id "
            "WHERE NOT EXISTS ("
            "  SELECT 1 FROM hurricane_status h "
            "  WHERE h.disaster_id = f.disaster_id AND h.phase = 'active'"
            ")"
        )
    ).fetchall()
    if not rows:
        return False
    for _family_id, plan_json, assignment_family_id, assignment_shelter_id in rows:
        if plan_json is None or assignment_family_id is None:
            return True
        try:
            plan = json.loads(plan_json)
        except (TypeError, ValueError):
            return True
        if not isinstance(plan, dict):
            return True
        if "_allocation_fingerprint" not in plan or "capacity_reserved" not in plan:
            return True
        selected = plan.get("shelter")
        selected_id = selected.get("id") if isinstance(selected, dict) else None
        if plan.get("capacity_reserved") is not (selected_id is not None):
            return True
        if assignment_shelter_id != selected_id:
            return True
    return False


async def initialize_database() -> None:
    """Create and migrate the schema, then reconcile legacy plans once if needed."""
    async with connect() as connection:
        await validate_schema_version(connection)
    await initialize_schema()
    async with connect() as connection:
        await migrate_database(connection)
        if not await _needs_reconciliation(connection):
            return
        # Existing installations may contain recommendation-only plans. Reconcile
        # them through the same ledger as live edits before serving requests.
        await connection.execute("BEGIN IMMEDIATE")
        try:
            disasters = await (
                await connection.execute("SELECT id FROM disasters ORDER BY id")
            ).fetchall()
            await recompute_inactive(connection, (row[0] for row in disasters))
            await connection.execute("COMMIT")
        except BaseException:
            await connection.execute("ROLLBACK")
            raise
