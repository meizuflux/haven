"""Isolated browser sessions for the anonymous demo (#25-#28)."""

import asyncio
import hashlib
import json
import os
import sqlite3
import subprocess
import sys
import time

import pytest
from litestar.testing import TestClient

from haven.app import app
from haven.demo_data import seed_demo_data
from haven.demo_scope import (
    DEMO_COOKIE,
    DEMO_MUTATION_HEADER,
    DEMO_RESET_PATH,
    DEMO_SESSION_PATH,
)
from haven.demo_session import (
    _INSTANCE_MARKER,
    _INSTANCE_MARKER_KIND,
    _INSTANCE_PREFIX,
    _process_start_time,
    _sessions,
    cleanup_demo_sessions,
)

DISASTER = "golden_gate_hurricane"
MUTATION = {DEMO_MUTATION_HEADER: "1"}


def seed_demo(path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(path))
    monkeypatch.delenv("DEMO_DATABASE_PATH", raising=False)
    asyncio.run(seed_demo_data())


@pytest.fixture
def demo(tmp_path, monkeypatch):
    seed = tmp_path / "demo.sqlite3"
    seed_demo(seed, monkeypatch)
    application = tmp_path / "app.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(application))
    monkeypatch.setenv("DEMO_DATABASE_PATH", str(seed))
    monkeypatch.setenv("DEMO_SESSION_DIR", str(tmp_path / "sessions"))
    monkeypatch.delenv("DEMO_SESSION_IDLE_SECONDS", raising=False)
    monkeypatch.delenv("DEMO_SESSION_MAX", raising=False)
    return seed, application


@pytest.fixture
def client(demo):
    with TestClient(app=app) as test_client:
        yield test_client


def bootstrap(client, fresh=False) -> str:
    if fresh:
        client.cookies.clear()
    response = client.post(DEMO_SESSION_PATH, headers=MUTATION)
    assert response.status_code == 204
    token = response.cookies.get(DEMO_COOKIE)
    assert token
    use(client, token)
    return token


def use(client, token) -> None:
    client.cookies.clear()
    client.cookies.set(DEMO_COOKIE, token)


def report(client, token, message="Need transport", request_id="request-1"):
    use(client, token)
    return client.post(
        "/api/demo/resident/families/family_0062/reports",
        headers=MUTATION,
        json={
            "type": "need_help",
            "message": message,
            "location": {"latitude": 26.31, "longitude": -81.58},
            "client_request_id": request_id,
        },
    )


def fingerprint(path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def haven_instance(root, pid, token, start):
    """Create a directory shaped like another Haven server's instance tree."""
    directory = root / f"{_INSTANCE_PREFIX}{pid}-{token}"
    directory.mkdir(mode=0o700)
    (directory / _INSTANCE_MARKER).write_text(
        json.dumps({"kind": _INSTANCE_MARKER_KIND, "pid": pid, "start": start}),
        encoding="utf-8",
    )
    snapshot = directory / "session-0123456789abcdef"
    snapshot.mkdir(mode=0o700)
    copy = snapshot / "session.sqlite3"
    copy.write_bytes(b"snapshot")
    return copy


@pytest.fixture
def live_process():
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        deadline = time.monotonic() + 5
        while _process_start_time(child.pid) is None and time.monotonic() < deadline:
            time.sleep(0.01)
        yield child.pid
    finally:
        child.terminate()
        child.wait(timeout=10)


def test_session_bootstrap_resume_and_reset(client, demo):
    seed, _ = demo
    before = fingerprint(seed)
    assert client.get("/api/demo/operator/disasters").status_code == 401
    assert client.post(DEMO_SESSION_PATH).status_code == 403
    assert (
        client.post(
            DEMO_SESSION_PATH,
            headers={**MUTATION, "Origin": "https://evil.example"},
        ).status_code
        == 403
    )

    first = client.post(
        DEMO_SESSION_PATH,
        headers={**MUTATION, "Origin": "http://testserver.local"},
    )
    assert first.status_code == 204
    assert first.content == b""
    cookie = first.headers["set-cookie"].lower()
    assert "httponly" in cookie
    assert "samesite=lax" in cookie
    assert "path=/" in cookie
    assert "max-age=" in cookie
    token = first.cookies.get(DEMO_COOKIE)
    use(client, token)

    # A development proxy may rewrite Host; the browser's first-party classification still wins.
    proxied = client.post(
        DEMO_SESSION_PATH,
        headers={
            **MUTATION,
            "Origin": "http://localhost:5173",
            "Sec-Fetch-Site": "same-origin",
        },
    )
    assert proxied.status_code == 204
    assert (
        client.post(
            DEMO_SESSION_PATH,
            headers={**MUTATION, "Sec-Fetch-Site": "cross-site"},
        ).status_code
        == 403
    )

    assert client.get("/api/demo/operator/disasters").status_code == 200
    resumed = client.post(DEMO_SESSION_PATH, headers=MUTATION)
    assert resumed.status_code == 204
    assert resumed.cookies.get(DEMO_COOKIE) == token

    created = report(client, token)
    assert created.status_code == 201
    assert client.get(
        "/api/demo/resident/families/family_0062/reports",
        headers={DEMO_MUTATION_HEADER: "1"},
    ).json()["reports"]

    assert client.post(DEMO_RESET_PATH).status_code == 403
    reset = client.post(DEMO_RESET_PATH, headers=MUTATION)
    assert reset.status_code == 204
    assert reset.cookies.get(DEMO_COOKIE) == token
    use(client, token)
    assert client.get("/api/demo/resident/families/family_0062/reports").json()["reports"] == []
    assert fingerprint(seed) == before
    assert client.get("/api/demo/operator/disasters").status_code == 200


def test_visitors_are_isolated_and_the_seed_never_changes(client, demo):
    seed, _ = demo
    before = fingerprint(seed)
    visitor_a = bootstrap(client)
    visitor_b = bootstrap(client, fresh=True)
    assert visitor_a != visitor_b

    assert report(client, visitor_a, "Only A", "a-1").status_code == 201
    use(client, visitor_b)
    assert client.get("/api/demo/resident/families/family_0062/reports").json()["reports"] == []

    use(client, visitor_a)
    assert len(client.get("/api/demo/resident/families/family_0062/reports").json()["reports"]) == 1
    use(client, visitor_b)
    assert client.post(DEMO_RESET_PATH, headers=MUTATION).status_code == 204
    use(client, visitor_a)
    assert len(client.get("/api/demo/resident/families/family_0062/reports").json()["reports"]) == 1
    assert fingerprint(seed) == before


def test_two_visitors_can_write_concurrently(client):
    from concurrent.futures import ThreadPoolExecutor

    visitor_a = bootstrap(client)
    visitor_b = bootstrap(client, fresh=True)
    client.cookies.clear()

    def write(token, request_id):
        response = client.post(
            "/api/demo/resident/families/family_0062/reports",
            headers={**MUTATION, "Cookie": f"{DEMO_COOKIE}={token}"},
            json={
                "type": "need_help",
                "message": request_id,
                "location": {"latitude": 26.31, "longitude": -81.58},
                "client_request_id": request_id,
            },
        )
        return response.status_code, response.json()

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda args: write(*args), [(visitor_a, "a"), (visitor_b, "b")]))
    assert [status for status, _ in results] == [201, 201]
    assert results[0][1]["id"] != results[1][1]["id"]

    for token, request_id in ((visitor_a, "a"), (visitor_b, "b")):
        listed = client.get(
            "/api/demo/resident/families/family_0062/reports",
            headers={"Cookie": f"{DEMO_COOKIE}={token}"},
        )
        assert [entry["message"] for entry in listed.json()["reports"]] == [request_id]


def test_resident_ownership_and_report_round_trip(client):
    resident = bootstrap(client)
    operator = resident

    use(client, resident)
    assert client.get("/api/demo/resident/families/family_0062").status_code == 200
    assert client.get("/api/demo/resident/families/family_0061").status_code == 403
    assert client.get(f"/api/demo/resident/disasters/{DISASTER}/reports").status_code == 403
    created = report(client, resident, "Wheelchair transport", "resident-1")
    assert created.status_code == 201
    report_id = created.json()["id"]
    assert (
        client.patch(
            f"/api/demo/resident/reports/{report_id}",
            headers=MUTATION,
            json={"status": "acknowledged"},
        ).status_code
        == 403
    )

    use(client, operator)
    listed = client.get(f"/api/demo/operator/disasters/{DISASTER}/reports")
    assert listed.status_code == 200
    assert [entry["id"] for entry in listed.json()["reports"]] == [report_id]
    acknowledged = client.patch(
        f"/api/demo/operator/reports/{report_id}",
        headers=MUTATION,
        json={"status": "acknowledged"},
    )
    assert acknowledged.status_code == 200
    assert acknowledged.json()["status"] == "acknowledged"

    use(client, resident)
    assert (
        client.get("/api/demo/resident/families/family_0062/reports").json()["reports"][0]["status"]
        == "acknowledged"
    )


def test_order_and_resident_view_share_the_session(client):
    token = bootstrap(client)
    use(client, token)
    initiated = client.post(
        f"/api/demo/operator/disasters/{DISASTER}/hurricane/initiate",
        headers=MUTATION,
        json={},
    )
    assert initiated.status_code == 200
    assert initiated.json()["phase"] == "active"

    use(client, token)
    assert (
        client.get(f"/api/demo/resident/disasters/{DISASTER}/hurricane").json()["phase"] == "active"
    )
    updates = client.get(f"/api/demo/resident/disasters/{DISASTER}/updates").json()["updates"]
    assert any(update["severity"] == "critical" for update in updates)
    assert (
        client.post(
            f"/api/demo/resident/disasters/{DISASTER}/hurricane/initiate",
            headers=MUTATION,
            json={},
        ).status_code
        == 403
    )

    assert client.post(DEMO_RESET_PATH, headers=MUTATION).status_code == 204
    use(client, token)
    assert (
        client.get(f"/api/demo/resident/disasters/{DISASTER}/hurricane").json()["phase"] == "peace"
    )


def test_resident_sees_updates_targeted_to_its_session_assignment(client):
    token = bootstrap(client)
    use(client, token)
    plan = client.get("/api/demo/resident/families/family_0062/plan").json()
    assigned = plan["shelter"]["id"]
    shelters = client.get(f"/api/demo/operator/shelters?disaster_id={DISASTER}").json()["shelters"]
    other = next(shelter["id"] for shelter in shelters if shelter["id"] != assigned)

    for title, shelter_id in (("For this household", assigned), ("For another", other)):
        published = client.post(
            f"/api/demo/operator/disasters/{DISASTER}/updates",
            headers=MUTATION,
            json={
                "title": title,
                "message": "Session-scoped update",
                "severity": "info",
                "target": {"type": "shelter", "shelter_id": shelter_id},
            },
        )
        assert published.status_code == 201

    use(client, token)
    titles = [
        update["title"]
        for update in client.get(f"/api/demo/resident/disasters/{DISASTER}/updates").json()[
            "updates"
        ]
    ]
    assert "For this household" in titles
    assert "For another" not in titles


def test_failed_writes_roll_back_without_touching_other_visitors(client):
    visitor_a = bootstrap(client)
    visitor_b = bootstrap(client, fresh=True)
    use(client, visitor_a)
    before = client.get("/api/demo/resident/families/family_0062").json()
    invalid = client.patch(
        "/api/demo/operator/families/family_0062",
        headers=MUTATION,
        json={"adults": 0, "children": 0},
    )
    assert invalid.status_code == 400
    use(client, visitor_a)
    assert client.get("/api/demo/resident/families/family_0062").json() == before
    assert client.get("/api/demo/resident/families/family_0062/reports").json()["reports"] == []
    use(client, visitor_b)
    assert client.get("/api/demo/resident/families/family_0062").json() == before


def test_expiry_and_capacity_are_bounded(client, monkeypatch):
    monkeypatch.setenv("DEMO_SESSION_MAX", "1")
    first = bootstrap(client)
    client.cookies.clear()
    assert client.post(DEMO_SESSION_PATH, headers=MUTATION).status_code == 503

    # A reset reuses the visitor's own capacity slot instead of failing at the limit.
    use(client, first)
    assert client.post(DEMO_RESET_PATH, headers=MUTATION).status_code == 204

    monkeypatch.setenv("DEMO_SESSION_IDLE_SECONDS", "1")
    session = _sessions[first]
    session.touched = time.monotonic() - 60
    use(client, first)
    assert client.get("/api/demo/operator/disasters").status_code == 401
    assert client.post(DEMO_RESET_PATH, headers=MUTATION).status_code == 401

    # The expired copy released its slot, so a new profile can start.
    assert client.post(DEMO_SESSION_PATH, headers=MUTATION).status_code == 204


def test_startup_cleanup_never_removes_another_live_servers_sessions(demo, live_process):
    seed, _ = demo
    root = seed.parent / "sessions"
    root.mkdir(parents=True, exist_ok=True)
    live_copy = haven_instance(root, live_process, "live", _process_start_time(live_process))
    unrelated = root / "session-unrelated"
    unrelated.mkdir()
    unrelated_copy = unrelated / "session.sqlite3"
    unrelated_copy.write_bytes(b"not ours")
    markerless = root / f"{_INSTANCE_PREFIX}{live_process}-nomarker"
    markerless.mkdir()
    markerless_copy = markerless / "session.sqlite3"
    markerless_copy.write_bytes(b"also not ours")
    outside = seed.parent / "outside"
    outside.mkdir()
    outside_copy = outside / "keep.txt"
    outside_copy.write_text("keep", encoding="utf-8")
    link = root / "session-symlink"
    link.symlink_to(outside, target_is_directory=True)

    # A real test/app startup runs the cleanup hook; it must leave live and unrelated trees alone.
    with TestClient(app=app):
        pass

    assert live_copy.read_bytes() == b"snapshot"
    assert unrelated_copy.read_bytes() == b"not ours"
    assert markerless_copy.read_bytes() == b"also not ours"
    assert outside_copy.read_text(encoding="utf-8") == "keep"
    assert link.is_symlink()
    assert live_copy.parent.parent.is_dir()


def test_startup_cleanup_removes_only_proven_stale_haven_instances(demo):
    seed, _ = demo
    root = seed.parent / "sessions"
    root.mkdir(parents=True, exist_ok=True)
    keep = root / "keep.txt"
    keep.write_text("not ours", encoding="utf-8")
    unrelated = root / "session-stale"
    unrelated.mkdir()
    unrelated_copy = unrelated / "session.sqlite3"
    unrelated_copy.write_bytes(b"not ours either")
    markerless = root / f"{_INSTANCE_PREFIX}123-nomarker"
    markerless.mkdir()
    markerless_copy = markerless / "session.sqlite3"
    markerless_copy.write_bytes(b"no marker")
    missing = root / f"{_INSTANCE_PREFIX}456-invalid"
    missing.mkdir()
    (missing / _INSTANCE_MARKER).write_text("not json", encoding="utf-8")

    child = subprocess.Popen([sys.executable, "-c", "pass"])
    dead_pid = child.pid
    dead_start = _process_start_time(dead_pid)
    child.wait(timeout=10)
    stale_copy = haven_instance(root, dead_pid, "dead", dead_start if dead_start is not None else 0)

    asyncio.run(cleanup_demo_sessions())

    assert keep.read_text(encoding="utf-8") == "not ours"
    assert unrelated_copy.read_bytes() == b"not ours either"
    assert markerless_copy.read_bytes() == b"no marker"
    assert missing.exists()
    assert not stale_copy.exists()
    assert not stale_copy.parent.parent.exists()


def test_sessions_live_in_a_private_per_process_directory(client, demo):
    seed, _ = demo
    root = seed.parent / "sessions"
    token = bootstrap(client)
    session = _sessions[token]
    instance = session.path.parent.parent
    assert instance.parent == root
    assert instance.name.startswith(f"{_INSTANCE_PREFIX}{os.getpid()}-")
    assert instance.stat().st_mode & 0o777 == 0o700
    assert session.path.stat().st_mode & 0o777 == 0o600
    assert (instance / _INSTANCE_MARKER).is_file()
    assert list(root.glob("session-*")) == []


def test_session_storage_cannot_replace_the_seed(client, demo, monkeypatch):
    seed, _ = demo
    before = fingerprint(seed)
    monkeypatch.setenv("DEMO_SESSION_DIR", str(seed.parent))
    client.cookies.clear()
    assert client.post(DEMO_SESSION_PATH, headers=MUTATION).status_code == 503
    assert seed.is_file()
    assert fingerprint(seed) == before


def test_demo_fails_closed_and_never_reads_application_data(client, demo, monkeypatch):
    seed, application = demo
    with sqlite3.connect(application) as connection:
        connection.execute(
            "INSERT INTO disasters (id, type, name, status, affected_area, updated_at) "
            "VALUES (?, 'hurricane', 'Application database', 'active', 'Elsewhere', 'now')",
            (DISASTER,),
        )
        connection.execute(
            "INSERT INTO users (id, email, password_hash, role, created_at) "
            "VALUES ('app_user', 'ops@example.com', '!', 'operator', 'now')"
        )
        connection.execute(
            "INSERT INTO families (id, owner_user_id, disaster_id, adults, children, latitude, "
            "longitude, needs_json, resources_json, created_at, updated_at) "
            "VALUES ('app_family', 'app_user', ?, 1, 0, 26.3, -81.6, '{}', '{}', 'now', 'now')",
            (DISASTER,),
        )
        connection.commit()

    operator = bootstrap(client)
    use(client, operator)
    families = client.get(f"/api/demo/operator/families?disaster_id={DISASTER}&limit=1000").json()
    assert families["total"] == 1001
    assert all(family["id"] != "app_family" for family in families["families"])

    # A normal bearer token cannot bootstrap or enter the demo namespace.
    login = client.post(
        "/api/auth/register",
        json={"email": "new@example.com", "password": "password"},
    )
    assert login.status_code == 201
    token = client.post(
        "/api/auth/login",
        json={"email": "new@example.com", "password": "password"},
    ).json()["access_token"]
    use(client, "not-a-demo-session")
    assert client.get("/api/demo/operator/disasters").status_code == 401
    client.cookies.clear()
    assert (
        client.get(
            "/api/demo/operator/disasters",
            headers={"Authorization": f"Bearer {token}"},
        ).status_code
        == 401
    )
    assert client.get("/api/me", headers={"Authorization": f"Bearer {token}"}).status_code == 200

    # Missing, outdated or aliased seeds all fail closed.
    monkeypatch.delenv("DEMO_DATABASE_PATH", raising=False)
    assert client.post(DEMO_SESSION_PATH, headers=MUTATION).status_code == 404
    monkeypatch.setenv("DEMO_DATABASE_PATH", str(seed))
    with sqlite3.connect(seed) as connection:
        connection.execute("UPDATE demo_seed SET seed_version = 999")
        connection.commit()
    assert client.post(DEMO_SESSION_PATH, headers=MUTATION).status_code == 404
    assert client.get("/api/demo/disasters").status_code == 404
    with sqlite3.connect(seed) as connection:
        connection.execute("UPDATE demo_seed SET seed_version = 1")
        connection.commit()
    monkeypatch.setenv("DEMO_DATABASE_PATH", str(application))
    assert client.post(DEMO_SESSION_PATH, headers=MUTATION).status_code == 404


def test_protected_responses_refresh_sliding_cookie(client, monkeypatch):
    monkeypatch.setenv("DEMO_SESSION_IDLE_SECONDS", "120")
    token = bootstrap(client)
    monkeypatch.setenv("DEMO_SESSION_IDLE_SECONDS", "77")
    use(client, token)
    response = client.get("/api/demo/operator/disasters")
    assert response.status_code == 200
    cookie = response.headers["set-cookie"].lower()
    assert cookie.startswith(DEMO_COOKIE.lower() + "=" + token.lower())
    assert "max-age=77" in cookie
    assert "httponly" in cookie
    assert "samesite=lax" in cookie
    assert response.headers["cache-control"] == "no-store"


def test_acquire_releases_session_lock_when_cancelled_after_lock(tmp_path, monkeypatch):
    import haven.demo_session as demo_session

    async def exercise():
        prior_sessions = dict(demo_session._sessions)
        prior_lock = demo_session._registry_lock
        demo_session._sessions.clear()
        session = demo_session.Session(
            "token",
            tmp_path / "session.sqlite3",
            time.monotonic(),
            time.monotonic(),
            asyncio.Lock(),
        )
        demo_session._sessions.clear()
        demo_session._sessions["token"] = session

        class Gate:
            def __init__(self):
                self.entries = 0
                self.blocked = asyncio.Event()

            async def __aenter__(self):
                self.entries += 1
                if self.entries == 2:
                    self.blocked.set()
                    await asyncio.sleep(3600)

            async def __aexit__(self, *args):
                return False

        gate = Gate()
        demo_session._registry_lock = gate
        try:
            task = asyncio.create_task(demo_session._acquire("token"))
            await asyncio.wait_for(gate.blocked.wait(), timeout=1)
            assert session.lock.locked()
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            assert not session.lock.locked()
        finally:
            demo_session._registry_lock = prior_lock
            demo_session._sessions.clear()
            demo_session._sessions.update(prior_sessions)

    asyncio.run(exercise())


def test_concurrent_session_creation_respects_capacity_and_snapshots_outside_lock(
    tmp_path, monkeypatch
):
    import threading

    import haven.demo_session as demo_session

    seed = tmp_path / "seed.sqlite3"
    seed.write_bytes(b"seed")
    sessions_dir = tmp_path / "sessions"
    monkeypatch.setenv("DEMO_SESSION_DIR", str(sessions_dir))
    monkeypatch.setenv("DEMO_SESSION_MAX", "1")

    async def exercise():
        from litestar.exceptions import HTTPException

        started = threading.Event()
        release = threading.Event()
        prior_sessions = dict(demo_session._sessions)
        demo_session._sessions.clear()

        async def fake_seed():
            return seed

        def slow_snapshot(source, destination):
            started.set()
            assert release.wait(5)
            destination.write_bytes(b"snapshot")

        monkeypatch.setattr(demo_session, "_verified_seed", fake_seed)
        monkeypatch.setattr(demo_session, "_snapshot_seed", slow_snapshot)
        try:
            first = asyncio.create_task(demo_session._new_session())
            deadline = time.monotonic() + 5
            while not started.is_set() and time.monotonic() < deadline:
                await asyncio.sleep(0.01)
            assert started.is_set()
            assert not demo_session._registry_lock.locked()
            with pytest.raises(HTTPException) as excinfo:
                await demo_session._new_session()
            assert excinfo.value.status_code == 503
            assert excinfo.value.extra.get("code") == "demo_busy"
            release.set()
            session = await asyncio.wait_for(first, timeout=5)
            assert session.token in demo_session._sessions
        finally:
            release.set()
            await cleanup_demo_sessions()
            demo_session._sessions.clear()
            demo_session._sessions.update(prior_sessions)

    asyncio.run(exercise())


def test_cleanup_detects_pid_reuse_with_recorded_start_time(demo, live_process):
    seed, _ = demo
    root = seed.parent / "sessions"
    root.mkdir(parents=True, exist_ok=True)
    assert _process_start_time(os.getpid()) is not None
    current_start = _process_start_time(live_process)
    assert current_start is not None
    live_copy = haven_instance(root, live_process, "live", current_start)
    reused_copy = haven_instance(root, live_process, "reused", current_start + 999)
    asyncio.run(cleanup_demo_sessions())
    assert live_copy.exists()
    assert not reused_copy.exists()


def test_cookie_secure_only_from_trusted_proxy_https_scheme(client, monkeypatch):
    monkeypatch.delenv("TRUSTED_PROXIES", raising=False)
    client.cookies.clear()
    untrusted = client.post(
        DEMO_SESSION_PATH,
        headers={**MUTATION, "X-Forwarded-Proto": "https"},
    )
    assert untrusted.status_code == 204
    assert "; secure" not in untrusted.headers["set-cookie"].lower()
    monkeypatch.setenv("TRUSTED_PROXIES", "*")
    trusted = client.post(
        DEMO_SESSION_PATH,
        headers={**MUTATION, "X-Forwarded-Proto": "https"},
    )
    assert trusted.status_code == 204
    assert "; secure" in trusted.headers["set-cookie"].lower()


def test_demo_resident_cannot_create_another_family_profile(client):
    token = bootstrap(client)
    use(client, token)
    response = client.post(
        "/api/demo/resident/families",
        headers=MUTATION,
        json={
            "disaster_id": DISASTER,
            "adults": 1,
            "children": 0,
            "location": {"latitude": 26.3, "longitude": -81.5},
            "needs": {},
            "resources": {"has_car": False},
        },
    )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "forbidden"
    families = client.get(
        f"/api/demo/operator/families?disaster_id={DISASTER}&limit=1000"
    ).json()
    assert families["total"] == 1001
