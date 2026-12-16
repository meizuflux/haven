"""Litestar application entry point."""

import logging
import os

import apsw
from litestar import Litestar, Request, Router, get
from litestar.config.cors import CORSConfig
from litestar.exceptions import HTTPException
from litestar.middleware import DefineMiddleware
from litestar.openapi import OpenAPIConfig
from litestar.openapi.plugins import SwaggerRenderPlugin
from litestar.openapi.spec import Components, SecurityScheme
from litestar.response import Response

from haven.auth import DatabaseTokenAuthMiddleware
from haven.db import connect, database_path
from haven.demo_data import DEMO_DISASTER_ID
from haven.demo_session import (
    DemoScopeMiddleware,
    cleanup_demo_sessions,
    create_demo_session,
    reset_demo_session,
)
from haven.openapi import DisasterList, errors
from haven.routers import demo_read as demo_read_routes
from haven.routers.accounts import router as accounts_router
from haven.routers.activity import router as activity_router
from haven.routers.alerts import router as alerts_router
from haven.routers.coordination import router as coordination_router
from haven.routers.families import router as families_router
from haven.routers.hurricane import router as hurricane_router
from haven.routers.relief import disasters_for
from haven.routers.relief import router as relief_router
from haven.startup import initialize_database

logger = logging.getLogger(__name__)


@get("/health", responses=errors(500))
async def health() -> dict[str, str]:
    """Report whether the database exists, is initialized, and can be reached."""
    path = database_path()
    try:
        ready = path.is_file() and path.stat().st_size > 0
    except OSError:
        ready = False
    if not ready:
        raise HTTPException(
            status_code=503,
            detail="Database is unavailable.",
            extra={"code": "service_unavailable"},
        )
    try:
        async with connect() as connection:
            row = await (
                await connection.execute(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' "
                    "AND name IN ('users', 'disasters', 'families')"
                )
            ).fetchone()
    except apsw.Error as exc:
        raise HTTPException(
            status_code=503,
            detail="Database is unavailable.",
            extra={"code": "service_unavailable"},
        ) from exc
    if row is None or row[0] < 3:
        raise HTTPException(
            status_code=503,
            detail="Database is not initialized.",
            extra={"code": "service_unavailable"},
        )
    return {"status": "ok"}


@get(
    "/demo/disasters",
    tags=["Demo"],
    responses=errors(404, 500),
    description="Public, read-only. Disasters in the disposable demo dataset.",
)
async def demo_disasters() -> DisasterList:
    async with demo_read_routes.demo_connect() as connection:
        result = await disasters_for(connection)
        return {
            "disasters": [
                disaster
                for disaster in result["disasters"]
                if disaster["id"] == DEMO_DISASTER_ID
            ]
        }


def http_error(request: Request, exc: HTTPException) -> Response:
    code = exc.extra.get("code") if isinstance(exc.extra, dict) else None
    defaults = {
        401: "unauthorized",
        403: "forbidden",
        404: "not_found",
        405: "method_not_allowed",
        409: "conflict",
        503: "service_unavailable",
    }
    return Response(
        {
            "error": {
                "code": code or defaults.get(exc.status_code, "invalid_request"),
                "message": exc.detail,
            }
        },
        status_code=exc.status_code,
    )


def server_error(request: Request, exc: Exception) -> Response:
    logger.exception("Unhandled error while handling %s %s", request.method, request.url.path)
    return Response(
        {"error": {"code": "server_error", "message": "Internal server error."}}, status_code=500
    )


class PrivateCacheMiddleware:
    """Prevent caching authenticated or session-bound responses."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        header_names = {key.lower() for key, _ in scope.get("headers", [])}
        private = (
            b"authorization" in header_names
            or path.startswith("/api/demo")
            or path in {"/api/auth/login", "/api/auth/register", "/api/me", "/api/auth/logout"}
        )
        if not private:
            await self.app(scope, receive, send)
            return

        async def send_private(message):
            if message["type"] == "http.response.start":
                headers = [
                    (key, value)
                    for key, value in message.get("headers", [])
                    if key.lower() != b"cache-control"
                ]
                headers.append((b"cache-control", b"no-store"))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_private)


def _cors_origins() -> list[str]:
    raw = os.environ.get("CORS_ORIGINS")
    if raw is None:
        return ["*"]
    return [origin.strip() for origin in raw.split(",") if origin.strip()]


app = Litestar(
    route_handlers=[
        health,
        Router(
            path="/api",
            route_handlers=[
                accounts_router,
                families_router,
                relief_router,
                coordination_router,
                alerts_router,
                activity_router,
                hurricane_router,
                Router(
                    path="/",
                    route_handlers=[
                        demo_disasters,
                        demo_read_routes.demo_families,
                        demo_read_routes.demo_family,
                        demo_read_routes.demo_plans,
                        demo_read_routes.demo_plan,
                        demo_read_routes.demo_shelters,
                        demo_read_routes.demo_updates,
                        demo_read_routes.demo_hurricane,
                        demo_read_routes.demo_alerts,
                        demo_read_routes.demo_reports,
                        demo_read_routes.demo_activity,
                        demo_read_routes.demo_preview,
                    ],
                    tags=["Demo"],
                ),
                create_demo_session,
                reset_demo_session,
                Router(
                    path="/demo/operator",
                    route_handlers=[
                        families_router,
                        relief_router,
                        coordination_router,
                        alerts_router,
                        activity_router,
                        hurricane_router,
                    ],
                    include_in_schema=False,
                ),
                Router(
                    path="/demo/resident",
                    route_handlers=[
                        families_router,
                        relief_router,
                        coordination_router,
                        hurricane_router,
                    ],
                    include_in_schema=False,
                ),
            ],
        ),
    ],
    on_startup=[initialize_database, cleanup_demo_sessions],
    # Web dashboard and Expo dev servers run on other origins; restrict with CORS_ORIGINS.
    cors_config=CORSConfig(allow_origins=_cors_origins(), allow_credentials=False),
    middleware=[
        DefineMiddleware(PrivateCacheMiddleware),
        DefineMiddleware(DemoScopeMiddleware),
        DefineMiddleware(DatabaseTokenAuthMiddleware),
    ],
    exception_handlers={HTTPException: http_error, Exception: server_error},
    openapi_config=OpenAPIConfig(
        title="Haven API",
        version="0.1.0",
        components=Components(
            security_schemes={
                "BearerAuth": SecurityScheme(
                    type="http",
                    scheme="bearer",
                    description="Opaque session token returned by login.",
                )
            }
        ),
        render_plugins=[SwaggerRenderPlugin()],
    ),
)
