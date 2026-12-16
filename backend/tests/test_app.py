import asyncio
import logging
import sqlite3

import pytest
from litestar.exceptions import HTTPException
from litestar.testing import TestClient

from haven.app import _cors_origins, app, health


def test_startup_creates_schema_and_health_endpoint(tmp_path, monkeypatch):
    database = tmp_path / "test.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(database))
    with TestClient(app=app) as client:
        response = client.get("/health")
        assert response.status_code == 200
        assert response.json() == {"status": "ok"}
    with sqlite3.connect(database) as connection:
        tables = {
            row[0]
            for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
        }
    assert (
        not {
            "organizations",
            "resource_types",
            "inventory",
            "needs",
            "shipments",
            "hubs",
            "hub_staff",
            "supply_requests",
            "pledges",
            "custom_submissions",
            "pickup_requests",
        }
        & tables
    )
    assert {
        "users",
        "sessions",
        "disasters",
        "families",
        "shelters",
        "plans",
        "disaster_updates",
        "reports",
    } <= tables


def test_openapi_docs_and_schema(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "schema.sqlite3"))
    with TestClient(app=app) as client:
        docs = client.get("/schema")
        assert docs.status_code == 200
        assert "SwaggerUIBundle" in docs.text
        assert "redoc.standalone.js" not in docs.text
        schema = client.get("/schema/openapi.json")
        assert schema.status_code == 200
        assert schema.json()["info"]["title"] == "Haven API"
        assert {"/api/auth/login", "/api/me"} <= schema.json()["paths"].keys()
        paths = schema.json()["paths"]
        assert not any(
            path in paths
            for path in (
                "/api/needs",
                "/api/shipments",
                "/api/organizations",
                "/api/inventory",
                "/api/resource-types",
                "/api/hubs",
                "/api/hubs/nearby",
                "/api/pledges",
                "/api/requests",
                "/api/custom",
            )
        )
        assert {
            "/api/disasters",
            "/api/families",
            "/api/families/{family_id}",
            "/api/shelters",
            "/api/shelters/{shelter_id}",
            "/api/families/{family_id}/plan/generate",
            "/api/families/{family_id}/plan",
            "/api/disasters/{disaster_id}/updates",
            "/api/families/{family_id}/reports",
            "/api/disasters/{disaster_id}/reports",
        } <= paths.keys()


def test_errors_share_contract_shape(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "errors.sqlite3"))
    with TestClient(app=app) as client:
        for response, status, code in (
            (client.get("/api/missing"), 404, "not_found"),
            (client.get("/api/families/missing"), 401, "unauthorized"),
            (client.get("/api/shelters"), 400, "invalid_request"),
            (client.post("/api/families", json={}), 401, "unauthorized"),
        ):
            assert response.status_code == status
            assert set(response.json()) == {"error"}
            assert response.json()["error"]["code"] == code
            assert isinstance(response.json()["error"]["message"], str)

        def unavailable():
            raise RuntimeError("private database detail")

        monkeypatch.setattr("haven.app.connect", unavailable)
        response = client.get("/health")
        assert response.status_code == 500
        assert response.json() == {
            "error": {"code": "server_error", "message": "Internal server error."}
        }


def test_openapi_documents_types_security_and_polling(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "contract.sqlite3"))
    with TestClient(app=app) as client:
        schema = client.get("/schema/openapi.json").json()
    paths = schema["paths"]
    assert schema["components"]["securitySchemes"]["BearerAuth"]["scheme"] == "bearer"
    assert not paths["/api/auth/login"]["post"].get("security")
    assert not paths["/api/shelters"]["get"].get("security")
    assert paths["/api/families"]["get"]["security"] == [{"BearerAuth": []}]
    assert paths["/api/shelters"]["post"]["security"] == [{"BearerAuth": []}]
    for path, method, status, model in (
        ("/api/auth/login", "post", "200", "Session"),
        ("/api/families", "get", "200", "FamilyPage"),
        ("/api/shelters", "get", "200", "ShelterList"),
        ("/api/families/{family_id}/plan", "get", "200", "Plan"),
        ("/api/disasters/{disaster_id}/reports", "get", "200", "ReportList"),
    ):
        response = paths[path][method]["responses"][status]
        assert (
            response["content"]["application/json"]["schema"]["$ref"]
            == "#/components/schemas/" + model
        )
    poll = paths["/api/families/{family_id}/plan"]["get"]["responses"]
    assert "204" in poll and "content" not in poll["204"]
    assert (
        poll["403"]["content"]["application/json"]["schema"]["$ref"]
        == "#/components/schemas/ErrorResponse"
    )
    assert "429" in paths["/api/auth/login"]["post"]["responses"]
    assert {"version", "shelter", "capacity_reserved", "alerts"} <= set(
        schema["components"]["schemas"]["Plan"]["required"]
    )
    assert "PlanAlert" in schema["components"]["schemas"]


def test_health_does_not_create_missing_database_and_reports_uninitialized(tmp_path, monkeypatch):
    missing = tmp_path / "missing.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(missing))
    with pytest.raises(HTTPException) as excinfo:
        asyncio.run(health.fn())
    assert excinfo.value.status_code == 503
    assert not missing.exists()

    empty = tmp_path / "empty.sqlite3"
    empty.write_bytes(b"")
    monkeypatch.setenv("DATABASE_PATH", str(empty))
    with pytest.raises(HTTPException) as excinfo:
        asyncio.run(health.fn())
    assert excinfo.value.status_code == 503
    assert empty.stat().st_size == 0

    uninitialized = tmp_path / "uninitialized.sqlite3"
    with sqlite3.connect(uninitialized) as connection:
        connection.execute("CREATE TABLE marker (id INTEGER)")
    monkeypatch.setenv("DATABASE_PATH", str(uninitialized))
    with pytest.raises(HTTPException) as excinfo:
        asyncio.run(health.fn())
    assert excinfo.value.status_code == 503


def test_unhandled_errors_are_logged(tmp_path, monkeypatch, caplog):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "errors.sqlite3"))
    with TestClient(app=app) as client:

        def unavailable():
            raise RuntimeError("private database detail")

        monkeypatch.setattr("haven.app.connect", unavailable)
        with caplog.at_level(logging.ERROR, logger="haven.app"):
            response = client.get("/health")
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "server_error"
    assert "private database detail" in caplog.text


def test_authenticated_responses_are_not_cacheable(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "cache.sqlite3"))
    with TestClient(app=app) as client:
        register = client.post(
            "/api/auth/register",
            json={"email": "cache@example.com", "password": "correct-password"},
        )
        assert register.status_code == 201
        login = client.post(
            "/api/auth/login",
            json={"email": "cache@example.com", "password": "correct-password"},
        )
        assert login.status_code == 200
        assert login.headers.get("cache-control") == "no-store"
        token = login.json()["access_token"]
        me = client.get("/api/me", headers={"Authorization": f"Bearer {token}"})
        assert me.status_code == 200
        assert me.headers.get("cache-control") == "no-store"


def test_cors_origins_trim_whitespace_and_never_enable_credentials(monkeypatch):
    monkeypatch.setenv("CORS_ORIGINS", " https://one.example , https://two.example , ")
    assert _cors_origins() == ["https://one.example", "https://two.example"]
    monkeypatch.setenv("CORS_ORIGINS", "  ,  ")
    assert _cors_origins() == []
    monkeypatch.delenv("CORS_ORIGINS", raising=False)
    assert _cors_origins() == ["*"]
    assert app.cors_config.allow_credentials is False
