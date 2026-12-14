"""Public, read-only views over the isolated disposable Golden Gate Estates demo dataset.

These routes are the only anonymous data surface. They read ``DEMO_DATABASE_PATH``, a database
created exclusively by ``just demo-data``; when that setting is absent or the file is missing they
fail closed instead of falling back to the application database. Keeping the demo source isolated
means records introduced into the real application database (even under the same disaster ID) and
derived previews/alerts can never appear here. No route authenticates or mutates.
"""

import json
from contextlib import AsyncExitStack, asynccontextmanager
from typing import Annotated

import apsw
from litestar import Router, get
from litestar.params import FromPath, QueryParameter

from haven.api_common import error, require_disaster
from haven.db import connect_to, demo_database_path
from haven.demo_data import DEMO_SEED_VERSION
from haven.openapi import (
    AlertPage,
    DisasterList,
    EvacuationPreview,
    Family,
    FamilyPage,
    HurricaneStatus,
    Plan,
    PlanPage,
    ReportList,
    ShelterList,
    UpdateList,
    errors,
)
from haven.routers.activity import ActivityList, activity_for
from haven.routers.alerts import alerts_for
from haven.routers.coordination import plans_for, reports_for
from haven.routers.families import families_for
from haven.routers.hurricane import preview_for, status_for
from haven.routers.relief import disasters_for, shelters_for, updates_for
from haven.rows import FAMILY_COLUMNS, family_from_row, projection

DEMO_DISASTER_ID = "golden_gate_hurricane"


def require_demo(disaster_id: str) -> None:
    if disaster_id != DEMO_DISASTER_ID:
        error(404, "demo_not_found", "That disaster is not part of the public demo.")


def demo_connection_path():
    path = demo_database_path()
    if path is None or not path.is_file():
        error(404, "demo_not_configured", "The public demo is not configured on this server.")
    return path


@asynccontextmanager
async def demo_connect():
    path = demo_connection_path()
    async with AsyncExitStack() as stack:
        try:
            connection = await stack.enter_async_context(connect_to(path, readonly=True))
            marker = await (
                await connection.execute(
                    "SELECT seed_version FROM demo_seed WHERE disaster_id = ?", (DEMO_DISASTER_ID,)
                )
            ).fetchone()
        except apsw.Error:
            marker = None
            connection = None
        if connection is None or marker is None or marker[0] != DEMO_SEED_VERSION:
            error(404, "demo_not_configured", "The public demo is not configured on this server.")
        yield connection


@get(
    "/demo/disasters",
    tags=["Demo"],
    responses=errors(404, 500),
    description="Public, read-only. Disasters in the disposable demo dataset.",
)
async def demo_disasters() -> DisasterList:
    async with demo_connect() as connection:
        return await disasters_for(connection)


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
    async with demo_connect() as connection:
        return await families_for(connection, disaster_id, limit, offset)


@get(
    "/demo/families/{family_id:str}",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. One household from the disposable demo dataset.",
)
async def demo_family(family_id: FromPath[str]) -> Family:
    async with demo_connect() as connection:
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
    async with demo_connect() as connection:
        return await plans_for(connection, disaster_id, limit, offset)


@get(
    "/demo/families/{family_id:str}/plan",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. The latest plan for a demo household.",
)
async def demo_plan(family_id: FromPath[str]) -> Plan:
    from haven.allocation import public_plan

    async with demo_connect() as connection:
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
    return public_plan(row[0] if isinstance(row[0], dict) else json.loads(row[0]))


@get(
    "/demo/disasters/{disaster_id:str}/shelters",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. Shelters from the disposable demo dataset.",
)
async def demo_shelters(disaster_id: FromPath[str]) -> ShelterList:
    require_demo(disaster_id)
    async with demo_connect() as connection:
        return await shelters_for(connection, disaster_id)


@get(
    "/demo/disasters/{disaster_id:str}/updates",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. Broadcasts from the disposable demo dataset.",
)
async def demo_updates(disaster_id: FromPath[str]) -> UpdateList:
    require_demo(disaster_id)
    async with demo_connect() as connection:
        return await updates_for(connection, disaster_id)


@get(
    "/demo/disasters/{disaster_id:str}/hurricane",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. Hurricane phase from the disposable demo dataset.",
)
async def demo_hurricane(disaster_id: FromPath[str]) -> HurricaneStatus:
    require_demo(disaster_id)
    async with demo_connect() as connection:
        return await status_for(connection, disaster_id)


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
    async with demo_connect() as connection:
        return await alerts_for(connection, disaster_id, limit, offset)


@get(
    "/demo/disasters/{disaster_id:str}/reports",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. Family reports from the disposable demo dataset.",
)
async def demo_reports(disaster_id: FromPath[str]) -> ReportList:
    require_demo(disaster_id)
    async with demo_connect() as connection:
        return await reports_for(connection, disaster_id)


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
    async with demo_connect() as connection:
        return await activity_for(connection, disaster_id, limit)


@get(
    "/demo/disasters/{disaster_id:str}/evacuation/preview",
    tags=["Demo"],
    responses=errors(400, 404, 500),
    description="Public, read-only. The seeded comparison for the disposable demo dataset.",
)
async def demo_preview(disaster_id: FromPath[str]) -> EvacuationPreview:
    require_demo(disaster_id)
    async with demo_connect() as connection:
        return await preview_for(connection, disaster_id)


router = Router(
    path="/",
    route_handlers=[
        demo_disasters,
        demo_families,
        demo_family,
        demo_plans,
        demo_plan,
        demo_shelters,
        demo_updates,
        demo_hurricane,
        demo_alerts,
        demo_reports,
        demo_activity,
        demo_preview,
    ],
    tags=["Demo"],
)
