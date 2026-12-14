"""Family CRUD contract, validation, and account isolation."""

import json
import sqlite3

import pytest
from litestar.testing import TestClient

from haven.app import app
from haven.auth import token_hash
from haven.db import database_path


@pytest.fixture
def family_client(tmp_path, monkeypatch):
    path = tmp_path / "families.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(path))
    with TestClient(app=app) as client:
        with sqlite3.connect(path) as connection:
            for name, role in [
                ("owner", "family"),
                ("stranger", "family"),
                ("operator", "operator"),
            ]:
                connection.execute(
                    "INSERT INTO users VALUES (?, ?, 'unused', ?, '2026-01-01T00:00:00Z')",
                    (name, name + "@example.com", role),
                )
                connection.execute(
                    "INSERT INTO sessions VALUES (?, ?, ?, '2099-01-01T00:00:00Z', NULL)",
                    (name, name, token_hash(name)),
                )
            connection.execute(
                "INSERT INTO disasters VALUES ('disaster', 'flood', 'Flood', 'active', 'County', '2026-01-01T00:00:00Z')"
            )
        yield client


def headers(name="owner"):
    return {"Authorization": "Bearer " + name}


def profile(**overrides):
    return {
        "disaster_id": "disaster",
        "adults": 2,
        "children": 1,
        "location": {"latitude": 27.95, "longitude": -82.45},
        "needs": {"pets": True, "medical_notes": "Insulin", "accessibility_notes": "Wheelchair"},
        "resources": {"has_car": True},
    } | overrides


def test_family_create_retrieve_and_nested_merge(family_client):
    client = family_client
    response = client.post("/api/families", headers=headers(), json=profile())
    assert response.status_code == 201, response.text
    family = response.json()
    assert "owner_user_id" not in family
    assert family["needs"]["immediate_medication"] is False
    assert family["needs"]["pet_count"] is None
    assert family["needs"]["mobility"] is None
    assert family["created_at"].endswith("Z")
    url = "/api/families/" + family["id"]
    assert client.get(url, headers=headers()).json() == family
    assert client.get("/api/me", headers=headers()).json()["family_id"] == family["id"]
    response = client.patch(
        url,
        headers=headers(),
        json={
            "location": {"latitude": 28},
            "needs": {"medical_notes": None},
            "resources": {"has_car": False},
        },
    )
    assert response.status_code == 200, response.text
    updated = response.json()
    assert updated["location"] == {"latitude": 28, "longitude": -82.45}
    assert updated["needs"]["pets"] is True
    assert updated["needs"]["medical_notes"] is None
    assert updated["needs"]["accessibility_notes"] == "Wheelchair"
    assert updated["needs"]["mobility"] is None
    assert updated["resources"]["has_car"] is False
    assert updated["created_at"] == family["created_at"]
    assert client.get(url, headers=headers()).json() == updated
    assert client.post("/api/families", headers=headers(), json=profile()).status_code == 409


def test_structured_needs_strict_validation_and_round_trip(family_client):
    client = family_client
    needs = {
        "mobility": "wheelchair",
        "step_free_access": True,
        "equipment_power": True,
        "refrigeration": None,
        "pickup_required": True,
        "pet_count": 2,
    }
    family = client.post("/api/families", headers=headers(), json=profile(needs=needs)).json()
    assert {key: family["needs"][key] for key in needs} == needs
    assert family["needs"]["pets"] is False
    url = "/api/families/" + family["id"]
    patched = client.patch(
        url,
        headers=headers(),
        json={"needs": {"pet_count": 3, "refrigeration": True, "pickup_required": False}},
    )
    assert patched.status_code == 200
    assert patched.json()["needs"]["mobility"] == "wheelchair"
    assert patched.json()["needs"]["pet_count"] == 3
    assert patched.json()["needs"]["refrigeration"] is True
    assert patched.json()["needs"]["pickup_required"] is False
    for invalid in (
        {"mobility": "walker"},
        {"step_free_access": "yes"},
        {"step_free_access": 1},
        {"equipment_power": "true"},
        {"equipment_power": 1},
        {"pickup_required": 0},
        {"pet_count": -1},
        {"pet_count": True},
        {"pet_count": 1.5},
    ):
        response = client.patch(url, headers=headers(), json={"needs": invalid})
        assert response.status_code == 400, (invalid, response.text)
    stored = client.get(url, headers=headers()).json()["needs"]
    assert stored["pet_count"] == 3
    assert stored["pickup_required"] is False
    assert stored["refrigeration"] is True


def test_legacy_needs_preserve_omitted_fields(family_client):
    client = family_client
    legacy_needs = {
        "pets": True,
        "immediate_medication": False,
        "medical_notes": "Recorded before structured requirements existed.",
        "accessibility_notes": None,
        "other_special_care": None,
    }
    with sqlite3.connect(database_path()) as connection:
        connection.execute(
            "INSERT INTO families (id, owner_user_id, disaster_id, adults, children, latitude, "
            "longitude, needs_json, resources_json, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                "family_legacy",
                "stranger",
                "disaster",
                2,
                1,
                27.9,
                -82.4,
                json.dumps(legacy_needs),
                json.dumps({"has_car": True}),
                "2026-01-01T00:00:00Z",
                "2026-01-01T00:00:00Z",
            ),
        )
    url = "/api/families/family_legacy"
    assert client.get(url, headers=headers("stranger")).json()["needs"] == legacy_needs
    patched = client.patch(
        url, headers=headers("stranger"), json={"needs": {"mobility": "assisted"}}
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["needs"] == legacy_needs | {"mobility": "assisted"}
    with sqlite3.connect(database_path()) as connection:
        stored = json.loads(
            connection.execute(
                "SELECT needs_json FROM families WHERE id = 'family_legacy'"
            ).fetchone()[0]
        )
    assert stored == legacy_needs | {"mobility": "assisted"}


def test_household_reports_read_isolation_ordering_and_idempotent_retry(family_client):
    client = family_client
    one = client.post("/api/families", headers=headers(), json=profile()).json()
    two = client.post("/api/families", headers=headers("stranger"), json=profile()).json()
    payload = {
        "type": "need_help",
        "message": "Need a ride",
        "location": {"latitude": 27.95, "longitude": -82.45},
        "client_request_id": "retry-1",
    }
    path = f"/api/families/{one['id']}/reports"
    created = client.post(path, headers=headers(), json=payload)
    assert created.status_code == 201, created.text
    retried = client.post(path, headers=headers(), json=payload)
    assert retried.status_code == 201
    assert retried.json() == created.json()
    second = client.post(
        path,
        headers=headers(),
        json=payload
        | {
            "client_request_id": "retry-2",
            "message": "Need medication",
            "type": "resource_request",
        },
    )
    assert second.status_code == 201, second.text
    assert (
        client.post(
            path, headers=headers(), json=payload | {"message": "Different payload"}
        ).status_code
        == 409
    )
    with sqlite3.connect(database_path()) as connection:
        connection.execute(
            "UPDATE reports SET created_at = '2026-01-01T00:00:00.000001Z' "
            "WHERE client_request_id = 'retry-1'"
        )
        connection.execute(
            "UPDATE reports SET created_at = '2026-01-01T00:00:00.000002Z' "
            "WHERE client_request_id = 'retry-2'"
        )
    listed = client.get(path, headers=headers()).json()
    assert [report["id"] for report in listed["reports"]] == [
        second.json()["id"],
        created.json()["id"],
    ]
    with sqlite3.connect(database_path()) as connection:
        connection.execute("UPDATE reports SET created_at = '2026-01-01T00:00:00.000003Z'")
    tied = [report["id"] for report in client.get(path, headers=headers()).json()["reports"]]
    assert tied == sorted([created.json()["id"], second.json()["id"]], reverse=True)
    assert client.get(path).status_code == 401
    assert client.get(path, headers=headers("stranger")).status_code == 403
    assert client.get(f"/api/families/{two['id']}/reports", headers=headers()).status_code == 403
    operator = client.get(path, headers=headers("operator"))
    assert operator.status_code == 200
    assert {report["id"] for report in operator.json()["reports"]} == {
        created.json()["id"],
        second.json()["id"],
    }
    assert client.get(f"/api/families/{two['id']}/reports", headers=headers("operator")).json() == {
        "reports": []
    }
    assert (
        client.get("/api/families/missing/reports", headers=headers("operator")).status_code == 404
    )


def test_family_authorization_and_missing_resources(family_client):
    client = family_client
    assert client.post("/api/families", json=profile()).status_code == 401
    assert (
        client.post("/api/families", headers=headers("operator"), json=profile()).status_code == 403
    )
    assert (
        client.post(
            "/api/families", headers=headers(), json=profile(disaster_id="missing")
        ).status_code
        == 404
    )
    family_id = client.post("/api/families", headers=headers(), json=profile()).json()["id"]
    url = "/api/families/" + family_id
    assert client.get(url).status_code == 401
    assert client.get(url, headers=headers("stranger")).status_code == 403
    assert client.patch(url, headers=headers("stranger"), json={"adults": 9}).status_code == 403
    assert client.get(url, headers=headers("operator")).status_code == 200
    assert client.patch(url, headers=headers("operator"), json={"adults": 3}).status_code == 200
    response = client.get("/api/families/missing", headers=headers())
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "family_not_found"


@pytest.mark.parametrize(
    "changes",
    [
        {"adults": -1},
        {"adults": 0, "children": 0},
        {"children": 1.5},
        {"location": {"latitude": 91, "longitude": 0}},
        {"location": {"latitude": 0, "longitude": -181}},
        {"needs": {"pets": None}},
        {"needs": {"mobility": "walker"}},
        {"needs": {"step_free_access": 0}},
        {"needs": {"pickup_required": 1}},
        {"needs": {"pet_count": -1}},
        {"needs": {"pet_count": True}},
        {"resources": {"has_car": "yes"}},
        {"owner_user_id": "stranger"},
        {"disaster_id": ""},
    ],
)
def test_invalid_family_creation(family_client, changes):
    response = family_client.post("/api/families", headers=headers(), json=profile(**changes))
    assert response.status_code == 400, response.text
    assert "error" in response.json()


@pytest.mark.parametrize(
    "changes",
    [
        {"adults": None},
        {"location": None},
        {"location": {"latitude": None}},
        {"needs": None},
        {"resources": None},
        {"needs": {"pets": None}},
        {"children": -1},
        {"adults": 0, "children": 0},
        {"owner_user_id": "stranger"},
    ],
)
def test_invalid_patch_preserves_family(family_client, changes):
    client = family_client
    family = client.post("/api/families", headers=headers(), json=profile()).json()
    url = "/api/families/" + family["id"]
    response = client.patch(url, headers=headers(), json=changes)
    assert response.status_code == 400, response.text
    assert client.get(url, headers=headers()).json() == family


def test_operator_can_list_families_and_latest_plans(family_client):
    client = family_client
    first = client.post("/api/families", headers=headers(), json=profile()).json()
    client.post("/api/families", headers=headers("stranger"), json=profile())
    family_url = "/api/families?disaster_id=disaster&limit=1"
    plan_url = "/api/disasters/disaster/plans?limit=1"
    for url in (family_url, plan_url):
        assert client.get(url).status_code == 401
        assert client.get(url, headers=headers()).status_code == 403
        assert client.get(url + "&offset=-1", headers=headers("operator")).status_code == 400
    families = client.get(family_url, headers=headers("operator")).json()
    assert families["total"] == 2 and len(families["families"]) == 1
    assert "owner_user_id" not in families["families"][0]
    plans = client.get(plan_url, headers=headers("operator")).json()
    assert plans["total"] == 2 and len(plans["plans"]) == 1
    assert "_allocation_fingerprint" not in plans["plans"][0]
    assert (
        len(client.get(family_url + "&offset=1", headers=headers("operator")).json()["families"])
        == 1
    )
    assert (
        client.get("/api/disasters/missing/plans", headers=headers("operator")).status_code == 404
    )
    assert (
        client.get("/api/families?disaster_id=missing", headers=headers("operator")).status_code
        == 404
    )
    assert first["id"] in [
        row["id"]
        for row in client.get(
            "/api/families?disaster_id=disaster", headers=headers("operator")
        ).json()["families"]
    ]
