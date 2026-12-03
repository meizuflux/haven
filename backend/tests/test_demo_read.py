import asyncio

from litestar.testing import TestClient

from haven.app import app
from haven.demo_data import seed_demo_data


def test_public_demo_reads_are_scoped_and_anonymous(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "demo.sqlite3"))
    asyncio.run(seed_demo_data())
    with TestClient(app=app) as client:
        families = client.get("/api/demo/disasters/golden_gate_hurricane/families?limit=1")
        assert families.status_code == 200
        assert families.json()["total"] == 1000

        family = client.get("/api/demo/families/family_0062")
        assert family.status_code == 200
        assert family.json()["id"] == "family_0062"

        plan = client.get("/api/demo/families/family_0062/plan")
        assert plan.status_code == 200
        assert plan.json()["shelter"] is not None

        plans = client.get("/api/demo/disasters/golden_gate_hurricane/plans?limit=1")
        assert plans.status_code == 200
        assert plans.json()["total"] == 1000

        for path in (
            "/api/demo/disasters/golden_gate_hurricane/alerts?limit=1",
            "/api/demo/disasters/golden_gate_hurricane/reports",
            "/api/demo/disasters/golden_gate_hurricane/activity?limit=1",
            "/api/demo/disasters/golden_gate_hurricane/evacuation/preview",
        ):
            response = client.get(path)
            assert response.status_code == 200, path

        assert client.get("/api/demo/disasters/another-disaster/families").status_code == 404
        assert client.get("/api/families/family_0062").status_code == 401
