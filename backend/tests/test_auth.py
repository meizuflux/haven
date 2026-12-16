import asyncio
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta

import pytest
from litestar.testing import TestClient

from haven.app import app
from haven.db import database_path


def connect():
    connection = sqlite3.connect(database_path())
    connection.row_factory = sqlite3.Row
    return connection


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "auth.sqlite3"))
    with TestClient(app=app) as client:
        yield client


def register(client, **overrides):
    data = {"email": "Family@Example.com", "password": "correct-password"} | overrides
    return client.post("/api/auth/register", json=data)


def login(client, **overrides):
    data = {"email": "family@example.com", "password": "correct-password"} | overrides
    return client.post("/api/auth/login", json=data)


def test_registration_login_and_logout(client):
    response = register(client)
    assert response.status_code == 201
    assert response.json()["role"] == "family"
    user_id = response.json()["user_id"]
    assert register(client).status_code == 409
    result = login(client)
    assert result.status_code == 200
    body = result.json()
    assert body["user"] == {"id": user_id, "role": "family", "family_id": None}
    headers = {"Authorization": f"Bearer {body['access_token']}"}
    assert client.get("/api/me", headers=headers).json() == body["user"]
    with closing(connect()) as connection:
        user = connection.execute("SELECT * FROM users").fetchone()
        session = connection.execute("SELECT * FROM sessions").fetchone()
        assert user["password_hash"].startswith("$argon2id$")
        assert user["password_hash"] != "correct-password"
        assert session["token_hash"] != body["access_token"]
    assert client.post("/api/auth/logout", headers=headers).status_code == 204
    assert client.get("/api/me", headers=headers).status_code == 401
    assert client.post("/api/auth/logout", headers=headers).status_code == 401


def test_invalid_and_expired_credentials(client):
    assert register(client, role="operator").status_code == 400
    assert register(client, password="short").status_code == 400
    assert register(client).status_code == 201
    assert login(client, password="wrong-password").status_code == 401
    assert login(client, email="missing@example.com").status_code == 401
    assert client.get("/api/me").status_code == 401
    token = login(client).json()["access_token"]
    with closing(connect()) as connection, connection:
        connection.execute(
            "UPDATE sessions SET expires_at = ?",
            ((datetime.now(UTC) - timedelta(seconds=1)).isoformat(),),
        )
    assert client.get("/api/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_rate_limit_persists_in_database(client):
    assert register(client).status_code == 201
    for _ in range(5):
        assert login(client, password="wrong-password").status_code == 401
    response = login(client)
    assert response.status_code == 429
    assert response.json()["error"]["code"] == "rate_limited"


def test_operator_is_created_only_from_local_command(client, monkeypatch):
    from haven import create_operator

    monkeypatch.setattr("builtins.input", lambda _: "operator@example.com")
    monkeypatch.setattr(create_operator, "getpass", lambda _: "operator-password")
    asyncio.run(create_operator.main())
    response = login(client, email="operator@example.com", password="operator-password")
    assert response.status_code == 200
    assert response.json()["user"]["role"] == "operator"


def test_only_current_session_is_revoked(client):
    register(client)
    first = login(client).json()["access_token"]
    second = login(client).json()["access_token"]
    assert (
        client.post("/api/auth/logout", headers={"Authorization": f"Bearer {first}"}).status_code
        == 204
    )
    assert client.get("/api/me", headers={"Authorization": f"Bearer {second}"}).status_code == 200


def test_successful_logins_do_not_count_and_clear_account_failures(client):
    assert register(client).status_code == 201
    from haven.auth import token_hash

    account_key = "email:" + token_hash("family@example.com")
    for _ in range(7):
        assert login(client).status_code == 200
    with closing(connect()) as connection:
        assert (
            connection.execute(
                "SELECT count(*) FROM login_attempts "
                "WHERE key LIKE 'email:%' OR key LIKE 'ip:%'"
            ).fetchone()[0]
            == 0
        )

    for _ in range(4):
        assert login(client, password="wrong-password").status_code == 401
    assert login(client).status_code == 200
    with closing(connect()) as connection:
        assert (
            connection.execute(
                "SELECT attempts FROM login_attempts WHERE key = ?", (account_key,)
            ).fetchone()
            is None
        )
    for _ in range(4):
        assert login(client, password="wrong-password").status_code == 401
    assert login(client).status_code == 200


def test_client_ip_only_trusts_configured_proxy_headers(client, monkeypatch):
    monkeypatch.setattr("haven.auth.LOGIN_IP_LIMIT", 5)
    monkeypatch.delenv("TRUSTED_PROXIES", raising=False)
    for index in range(5):
        response = client.post(
            "/api/auth/login",
            headers={"X-Forwarded-For": f"198.51.100.{index + 1}"},
            json={"email": f"spoof-{index}@example.com", "password": "wrong-password"},
        )
        assert response.status_code == 401
    response = client.post(
        "/api/auth/login",
        headers={"X-Forwarded-For": "198.51.100.99"},
        json={"email": "spoof-final@example.com", "password": "wrong-password"},
    )
    assert response.status_code == 429
    assert response.json()["error"]["code"] == "rate_limited"

    monkeypatch.setenv("TRUSTED_PROXIES", "*")
    response = client.post(
        "/api/auth/login",
        headers={"X-Forwarded-For": "203.0.113.10"},
        json={"email": "trusted@example.com", "password": "wrong-password"},
    )
    assert response.status_code == 401
    for _ in range(5):
        response = client.post(
            "/api/auth/login",
            headers={"X-Forwarded-For": "203.0.113.10"},
            json={"email": "another-trusted@example.com", "password": "wrong-password"},
        )
    assert response.status_code == 429


def test_registration_is_rate_limited_per_client(client, monkeypatch):
    monkeypatch.setattr("haven.auth.REGISTER_IP_LIMIT", 2)
    assert register(client, email="one@example.com").status_code == 201
    assert register(client, email="two@example.com").status_code == 201
    response = register(client, email="three@example.com")
    assert response.status_code == 429
    assert response.json()["error"]["code"] == "rate_limited"


def test_duplicate_registration_checks_email_before_hashing(client, monkeypatch):
    assert register(client).status_code == 201
    calls = []

    def fail_hash(password):
        calls.append(password)
        raise AssertionError("hashing should be skipped for an existing email")

    monkeypatch.setattr("haven.auth.hash_password", fail_hash)
    response = register(client)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "email_in_use"
    assert calls == []


def test_create_operator_reports_validation_and_duplicate_errors(client, monkeypatch):
    from haven import create_operator

    monkeypatch.setattr("builtins.input", lambda _: "not-an-email")
    monkeypatch.setattr(create_operator, "getpass", lambda _: "operator-password")
    with pytest.raises(SystemExit) as excinfo:
        asyncio.run(create_operator.main())
    assert "valid email" in str(excinfo.value).lower()

    monkeypatch.setattr("builtins.input", lambda _: "operator@example.com")
    monkeypatch.setattr(create_operator, "getpass", lambda _: "operator-password")
    asyncio.run(create_operator.main())
    with pytest.raises(SystemExit) as excinfo:
        asyncio.run(create_operator.main())
    assert "already exists" in str(excinfo.value).lower()
