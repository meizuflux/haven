"""Public, read-only views over the disposable Golden Gate Estates demo dataset.

These routes exist only so the anonymous browser demo can reuse the data produced by
``just demo-data`` without embedding operator credentials or opening writes to visitors. They
never authenticate, never mutate, and reject every disaster ID except the demo fixture.
"""

from typing import Annotated

from litestar import Router, get
from litestar.params import FromPath, QueryParameter

from haven.api_common import error, require_disaster
from haven.db import connect
from haven.openapi import (
    AlertPage,
    EvacuationPreview,
    Family,
    FamilyPage,
    Plan,
    PlanPage,
    ReportList,
    errors,
)
from haven.routers.activity import ActivityList
from haven.rows import FAMILY_COLUMNS, family_from_row, projection

DEMO_DISASTER_ID = "golden_gate_hurricane"


def require_demo(disaster_id: str) -> None:
    if disaster_id != DEMO_DISASTER_ID:
        error(404, "demo_not_found", "That disaster is not part of the public demo.")


@get(
    "/demo/disasters/{disaster_id:str}/families",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. Households from the disposable demo dataset.",
)
async def demo_families(
    disaster_id: FromPath[str],
    limit: Annotated[int, QueryParameter(ge=1, le=1000)] = 100,
    offset: Annotated[int, QueryParameter(ge=0)] = 0,
) -> FamilyPage:
    require_demo(disaster_id)
    from haven.routers.families import list_families

    return await list_families.fn(disaster_id, limit, offset)


@get(
    "/demo/families/{family_id:str}",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. One household from the disposable demo dataset.",
)
async def demo_family(family_id: FromPath[str]) -> Family:
    async with connect() as connection:
        await require_disaster(connection, DEMO_DISASTER_ID)
        row = await (
            await connection.execute(
                f"SELECT {projection(FAMILY_COLUMNS)} FROM families WHERE id = ? AND disaster_id = ?",
                (family_id, DEMO_DISASTER_ID),
            )
        ).fetchone()
    if row is None:
        error(404, "family_not_found", "Family not found in the public demo.")
    return family_from_row(row)


@get(
    "/demo/disasters/{disaster_id:str}/plans",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. Latest plans from the disposable demo dataset.",
)
async def demo_plans(
    disaster_id: FromPath[str],
    limit: Annotated[int, QueryParameter(ge=1, le=1000)] = 100,
    offset: Annotated[int, QueryParameter(ge=0)] = 0,
) -> PlanPage:
    require_demo(disaster_id)
    from haven.routers.coordination import list_plans

    return await list_plans.fn(disaster_id, limit, offset)


@get(
    "/demo/families/{family_id:str}/plan",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. The latest plan for a demo household.",
)
async def demo_plan(family_id: FromPath[str]) -> Plan:
    from haven.allocation import public_plan

    async with connect() as connection:
        await require_disaster(connection, DEMO_DISASTER_ID)
        owner = await (
            await connection.execute(
                "SELECT 1 FROM families WHERE id = ? AND disaster_id = ?",
                (family_id, DEMO_DISASTER_ID),
            )
        ).fetchone()
        if owner is None:
            error(404, "family_not_found", "Family not found in the public demo.")
        row = await (
            await connection.execute(
                "SELECT plan_json FROM plans WHERE family_id = ? ORDER BY version DESC LIMIT 1",
                (family_id,),
            )
        ).fetchone()
    if row is None:
        error(404, "plan_not_found", "No plan has been generated for this demo family.")
    return public_plan(row[0] if isinstance(row[0], dict) else __import__("json").loads(row[0]))


@get(
    "/demo/disasters/{disaster_id:str}/alerts",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. Current alerts from the disposable demo dataset.",
)
async def demo_alerts(
    disaster_id: FromPath[str],
    limit: Annotated[int, QueryParameter(ge=1, le=1000)] = 100,
    offset: Annotated[int, QueryParameter(ge=0)] = 0,
) -> AlertPage:
    require_demo(disaster_id)
    from haven.routers.alerts import list_alerts

    return await list_alerts.fn(disaster_id, limit, offset)


@get(
    "/demo/disasters/{disaster_id:str}/reports",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. Family reports from the disposable demo dataset.",
)
async def demo_reports(disaster_id: FromPath[str]) -> ReportList:
    require_demo(disaster_id)
    from haven.routers.coordination import list_reports

    return await list_reports.fn(disaster_id)


@get(
    "/demo/disasters/{disaster_id:str}/activity",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. Activity from the disposable demo dataset.",
)
async def demo_activity(
    disaster_id: FromPath[str],
    limit: Annotated[int, QueryParameter(ge=1, le=1000)] = 50,
) -> ActivityList:
    require_demo(disaster_id)
    from haven.routers.activity import list_activity

    return await list_activity.fn(disaster_id, limit)


@get(
    "/demo/disasters/{disaster_id:str}/evacuation/preview",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. The seeded comparison for the disposable demo dataset.",
)
async def demo_preview(disaster_id: FromPath[str]) -> EvacuationPreview:
    require_demo(disaster_id)
    from haven.routers.hurricane import evacuation_preview

    return await evacuation_preview.fn(disaster_id)


router = Router(
    path="/",
    route_handlers=[
        demo_families,
        demo_family,
        demo_plans,
        demo_plan,
        demo_alerts,
        demo_reports,
        demo_activity,
        demo_preview,
    ],
    tags=["Demo"],
)
