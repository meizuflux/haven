import asyncio
import os
import sqlite3
from datetime import UTC, datetime

from litestar.testing import TestClient

from haven.app import app
from haven.auth import hash_password, timestamp
from haven.db import initialize_schema
from haven.demo_data import seed_demo_data

DEMO_DISASTER = "golden_gate_hurricane"


def seed_demo(path, monkeypatch):
    """Create a disposable demo database with the normal demo-data seeding path."""
    monkeypatch.setenv("DATABASE_PATH", str(path))
    monkeypatch.delenv("DEMO_DATABASE_PATH", raising=False)
    asyncio.run(seed_demo_data())


def add_introduced_records(path):
    """Add a same-disaster household and operator to the application database."""
    stamp = timestamp(datetime.now(UTC))
    with sqlite3.connect(path) as connection:
        connection.execute(
            "INSERT INTO disasters (id, type, name, status, affected_area, updated_at) "
            "VALUES (?, 'hurricane', 'Application database', 'active', 'Elsewhere', ?)",
            (DEMO_DISASTER, stamp),
        )
        connection.execute(
            "INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
            ("app_operator", "ops@example.com", hash_password("ops-password"), "operator", stamp),
        )
        connection.execute(
            "INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
            ("app_family_user", "introduced@example.com", "!", "family", stamp),
        )
        connection.execute(
            "INSERT INTO families (id, owner_user_id, disaster_id, adults, children, latitude, "
            "longitude, needs_json, resources_json, created_at, updated_at) "
            "VALUES (?, ?, ?, 1, 0, 26.3, -81.6, '{}', '{}', ?, ?)",
            ("introduced_family", "app_family_user", DEMO_DISASTER, stamp, stamp),
        )
        connection.commit()


def test_public_demo_reads_are_scoped_and_anonymous(tmp_path, monkeypatch):
    demo = tmp_path / "demo.sqlite3"
    seed_demo(demo, monkeypatch)
    monkeypatch.setenv("DEMO_DATABASE_PATH", str(demo))
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "app.sqlite3"))

    with TestClient(app=app) as client:
        families = client.get(f"/api/demo/disasters/{DEMO_DISASTER}/families?limit=1")
        assert families.status_code == 200
        assert families.json()["total"] == 1001

        family = client.get("/api/demo/families/family_0062")
        assert family.status_code == 200
        assert family.json()["id"] == "family_0062"

        plan = client.get("/api/demo/families/family_0062/plan")
        assert plan.status_code == 200
        assert plan.json()["shelter"] is not None

        plans = client.get(f"/api/demo/disasters/{DEMO_DISASTER}/plans?limit=1")
        assert plans.status_code == 200
        assert plans.json()["total"] == 1001

        for path in (
            "/api/demo/disasters",
            f"/api/demo/disasters/{DEMO_DISASTER}/shelters",
            f"/api/demo/disasters/{DEMO_DISASTER}/updates",
            f"/api/demo/disasters/{DEMO_DISASTER}/hurricane",
            f"/api/demo/disasters/{DEMO_DISASTER}/alerts?limit=1",
            f"/api/demo/disasters/{DEMO_DISASTER}/reports",
            f"/api/demo/disasters/{DEMO_DISASTER}/activity?limit=1",
            f"/api/demo/disasters/{DEMO_DISASTER}/evacuation/preview",
        ):
            response = client.get(path)
            assert response.status_code == 200, path

        assert client.get("/api/demo/disasters/another-disaster/families").status_code == 404
        assert client.get("/api/families/family_0062").status_code == 401


def test_demo_reads_fail_closed_without_demo_configuration(tmp_path, monkeypatch):
    application = tmp_path / "app.sqlite3"
    seed_demo(application, monkeypatch)
    monkeypatch.setenv("DATABASE_PATH", str(application))
    monkeypatch.delenv("DEMO_DATABASE_PATH", raising=False)

    with TestClient(app=app) as client:
        for path in (
            "/api/demo/disasters",
            f"/api/demo/disasters/{DEMO_DISASTER}/families",
            "/api/demo/families/family_0062",
            f"/api/demo/disasters/{DEMO_DISASTER}/evacuation/preview",
        ):
            response = client.get(path)
            assert response.status_code == 404, path
            assert response.json()["error"]["code"] == "demo_not_configured"
        # The normal application surface still reads the configured database.
        assert client.get("/api/disasters").status_code == 200

    monkeypatch.setenv("DEMO_DATABASE_PATH", str(tmp_path / "missing.sqlite3"))
    with TestClient(app=app) as client:
        response = client.get("/api/demo/disasters")
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "demo_not_configured"

    # A normal application database is not a demo source even if it has the schema and disaster.
    unmarked = tmp_path / "unmarked.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(unmarked))
    asyncio.run(initialize_schema())
    monkeypatch.setenv("DEMO_DATABASE_PATH", str(unmarked))
    with TestClient(app=app) as client:
        response = client.get("/api/demo/disasters")
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "demo_not_configured"

    # Whitespace, directory paths, and non-SQLite files also fail closed with 404.
    invalid_dir = tmp_path / "dir_not_db"
    invalid_dir.mkdir()
    not_sqlite = tmp_path / "not_sqlite.sqlite3"
    not_sqlite.write_text("not a sqlite database", encoding="utf-8")
    for bad_value in ("   ", str(invalid_dir), str(not_sqlite)):
        monkeypatch.setenv("DEMO_DATABASE_PATH", bad_value)
        with TestClient(app=app) as client:
            response = client.get("/api/demo/disasters")
            assert response.status_code == 404
            assert response.json()["error"]["code"] == "demo_not_configured"


def test_demo_reads_succeed_on_readonly_demo_database_and_directory(tmp_path, monkeypatch):
    readonly_dir = tmp_path / "ro_demo"
    readonly_dir.mkdir()
    demo = readonly_dir / "demo.sqlite3"
    seed_demo(demo, monkeypatch)
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "app.sqlite3"))
    monkeypatch.setenv("DEMO_DATABASE_PATH", str(demo))

    demo.chmod(0o444)
    readonly_dir.chmod(0o555)
    try:
        with TestClient(app=app) as client:
            for path in (
                "/api/demo/disasters",
                f"/api/demo/disasters/{DEMO_DISASTER}/alerts?limit=10",
                f"/api/demo/disasters/{DEMO_DISASTER}/evacuation/preview",
                "/api/demo/families/family_0062/plan",
            ):
                response = client.get(path)
                assert response.status_code == 200, path
    finally:
        readonly_dir.chmod(0o755)
        demo.chmod(0o644)


def test_demo_reads_exclude_same_disaster_records_from_the_application_database(
    tmp_path, monkeypatch
):
    demo = tmp_path / "demo.sqlite3"
    application = tmp_path / "app.sqlite3"
    seed_demo(demo, monkeypatch)
    monkeypatch.setenv("DEMO_DATABASE_PATH", str(demo))
    monkeypatch.setenv("DATABASE_PATH", str(application))
    asyncio.run(initialize_schema())

    with TestClient(app=app) as client:
        baseline = {
            "families": client.get(
                f"/api/demo/disasters/{DEMO_DISASTER}/families?limit=1000"
            ).json(),
            "plans": client.get(f"/api/demo/disasters/{DEMO_DISASTER}/plans?limit=1000").json(),
            "preview": client.get(f"/api/demo/disasters/{DEMO_DISASTER}/evacuation/preview").json(),
            "alerts": client.get(f"/api/demo/disasters/{DEMO_DISASTER}/alerts?limit=1000").json(),
            "reports": client.get(f"/api/demo/disasters/{DEMO_DISASTER}/reports").json(),
            "activity": client.get(
                f"/api/demo/disasters/{DEMO_DISASTER}/activity?limit=1000"
            ).json(),
            "updates": client.get(f"/api/demo/disasters/{DEMO_DISASTER}/updates").json(),
        }
        assert baseline["families"]["total"] == 1001

        add_introduced_records(application)

        after = {
            "families": client.get(
                f"/api/demo/disasters/{DEMO_DISASTER}/families?limit=1000"
            ).json(),
            "plans": client.get(f"/api/demo/disasters/{DEMO_DISASTER}/plans?limit=1000").json(),
            "preview": client.get(f"/api/demo/disasters/{DEMO_DISASTER}/evacuation/preview").json(),
            "alerts": client.get(f"/api/demo/disasters/{DEMO_DISASTER}/alerts?limit=1000").json(),
            "reports": client.get(f"/api/demo/disasters/{DEMO_DISASTER}/reports").json(),
            "activity": client.get(
                f"/api/demo/disasters/{DEMO_DISASTER}/activity?limit=1000"
            ).json(),
            "updates": client.get(f"/api/demo/disasters/{DEMO_DISASTER}/updates").json(),
        }
        for key in baseline:
            if key == "preview":
                assert {k: v for k, v in after[key].items() if k != "generated_at"} == {
                    k: v for k, v in baseline[key].items() if k != "generated_at"
                }
            else:
                assert after[key] == baseline[key]
        assert client.get("/api/demo/families/introduced_family").status_code == 404
        assert after["preview"]["personalized"]["households"] == 1001
        assert after["preview"]["naive"]["households"] == 1001
        # Structured needs add capability mismatches to the nearest-shelter
        # baseline, while the personalized plan still reports the real pet
        # shortage instead of hiding it behind a lower inventory.
        assert after["preview"]["naive"]["unmet_households"] == 536
        personalized = after["preview"]["personalized"]
        assert personalized["resource_deficits"]["pet_spaces"] == 155
        assert personalized["placement_outcomes"] == {
            "confirmed": 534,
            "provisional": 241,
            "requires_intervention": 226,
        }
        assert personalized["placement_reasons"]["pet_spaces_shortage"] == 226
        assert personalized["placement_reasons"]["pickup_pending"] == 304
        assert all(
            entry.get("family_id") != "introduced_family" for entry in after["alerts"]["alerts"]
        )

        # Normal authenticated flows still use the application database and see its records.
        login = client.post(
            "/api/auth/login",
            json={"email": "ops@example.com", "password": "ops-password"},
        )
        assert login.status_code == 200
        token = login.json()["access_token"]
        response = client.get(
            f"/api/families?disaster_id={DEMO_DISASTER}",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert response.status_code == 200
        assert [family["id"] for family in response.json()["families"]] == ["introduced_family"]


def test_public_demo_reads_fail_closed_when_seed_aliases_application_database(tmp_path, monkeypatch):
    from haven.db import demo_database_path

    demo = tmp_path / "demo.sqlite3"
    seed_demo(demo, monkeypatch)
    application = tmp_path / "app.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(application))

    symlink = tmp_path / "aliased-demo.sqlite3"
    symlink.symlink_to(demo)
    hardlink = tmp_path / "hardlinked-demo.sqlite3"
    os.link(demo, hardlink)
    resolved_alias = str(tmp_path / "nested" / ".." / demo.name)
    for candidate in (str(demo), str(symlink), str(hardlink), resolved_alias):
        monkeypatch.setenv("DATABASE_PATH", str(demo))
        monkeypatch.setenv("DEMO_DATABASE_PATH", candidate)
        assert demo_database_path() is None
        with TestClient(app=app) as client:
            response = client.get("/api/demo/disasters")
            assert response.status_code == 404
            assert response.json()["error"]["code"] == "demo_not_configured"
            assert client.post(
                "/api/demo/session",
                headers={"X-Haven-Demo": "1"},
            ).status_code == 404

    monkeypatch.setenv("DATABASE_PATH", str(application))
    monkeypatch.setenv("DEMO_DATABASE_PATH", str(symlink))
    assert demo_database_path() is not None
    with TestClient(app=app) as client:
        assert client.get("/api/demo/disasters").status_code == 200


def test_public_demo_disasters_only_lists_golden_gate_hurricane(tmp_path, monkeypatch):
    demo = tmp_path / "demo.sqlite3"
    seed_demo(demo, monkeypatch)
    with sqlite3.connect(demo) as connection:
        connection.execute(
            "INSERT INTO disasters (id, type, name, status, affected_area, updated_at) "
            "VALUES ('another_disaster', 'flood', 'Other', 'active', 'Elsewhere', ?)",
            (timestamp(datetime.now(UTC)),),
        )
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "app.sqlite3"))
    monkeypatch.setenv("DEMO_DATABASE_PATH", str(demo))
    with TestClient(app=app) as client:
        response = client.get("/api/demo/disasters")
        assert response.status_code == 200
        assert [disaster["id"] for disaster in response.json()["disasters"]] == [DEMO_DISASTER]
