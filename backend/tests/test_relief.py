"""Contract coverage for relief resources and operator announcements."""

import json
import sqlite3

import pytest
from litestar.testing import TestClient

from haven.app import app
from haven.db import database_path


@pytest.fixture
def relief_client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "relief.sqlite3"))
    with TestClient(app=app) as client:
        with sqlite3.connect(database_path()) as connection:
            connection.executemany(
                "INSERT INTO disasters VALUES (?, ?, ?, ?, ?, ?)",
                [
                    (
                        "active",
                        "hurricane",
                        "Haven",
                        "active",
                        "Example County",
                        "2026-11-07T15:00:00Z",
                    ),
                    ("other", "flood", "Other", "active", "Elsewhere", "2026-11-07T15:00:00Z"),
                    ("ended", "tornado", "Ended", "ended", "Elsewhere", "2026-11-06T15:00:00Z"),
                ],
            )
        headers = {}
        for role in ("family", "operator"):
            credentials = {"email": f"{role}@example.com", "password": "correct-password"}
            assert client.post("/api/auth/register", json=credentials).status_code == 201
            if role == "operator":
                with sqlite3.connect(database_path()) as connection:
                    connection.execute(
                        "UPDATE users SET role = 'operator' WHERE email = ?",
                        (credentials["email"],),
                    )
            token = client.post("/api/auth/login", json=credentials).json()["access_token"]
            headers[role] = {"Authorization": "Bearer " + token}
        yield client, headers


def shelter_data(**overrides):
    return {
        "disaster_id": "active",
        "name": "Central Community Center",
        "address": "100 Main Street",
        "location": {"latitude": 27.96, "longitude": -82.45},
        "status": "open",
        "capacity": {"total_people": 100, "available_people": 30},
        "capabilities": {
            "pets_allowed": True,
            "child_friendly": True,
            "wheelchair_accessible": True,
            "medical_staff": ["doctor", "nurse"],
            "special_care_notes": "Can refrigerate insulin",
        },
        "resources": {
            "food": "available",
            "water": "available",
            "medication": "limited",
            "clothes": "available",
        },
    } | overrides


def test_relief_resources_and_merge(relief_client):
    client, headers = relief_client
    disasters = client.get("/api/disasters").json()["disasters"]
    assert {row["id"] for row in disasters} == {"active", "other"}
    response = client.post("/api/shelters", headers=headers["operator"], json=shelter_data())
    assert response.status_code == 201, response.text
    shelter = response.json()
    assert shelter["id"].startswith("shelter_")
    assert shelter["updated_at"].endswith("Z")
    assert shelter["capacity"]["accessible_spaces"] is None
    assert client.get("/api/shelters", params={"disaster_id": "active"}).json() == {
        "shelters": [shelter]
    }
    assert client.get("/api/shelters", params={"disaster_id": "other"}).json() == {"shelters": []}
    response = client.patch(
        f"/api/shelters/{shelter['id']}",
        headers=headers["operator"],
        json={
            "capacity": {"available_people": 12},
            "resources": {"water": "limited"},
            "capabilities": {"special_care_notes": None},
            "location": {"latitude": 28.0},
        },
    )
    assert response.status_code == 200, response.text
    updated = response.json()
    assert updated["capacity"] == {
        "accessible_spaces": None,
        "available_people": 12,
        "pet_spaces": None,
        "powered_spaces": None,
        "refrigerated_spaces": None,
        "total_people": 100,
    }
    assert updated["resources"] == shelter["resources"] | {"water": "limited"}
    assert updated["capabilities"] == shelter["capabilities"] | {"special_care_notes": None}
    assert updated["location"] == {"latitude": 28.0, "longitude": -82.45}


def test_relief_authorization_and_validation(relief_client):
    client, headers = relief_client
    assert client.post("/api/shelters", json=shelter_data()).status_code == 401
    assert (
        client.post("/api/shelters", headers=headers["family"], json=shelter_data()).status_code
        == 403
    )
    assert (
        client.patch("/api/shelters/missing", headers=headers["family"], json={}).status_code == 403
    )
    response = client.patch("/api/shelters/missing", headers=headers["operator"], json={})
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "shelter_not_found"
    assert (
        client.post(
            "/api/shelters", headers=headers["operator"], json=shelter_data(disaster_id="missing")
        ).status_code
        == 404
    )
    for change in (
        {"location": {"latitude": 91, "longitude": 0}},
        {"capacity": {"total_people": 20, "available_people": 21}},
        {"capacity": {"total_people": -1, "available_people": 0}},
        {"capacity": {"total_people": 10, "available_people": 5, "accessible_spaces": -1}},
        {"capacity": {"total_people": 10, "available_people": 5, "pet_spaces": True}},
        {"resources": {"water": "plentiful"}},
        {"name": " "},
        {"status": "nonsense"},
    ):
        response = client.post(
            "/api/shelters", headers=headers["operator"], json=shelter_data(**change)
        )
        assert response.status_code == 400, response.text
    shelter = client.post("/api/shelters", headers=headers["operator"], json=shelter_data()).json()
    for change in (
        {"resources": None},
        {"capacity": {"available_people": None}},
        {"surprise": True},
    ):
        response = client.patch(
            f"/api/shelters/{shelter['id']}", headers=headers["operator"], json=change
        )
        assert response.status_code == 400, response.text
    assert (
        client.get("/api/shelters", params={"disaster_id": "active"}).json()["shelters"][0][
            "capacity"
        ]
        == shelter["capacity"]
    )
    reduced = client.patch(
        f"/api/shelters/{shelter['id']}",
        headers=headers["operator"],
        json={"capacity": {"total_people": 1}},
    )
    assert reduced.status_code == 200, reduced.text
    assert reduced.json()["capacity"] == {
        "accessible_spaces": None,
        "available_people": 1,
        "pet_spaces": None,
        "powered_spaces": None,
        "refrigerated_spaces": None,
        "total_people": 1,
    }
    assert client.get("/api/shelters").status_code == 400
    assert client.get("/api/shelters", params={"disaster_id": "missing"}).status_code == 404


def test_shelter_support_capacity_round_trip_and_legacy_records(relief_client):
    client, headers = relief_client
    capacity = {
        "total_people": 80,
        "available_people": 40,
        "accessible_spaces": 0,
        "powered_spaces": 3,
        "refrigerated_spaces": None,
        "pet_spaces": 2,
    }
    response = client.post(
        "/api/shelters",
        headers=headers["operator"],
        json=shelter_data(capacity=capacity),
    )
    assert response.status_code == 201, response.text
    shelter = response.json()
    assert shelter["capacity"] == capacity
    updated = client.patch(
        f"/api/shelters/{shelter['id']}",
        headers=headers["operator"],
        json={"capacity": {"refrigerated_spaces": 0, "accessible_spaces": None}},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["capacity"] == capacity | {
        "refrigerated_spaces": 0,
        "accessible_spaces": None,
    }
    for invalid in (
        {"accessible_spaces": -1},
        {"powered_spaces": True},
        {"pet_spaces": 1.5},
        {"refrigerated_spaces": True},
    ):
        response = client.patch(
            f"/api/shelters/{shelter['id']}",
            headers=headers["operator"],
            json={"capacity": invalid},
        )
        assert response.status_code == 400, (invalid, response.text)

    with sqlite3.connect(database_path()) as connection:
        connection.execute(
            "INSERT INTO shelters (id, disaster_id, name, address, latitude, longitude, status, "
            "capacity_json, capabilities_json, resources_json, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                "shelter_legacy",
                "active",
                "Legacy Center",
                "2 Old Road",
                27.9,
                -82.4,
                "open",
                json.dumps({"total_people": 20, "available_people": 20}),
                json.dumps({"pets_allowed": False}),
                json.dumps({"food": "unknown"}),
                "2026-01-01T00:00:00Z",
            ),
        )
    legacy = next(
        row
        for row in client.get("/api/shelters", params={"disaster_id": "active"}).json()["shelters"]
        if row["id"] == "shelter_legacy"
    )
    assert legacy["capacity"] == {"total_people": 20, "available_people": 20}
    assert legacy["capabilities"] == {
        "pets_allowed": False,
        "child_friendly": False,
        "wheelchair_accessible": False,
        "medical_staff": [],
        "special_care_notes": None,
    }
    assert legacy["resources"] == {
        "food": "unknown",
        "water": "unknown",
        "medication": "unknown",
        "clothes": "unknown",
    }


def test_created_shelter_persists_requested_budget_during_active_operation(relief_client):
    client, headers = relief_client
    assert (
        client.post(
            "/api/disasters/active/hurricane/initiate", headers=headers["operator"]
        ).status_code
        == 200
    )
    response = client.post(
        "/api/shelters",
        headers=headers["operator"],
        json=shelter_data(capacity={"total_people": 100, "available_people": 30}),
    )
    assert response.status_code == 201, response.text
    shelter = response.json()
    assert shelter["capacity"]["available_people"] == 30
    with sqlite3.connect(database_path()) as connection:
        assert connection.execute(
            "SELECT allocation_budget FROM shelter_capacity_budgets WHERE shelter_id = ?",
            (shelter["id"],),
        ).fetchone() == (30,)


def test_active_total_only_patch_never_persists_available_above_total(relief_client):
    client, headers = relief_client
    shelter = client.post(
        "/api/shelters",
        headers=headers["operator"],
        json=shelter_data(capacity={"total_people": 100, "available_people": 30}),
    ).json()
    assert (
        client.post(
            "/api/disasters/active/hurricane/initiate", headers=headers["operator"]
        ).status_code
        == 200
    )
    response = client.patch(
        f"/api/shelters/{shelter['id']}",
        headers=headers["operator"],
        json={"capacity": {"total_people": 10}},
    )
    assert response.status_code == 200, response.text
    capacity = response.json()["capacity"]
    assert capacity["total_people"] == 10
    assert capacity["available_people"] == 10
    with sqlite3.connect(database_path()) as connection:
        stored = json.loads(
            connection.execute(
                "SELECT capacity_json FROM shelters WHERE id = ?", (shelter["id"],)
            ).fetchone()[0]
        )
        budget = connection.execute(
            "SELECT allocation_budget FROM shelter_capacity_budgets WHERE shelter_id = ?",
            (shelter["id"],),
        ).fetchone()[0]
    assert stored["available_people"] <= stored["total_people"]
    assert budget == 30


def test_active_total_and_available_patch_recomputes_budget_even_when_available_unchanged(
    relief_client,
):
    client, headers = relief_client
    shelter = client.post(
        "/api/shelters",
        headers=headers["operator"],
        json=shelter_data(capacity={"total_people": 20, "available_people": 10}),
    ).json()
    family = client.post(
        "/api/families",
        headers=headers["family"],
        json={
            "disaster_id": "active",
            "adults": 2,
            "children": 1,
            "location": {"latitude": 27.95, "longitude": -82.45},
        },
    )
    assert family.status_code == 201, family.text
    # The inactive recompute reserved 3 people: 7 free from a budget of 10.
    with sqlite3.connect(database_path()) as connection:
        connection.execute(
            "UPDATE shelter_capacity_budgets SET allocation_budget = 99 WHERE shelter_id = ?",
            (shelter["id"],),
        )
    assert (
        client.post(
            "/api/disasters/active/hurricane/initiate", headers=headers["operator"]
        ).status_code
        == 200
    )
    response = client.patch(
        f"/api/shelters/{shelter['id']}",
        headers=headers["operator"],
        json={"capacity": {"total_people": 25, "available_people": 7}},
    )
    assert response.status_code == 200, response.text
    assert response.json()["capacity"]["total_people"] == 25
    assert response.json()["capacity"]["available_people"] == 7
    with sqlite3.connect(database_path()) as connection:
        assert connection.execute(
            "SELECT allocation_budget FROM shelter_capacity_budgets WHERE shelter_id = ?",
            (shelter["id"],),
        ).fetchone() == (10,)


def test_moving_shelter_does_not_double_count_released_reservations(relief_client):
    client, headers = relief_client
    shelter = client.post(
        "/api/shelters",
        headers=headers["operator"],
        json=shelter_data(capacity={"total_people": 10, "available_people": 10}),
    ).json()
    family = client.post(
        "/api/families",
        headers=headers["family"],
        json={
            "disaster_id": "active",
            "adults": 2,
            "children": 1,
            "location": {"latitude": 27.95, "longitude": -82.45},
        },
    )
    assert family.status_code == 201, family.text
    with sqlite3.connect(database_path()) as connection:
        assert connection.execute(
            "SELECT allocation_budget FROM shelter_capacity_budgets WHERE shelter_id = ?",
            (shelter["id"],),
        ).fetchone() == (10,)
    # Moving releases the three-person reservation; it must not be added to
    # the requested available capacity for the new disaster.
    response = client.patch(
        f"/api/shelters/{shelter['id']}",
        headers=headers["operator"],
        json={"disaster_id": "other", "capacity": {"available_people": 10}},
    )
    assert response.status_code == 200, response.text
    assert response.json()["capacity"]["available_people"] == 10
    with sqlite3.connect(database_path()) as connection:
        assert connection.execute(
            "SELECT allocation_budget FROM shelter_capacity_budgets WHERE shelter_id = ?",
            (shelter["id"],),
        ).fetchone() == (10,)


def test_official_updates(relief_client):
    client, headers = relief_client
    payload = {
        "title": "Shelter availability changed",
        "message": "Central is open.",
        "severity": "info",
    }
    path = "/api/disasters/active/updates"
    assert client.get(path).json() == {"updates": []}
    assert client.post(path, json=payload).status_code == 401
    assert client.post(path, headers=headers["family"], json=payload).status_code == 403
    response = client.post(path, headers=headers["operator"], json=payload)
    assert response.status_code == 201, response.text
    update = response.json()
    assert update.items() >= payload.items()
    assert update["disaster_id"] == "active"
    assert update["published_at"].endswith("Z")
    assert client.get(path).json() == {"updates": [update]}
    assert client.get("/api/disasters/other/updates").json() == {"updates": []}
    events = client.get("/api/disasters/active/activity", headers=headers["operator"]).json()[
        "activity"
    ]
    assert events[0]["type"] == "update_published"
    assert events[0]["summary"] == "Broadcast sent to all families: Shelter availability changed"
    assert events[0]["ref"] == {"kind": "update", "id": update["id"]}
    assert client.get("/api/disasters/missing/updates").status_code == 404
    assert (
        client.post(
            "/api/disasters/missing/updates", headers=headers["operator"], json=payload
        ).status_code
        == 404
    )
    assert (
        client.post(
            path, headers=headers["operator"], json=payload | {"severity": "severe"}
        ).status_code
        == 400
    )
    assert (
        client.post(path, headers=headers["operator"], json=payload | {"message": " "}).status_code
        == 400
    )


def test_family_to_operator_contract_flow(relief_client):
    client, headers = relief_client
    response = client.post(
        "/api/families",
        headers=headers["family"],
        json={
            "disaster_id": "active",
            "adults": 2,
            "children": 2,
            "location": {"latitude": 27.9506, "longitude": -82.4572},
            "needs": {
                "pets": True,
                "immediate_medication": True,
                "medical_notes": "Insulin required",
                "accessibility_notes": "Wheelchair accessible",
                "other_special_care": None,
            },
            "resources": {"has_car": True},
        },
    )
    assert response.status_code == 201, response.text
    family_id = response.json()["id"]
    plan_path = f"/api/families/{family_id}/plan"
    initial_plan = client.get(plan_path, headers=headers["family"])
    assert initial_plan.status_code == 200
    assert initial_plan.json()["status"] == "no_match"
    assert initial_plan.json()["version"] == 1
    shelter = client.post("/api/shelters", headers=headers["operator"], json=shelter_data()).json()
    response = client.post(plan_path + "/generate", headers=headers["family"])
    assert response.status_code == 200, response.text
    plan = response.json()
    assert plan["status"] == "recommended"
    assert plan["shelter"]["id"] == shelter["id"]
    assert plan["version"] == initial_plan.json()["version"] + 1
    assert plan["capacity_reserved"] is True
    assert client.get(plan_path, headers=headers["family"]).json() == plan
    response = client.patch(
        f"/api/shelters/{shelter['id']}", headers=headers["operator"], json={"status": "closed"}
    )
    assert response.status_code == 200
    updated_plan = client.get(plan_path, headers=headers["family"]).json()
    assert updated_plan["status"] == "no_match"
    assert updated_plan["capacity_reserved"] is False
    assert updated_plan["version"] == plan["version"] + 1
    response = client.post(
        f"/api/families/{family_id}/reports",
        headers=headers["family"],
        json={
            "type": "need_help",
            "message": "Need transportation",
            "client_request_id": "integration-retry",
            "location": {"latitude": 27.9506, "longitude": -82.4572},
        },
    )
    assert response.status_code == 201
    assert client.get("/api/disasters/active/reports", headers=headers["operator"]).json()[
        "reports"
    ] == [response.json()]


def test_shelter_targeted_updates_follow_current_assignment(relief_client):
    client, headers = relief_client
    shelter = client.post("/api/shelters", headers=headers["operator"], json=shelter_data()).json()
    family = client.post(
        "/api/families",
        headers=headers["family"],
        json={
            "disaster_id": "active",
            "adults": 1,
            "children": 0,
            "location": {"latitude": 27.95, "longitude": -82.45},
            "needs": {
                "pets": False,
                "immediate_medication": False,
                "medical_notes": None,
                "accessibility_notes": None,
                "other_special_care": None,
            },
            "resources": {"has_car": True},
        },
    )
    assert family.status_code == 201, family.text
    path = "/api/disasters/active/updates"
    payload = {"title": "Shelter notice", "message": "Water is available.", "severity": "info"}
    global_update = client.post(path, headers=headers["operator"], json=payload).json()
    target = {"type": "shelter", "shelter_id": shelter["id"]}
    preview = path + "/preview"
    assert client.post(
        preview, headers=headers["operator"], json={"target": {"type": "all"}}
    ).json() == {"recipient_count": 1}
    assert client.post(preview, headers=headers["operator"], json={"target": target}).json() == {
        "recipient_count": 1
    }
    assert (
        client.post(preview, headers=headers["family"], json={"target": target}).status_code == 403
    )
    assert (
        client.post(
            preview,
            headers=headers["operator"],
            json={"target": {"type": "shelter", "shelter_id": "missing"}},
        ).status_code
        == 404
    )
    response = client.post(path, headers=headers["operator"], json=payload | {"target": target})
    assert response.status_code == 201, response.text
    targeted = response.json()
    assert targeted["target"] == target
    assert client.get(path).json() == {"updates": [global_update]}
    family_updates = client.get(path, headers=headers["family"]).json()["updates"]
    assert {item["id"] for item in family_updates} == {global_update["id"], targeted["id"]}
    assert all("target" not in item for item in family_updates)
    operator_updates = client.get(path, headers=headers["operator"]).json()["updates"]
    assert (
        next(item for item in operator_updates if item["id"] == targeted["id"])["target"] == target
    )
    with sqlite3.connect(database_path()) as connection:
        connection.execute(
            "UPDATE current_assignments SET shelter_id = NULL WHERE family_id = ?",
            (family.json()["id"],),
        )
    assert client.get(path, headers=headers["family"]).json() == {"updates": [global_update]}
    assert client.post(preview, headers=headers["operator"], json={"target": target}).json() == {
        "recipient_count": 0
    }
    assert (
        client.post(
            path,
            headers=headers["operator"],
            json=payload | {"target": {"type": "shelter", "shelter_id": "missing"}},
        ).status_code
        == 404
    )
    assert (
        client.post(
            path, headers=headers["operator"], json=payload | {"target": {"type": "shelter"}}
        ).status_code
        == 400
    )
