"""Workflow coverage for stable drafts, atomic publication and diagnostics."""

import asyncio
import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor

import pytest
from litestar.testing import TestClient

from haven import allocation
from haven.app import app
from haven.auth import token_hash
from haven.db import connect
from haven.startup import initialize_database
from haven.workflows import draft_allocation

DISASTER = "storm"
OTHER = "other"
BASE = f"/api/disasters/{DISASTER}"
DRAFT = f"{BASE}/allocation/draft"
PUBLISH = f"{BASE}/allocation/publish"


def auth(name):
    return {"Authorization": "Bearer " + name}


@pytest.fixture
def workflow_client(tmp_path, monkeypatch):
    path = tmp_path / "workflow.sqlite3"
    monkeypatch.setenv("DATABASE_PATH", str(path))
    with TestClient(app=app) as client:
        with sqlite3.connect(path) as connection:
            for name, role in [
                ("operator", "operator"),
                ("first", "family"),
                ("second", "family"),
                ("third", "family"),
                ("fourth", "family"),
                ("outsider", "family"),
            ]:
                connection.execute(
                    "INSERT INTO users VALUES (?, ?, 'unused', ?, '2026-01-01T00:00:00Z')",
                    (name, name + "@example.com", role),
                )
                connection.execute(
                    "INSERT INTO sessions VALUES (?, ?, ?, '2099-01-01T00:00:00Z', NULL)",
                    (name, name, token_hash(name)),
                )
            for disaster in (DISASTER, OTHER):
                connection.execute(
                    "INSERT INTO disasters VALUES (?, 'hurricane', ?, 'active', "
                    "'Coastal County', '2026-01-01T00:00:00Z')",
                    (disaster, disaster.title()),
                )
        yield client, path


def shelter_body(name, longitude, total, *, capable=True, disaster=DISASTER, status="open"):
    return {
        "disaster_id": disaster,
        "name": name,
        "address": "1 Main Street",
        "location": {"latitude": 27.0, "longitude": longitude},
        "status": status,
        "capacity": {"total_people": total, "available_people": total},
        "capabilities": {
            "pets_allowed": capable,
            "child_friendly": True,
            "wheelchair_accessible": capable,
            "medical_staff": ["nurse"] if capable else [],
            "special_care_notes": None,
        },
        "resources": {
            "food": "available",
            "water": "available",
            "medication": "available" if capable else "unavailable",
            "clothes": "available",
        },
    }


def create_shelter(client, name, longitude, total, **kwargs):
    response = client.post(
        "/api/shelters",
        headers=auth("operator"),
        json=shelter_body(name, longitude, total, **kwargs),
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def create_family(
    client,
    owner,
    *,
    adults=2,
    children=1,
    longitude=-82.0,
    needs=None,
    has_car=True,
    disaster=DISASTER,
):
    response = client.post(
        "/api/families",
        headers=auth(owner),
        json={
            "disaster_id": disaster,
            "adults": adults,
            "children": children,
            "location": {"latitude": 27.0, "longitude": longitude},
            "needs": needs or {},
            "resources": {"has_car": has_car},
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def initiate(client, disaster=DISASTER):
    response = client.post(
        f"/api/disasters/{disaster}/hurricane/initiate", headers=auth("operator")
    )
    assert response.status_code == 200, response.text


def reset(client, disaster=DISASTER):
    response = client.post(f"/api/disasters/{disaster}/hurricane/reset", headers=auth("operator"))
    assert response.status_code == 200, response.text


def draft(client, disaster=DISASTER):
    return client.post(f"/api/disasters/{disaster}/allocation/draft", headers=auth("operator"))


def publish(client, revision, disaster=DISASTER):
    return client.post(
        f"/api/disasters/{disaster}/allocation/publish",
        headers=auth("operator"),
        json={"revision": revision},
    )


def state(path):
    with sqlite3.connect(path) as connection:
        assignments = connection.execute(
            "SELECT family_id, disaster_id, shelter_id, people FROM current_assignments "
            "ORDER BY family_id"
        ).fetchall()
        plans = connection.execute(
            "SELECT family_id, version, plan_json FROM plans ORDER BY family_id, version"
        ).fetchall()
        shelters = connection.execute(
            "SELECT id, capacity_json FROM shelters ORDER BY id"
        ).fetchall()
    return assignments, plans, shelters


def plan(client, family_id, owner="operator"):
    return client.get(f"/api/families/{family_id}/plan", headers=auth(owner)).json()


def preview(client, disaster=DISASTER):
    response = client.get(f"/api/disasters/{disaster}/evacuation/preview", headers=auth("operator"))
    assert response.status_code == 200, response.text
    return response.json()


def test_draft_requires_an_active_operation(workflow_client):
    client, path = workflow_client
    create_shelter(client, "Central", -82.0, 20)
    create_family(client, "first")
    before = state(path)
    response = draft(client)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "allocation_inactive"
    assert state(path) == before


def test_draft_responses_are_versioned_and_publish_atomically(workflow_client):
    client, _ = workflow_client
    create_shelter(client, "Central", -82.0, 20)
    family_id = create_family(client, "first")
    initiate(client)
    assert "diagnostics" not in preview(client)

    first = draft(client)
    assert first.status_code == 200, first.text
    body = first.json()
    assert set(body) == {"revision", "moves", "unresolved_households", "mean_km_delta"}
    assert body["moves"] == []
    assert body["unresolved_households"] == 0
    assert body["mean_km_delta"] == 0
    assert isinstance(body["revision"], str) and body["revision"]

    stale = publish(client, "not-the-revision")
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "allocation_draft_stale"
    assert "diagnostics" not in preview(client)

    published = publish(client, body["revision"])
    assert published.status_code == 200, published.text
    assert published.json() == {"published": True}
    assert publish(client, body["revision"]).status_code == 409

    diagnostics = preview(client)["diagnostics"]
    assert set(diagnostics) == {"profile", "status", "elapsed_seconds", "stages"}
    assert isinstance(diagnostics["profile"], str) and diagnostics["profile"]
    assert isinstance(diagnostics["status"], str) and diagnostics["status"]
    assert diagnostics["elapsed_seconds"] >= 0
    assert isinstance(diagnostics["stages"], list)
    for stage in diagnostics["stages"]:
        assert set(stage) <= {"objective", "status", "value", "bound"}
        assert {"objective", "status"} <= set(stage)

    assert plan(client, family_id)["placement_status"] == "confirmed"


def test_stable_is_used_only_for_active_solves(workflow_client, monkeypatch):
    client, _ = workflow_client
    calls = []
    real = allocation.allocate_disaster

    def spy(*args, **kwargs):
        calls.append(kwargs.get("stable"))
        return real(*args, **kwargs)

    monkeypatch.setattr(allocation, "allocate_disaster", spy)
    central = create_shelter(client, "Central", -82.0, 20)
    create_family(client, "first", longitude=-82.0)
    assert calls[-1] is False

    initiate(client)
    assert calls[-1] is False
    revision = draft(client).json()["revision"]
    assert calls[-1] is True
    solved = len(calls)
    assert publish(client, revision).status_code == 200
    # Publication persists the reviewed solution; it never solves again.
    assert len(calls) == solved

    # A planning edit during the operation invalidates state without solving.
    count = len(calls)
    renamed = client.patch(
        f"/api/shelters/{central}", headers=auth("operator"), json={"name": "Renamed"}
    )
    assert renamed.status_code == 200, renamed.text
    assert len(calls) == count

    reset(client)
    renamed = client.patch(
        f"/api/shelters/{central}", headers=auth("operator"), json={"name": "Renamed again"}
    )
    assert renamed.status_code == 200, renamed.text
    assert calls[-1] is False


def test_edits_invalidate_drafts_and_surface_destinations(workflow_client):
    client, path = workflow_client
    create_shelter(client, "Central", -82.0, 10)
    family_id = create_family(client, "first", longitude=-82.0)
    initiate(client)
    # A household added during the operation has no published destination, so
    # the stable draft must propose one for it.
    newcomer = create_family(client, "second", longitude=-82.0)
    body = draft(client).json()
    assert any(
        move["family_id"] == newcomer and move["to_shelter_id"] is not None
        for move in body["moves"]
    )
    revision = body["revision"]
    published_before = state(path)

    closed = client.patch(
        f"/api/shelters/{body['moves'][0]['to_shelter_id']}",
        headers=auth("operator"),
        json={"status": "closed"},
    )
    assert closed.status_code == 200, closed.text
    assert state(path) == published_before
    assert preview(client)["households"][0]["personalized"]["shelter_id"] is not None

    stale = publish(client, revision)
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "allocation_draft_stale"
    assert "Central" in stale.json()["error"]["message"]
    assert state(path) == published_before
    assert plan(client, family_id)["shelter"] is not None
    # The old diagnostic evidence still describes the displayed ledger.
    assert "diagnostics" not in preview(client)


def test_unrelated_edits_keep_a_draft_publishable(workflow_client):
    client, _ = workflow_client
    create_shelter(client, "Central", -82.0, 20)
    create_family(client, "first")
    initiate(client)
    revision = draft(client).json()["revision"]
    client.post(
        f"{BASE}/updates",
        headers=auth("operator"),
        json={"title": "Notice", "message": "Unrelated", "severity": "info"},
    )
    other = client.post(
        "/api/shelters",
        headers=auth("operator"),
        json=shelter_body("Elsewhere", -81.0, 10, disaster=OTHER),
    )
    assert other.status_code == 201
    client.patch(
        f"/api/shelters/{other.json()['id']}",
        headers=auth("operator"),
        json={"name": "Elsewhere renamed"},
    )
    response = publish(client, revision)
    assert response.status_code == 200, response.text
    assert "diagnostics" in preview(client)


def test_planning_edit_after_draft_rejects_publication(workflow_client):
    client, path = workflow_client
    create_shelter(client, "Central", -82.0, 20)
    family_id = create_family(client, "first")
    initiate(client)
    revision = draft(client).json()["revision"]
    before = state(path)
    edited = client.patch(
        f"/api/families/{family_id}", headers=auth("operator"), json={"adults": 4}
    )
    assert edited.status_code == 200, edited.text
    after_edit = state(path)
    assert after_edit[0] == [
        (family, disaster, shelter, 5) for family, disaster, shelter, _ in before[0]
    ]

    rejected = publish(client, revision)
    assert rejected.status_code == 409
    assert rejected.json()["error"]["code"] == "allocation_draft_stale"
    assert state(path)[0] == after_edit[0]


def test_concurrent_publication_allows_exactly_one_winner(workflow_client):
    client, _ = workflow_client
    create_shelter(client, "Central", -82.0, 20)
    create_family(client, "first")
    initiate(client)
    revision = draft(client).json()["revision"]
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: publish(client, revision), range(2)))
    assert sorted(response.status_code for response in responses) == [200, 409]
    assert "diagnostics" in preview(client)


def test_publish_persists_the_reviewed_solution_without_solving(workflow_client, monkeypatch):
    client, path = workflow_client
    create_shelter(client, "Central", -82.0, 20)
    family_id = create_family(client, "first")
    initiate(client)
    body = draft(client).json()
    reviewed = state(path)

    def explode(*args, **kwargs):
        raise RuntimeError("publication must not solve")

    monkeypatch.setattr(allocation, "allocate_disaster", explode)
    published = publish(client, body["revision"])
    assert published.status_code == 200, published.text
    assert state(path)[0] == reviewed[0]
    assert "diagnostics" in preview(client)
    assert plan(client, family_id)["placement_status"] == "confirmed"


def test_failed_draft_solve_rolls_back_and_keeps_published_state(workflow_client, monkeypatch):
    client, path = workflow_client
    create_shelter(client, "Central", -82.0, 20)
    create_family(client, "first")
    initiate(client)
    before = state(path)

    def explode(*args, **kwargs):
        raise RuntimeError("solver failed")

    monkeypatch.setattr(allocation, "allocate_disaster", explode)

    async def attempt():
        async with connect() as connection:
            await connection.execute("BEGIN IMMEDIATE")
            try:
                with pytest.raises(RuntimeError):
                    await draft_allocation(connection, DISASTER)
            finally:
                await connection.execute("ROLLBACK")

    asyncio.run(attempt())
    assert state(path) == before
    assert "diagnostics" not in preview(client)
    # A failed solve leaves no draft that could be published.
    assert publish(client, "anything").status_code == 409


def test_generate_plan_never_republishes_during_an_operation(workflow_client):
    client, _ = workflow_client
    create_shelter(client, "Central", -82.0, 20)
    family_id = create_family(client, "first")
    initiate(client)
    initial = plan(client, family_id)
    response = client.post(f"/api/families/{family_id}/plan/generate", headers=auth("first"))
    assert response.status_code == 200
    assert response.json()["version"] == initial["version"]

    newcomer = create_family(client, "second", longitude=-82.0)
    pending = client.post(f"/api/families/{newcomer}/plan/generate", headers=auth("second"))
    assert pending.status_code == 200, pending.text
    assert pending.json()["shelter"] is None
    assert pending.json()["capacity_reserved"] is False
    assert pending.json()["placement_status"] == "provisional"
    assert [alert["code"] for alert in pending.json()["alerts"]] == ["assignment_pending"]
    assert client.get(f"/api/families/{newcomer}/plan", headers=auth("second")).json() == (
        pending.json()
    )

    body = draft(client).json()
    assert any(
        move["family_id"] == newcomer
        and move["from_shelter_id"] is None
        and move["to_shelter_id"] is not None
        for move in body["moves"]
    )
    assert publish(client, body["revision"]).status_code == 200
    assert plan(client, newcomer)["placement_status"] == "confirmed"


def test_diagnostics_disappear_on_reset_and_when_ledger_changes(workflow_client):
    client, path = workflow_client
    create_shelter(client, "Central", -82.0, 20)
    family_id = create_family(client, "first")
    reset(client)
    assert "diagnostics" not in preview(client)
    initiate(client)
    assert "diagnostics" not in preview(client)
    revision = draft(client).json()["revision"]
    assert "diagnostics" not in preview(client)
    assert publish(client, revision).status_code == 200
    assert "diagnostics" in preview(client)

    # A matching ledger keeps diagnostics even after an active planning edit.
    client.patch(
        f"/api/families/{family_id}",
        headers=auth("operator"),
        json={"resources": {"has_car": False}},
    )
    assert "diagnostics" in preview(client)

    # Out-of-band ledger changes must never leave stale diagnostics visible.
    with sqlite3.connect(path) as connection:
        connection.execute(
            "UPDATE current_assignments SET shelter_id = NULL WHERE family_id = ?",
            (family_id,),
        )
    assert "diagnostics" not in preview(client)

    reset(client)
    assert "diagnostics" not in preview(client)


def test_over_capacity_placement_is_never_confirmed(workflow_client):
    client, path = workflow_client
    create_shelter(client, "Tiny", -82.0, 2)
    family_id = create_family(client, "first", adults=2, children=1, longitude=-82.0)
    persisted = plan(client, family_id)
    assert persisted["placement_status"] == "requires_intervention"
    codes = [alert["code"] for alert in persisted["alerts"]]
    assert "shelter_capacity_overflow" in codes
    assert "placement_requires_intervention" in codes
    placement_alert = next(
        alert for alert in persisted["alerts"] if alert["code"] == "placement_requires_intervention"
    )
    assert "people_capacity_overflow" in placement_alert["message"]
    assert "Has space" not in persisted["reason"]
    assert "Do not assume" in persisted["reason"]
    instructions = " ".join(persisted["instructions"])
    assert "Confirm space and support" in instructions
    assert "Travel to" not in instructions
    with sqlite3.connect(path) as connection:
        capacity = json.loads(
            connection.execute("SELECT capacity_json FROM shelters WHERE name = 'Tiny'").fetchone()[
                0
            ]
        )
    assert capacity["available_people"] == 0

    initiate(client)
    body = draft(client).json()
    assert body["unresolved_households"] == 1
    assert publish(client, body["revision"]).status_code == 200
    assert plan(client, family_id)["placement_status"] == "requires_intervention"


def test_support_counts_drop_from_four_to_zero_and_block_stale_publish(workflow_client):
    client, path = workflow_client
    shelter_id = create_shelter(client, "Four Spaces", -82.0, 4)
    for owner in ("first", "second", "third", "fourth"):
        create_family(client, owner, adults=1, children=0, longitude=-82.0)
    initiate(client)
    body = draft(client).json()
    parts = body["revision"].split(":")
    assert len(parts) == 3
    assert parts[1] == "4.0.0"
    assert body["unresolved_households"] == 0
    reviewed_assignments, reviewed_plans, _ = state(path)

    closed = client.patch(
        f"/api/shelters/{shelter_id}", headers=auth("operator"), json={"status": "closed"}
    )
    assert closed.status_code == 200, closed.text
    assert state(path)[0] == reviewed_assignments
    assert state(path)[1] == reviewed_plans

    stale = publish(client, body["revision"])
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "allocation_draft_stale"
    assert state(path)[0] == reviewed_assignments

    replacement = draft(client).json()
    assert replacement["revision"].split(":")[1] == "0.0.4"
    assert replacement["unresolved_households"] == 4


def test_revision_is_bound_to_a_unique_activation(workflow_client):
    client, _ = workflow_client
    create_shelter(client, "Central", -82.0, 20)
    create_family(client, "first")
    initiate(client)
    first = draft(client).json()["revision"]
    reset(client)
    initiate(client)
    second = draft(client).json()["revision"]
    assert first != second
    assert first.split(":")[1] == second.split(":")[1] == "1.0.0"
    assert first.split(":")[0] != second.split(":")[0]
    stale = publish(client, first)
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "allocation_draft_stale"


def test_unresolved_full_and_pickup_plans_never_promise_support(workflow_client):
    client, path = workflow_client
    create_shelter(client, "Full House", -82.0, 4, status="full")
    family_id = create_family(client, "first", adults=2, children=1, longitude=-82.0)
    persisted = plan(client, family_id)
    assert persisted["placement_status"] == "requires_intervention"
    raised = next(
        alert for alert in persisted["alerts"] if alert["code"] == "placement_requires_intervention"
    )
    assert "destination_full" in raised["message"]
    assert "Has space" not in persisted["reason"]
    instructions = " ".join(persisted["instructions"])
    assert "marked full" in instructions
    assert "Travel to" not in instructions

    with sqlite3.connect(path) as connection:
        needs = json.loads(
            connection.execute(
                "SELECT needs_json FROM families WHERE id = ?", (family_id,)
            ).fetchone()[0]
        )
        needs["pickup_required"] = True
        connection.execute(
            "UPDATE families SET needs_json = ? WHERE id = ?", (json.dumps(needs), family_id)
        )
    response = client.post(f"/api/families/{family_id}/plan/generate", headers=auth("first"))
    assert response.status_code == 200, response.text
    updated = plan(client, family_id)
    text = " ".join(updated["instructions"]).lower()
    assert "pickup" in text
    assert "not guaranteed" in text
    assert "travel to" not in text


def test_explicit_pickup_plan_is_provisional_until_transport_is_confirmed(workflow_client):
    client, _ = workflow_client
    create_shelter(client, "Central", -82.0, 20)
    family_id = create_family(client, "first", needs={"pickup_required": True})

    persisted = plan(client, family_id)
    assert persisted["placement_status"] == "provisional"
    assert [alert["code"] for alert in persisted["alerts"]] == ["placement_provisional"]
    assert "pickup_pending" in persisted["alerts"][0]["message"]
    assert "pickup" in " ".join(persisted["instructions"]).lower()
    assert "not guaranteed" in " ".join(persisted["instructions"]).lower()

    # Re-solving identical inputs must not publish a confirmed plan or churn a version.
    version = persisted["version"]
    response = client.post(f"/api/families/{family_id}/plan/generate", headers=auth("first"))
    assert response.status_code == 200, response.text
    assert plan(client, family_id)["version"] == version
    assert plan(client, family_id)["placement_status"] == "provisional"


def test_cross_disaster_moves_reject_active_operations_atomically(workflow_client):
    client, path = workflow_client
    shelter_id = create_shelter(client, "Central", -82.0, 20)
    family_id = create_family(client, "first")
    initiate(client)
    before = state(path)

    moved = client.patch(
        f"/api/families/{family_id}",
        headers=auth("operator"),
        json={"disaster_id": OTHER},
    )
    assert moved.status_code == 409
    assert moved.json()["error"]["code"] == "active_disaster_move"
    assert state(path) == before
    with sqlite3.connect(path) as connection:
        assert connection.execute(
            "SELECT disaster_id FROM families WHERE id = ?", (family_id,)
        ).fetchone() == (DISASTER,)
        assert connection.execute(
            "SELECT COUNT(*) FROM current_assignments WHERE family_id = ?", (family_id,)
        ).fetchone() == (1,)

    moved_shelter = client.patch(
        f"/api/shelters/{shelter_id}",
        headers=auth("operator"),
        json={"disaster_id": OTHER},
    )
    assert moved_shelter.status_code == 409
    assert moved_shelter.json()["error"]["code"] == "active_disaster_move"
    assert state(path) == before

    # An inactive source still cannot move into an active target.
    reset(client)
    initiate(client, OTHER)
    target_active = client.patch(
        f"/api/families/{family_id}",
        headers=auth("operator"),
        json={"disaster_id": OTHER},
    )
    assert target_active.status_code == 409
    assert state(path) == before

    # With both operations ended, the same move is allowed and recomputed once.
    reset(client, OTHER)
    allowed = client.patch(
        f"/api/families/{family_id}",
        headers=auth("operator"),
        json={"disaster_id": OTHER},
    )
    assert allowed.status_code == 200, allowed.text
    with sqlite3.connect(path) as connection:
        assert connection.execute(
            "SELECT disaster_id, shelter_id FROM current_assignments WHERE family_id = ?",
            (family_id,),
        ).fetchone() == (OTHER, None)
        assert connection.execute(
            "SELECT COUNT(*) FROM current_assignments WHERE family_id = ?", (family_id,)
        ).fetchone() == (1,)


def test_startup_reconciliation_leaves_active_assignments_alone(workflow_client):
    client, path = workflow_client
    shelter_id = create_shelter(client, "Central", -82.0, 20)
    family_id = create_family(client, "first")
    initiate(client)
    body = draft(client).json()
    assert publish(client, body["revision"]).status_code == 200
    published = state(path)

    newcomer = create_family(client, "second", longitude=-82.0)
    after_create = state(path)
    assert after_create[0] == published[0]
    assert after_create[2] == published[2]
    assert plan(client, newcomer, owner="second")["placement_status"] == "provisional"
    pending = draft(client).json()
    assert pending["moves"]
    asyncio.run(initialize_database())
    after_reconcile = state(path)
    assert after_reconcile[0] == published[0]
    assert after_reconcile[2] == published[2]
    with sqlite3.connect(path) as connection:
        assert connection.execute(
            "SELECT COUNT(*) FROM current_assignments WHERE family_id = ?", (newcomer,)
        ).fetchone() == (0,)
        assert connection.execute(
            "SELECT COUNT(*) FROM plans WHERE family_id = ?", (newcomer,)
        ).fetchone() == (1,)
        assert connection.execute(
            "SELECT disaster_id FROM families WHERE id = ?", (family_id,)
        ).fetchone() == (DISASTER,)

    # Startup reconciliation leaves an active draft intact; publication still
    # applies the exact reviewed solution.
    assert publish(client, pending["revision"]).status_code == 200
    with sqlite3.connect(path) as connection:
        assert connection.execute(
            "SELECT disaster_id, shelter_id FROM current_assignments WHERE family_id = ?",
            (newcomer,),
        ).fetchone() == (DISASTER, shelter_id)


def test_legacy_missing_budget_derives_free_space_plus_reservations(workflow_client):
    client, path = workflow_client
    shelter_id = create_shelter(client, "Legacy", -82.0, 10)
    create_family(client, "first", adults=6, children=0, longitude=-82.0)
    with sqlite3.connect(path) as connection:
        capacity = json.loads(
            connection.execute(
                "SELECT capacity_json FROM shelters WHERE id = ?", (shelter_id,)
            ).fetchone()[0]
        )
        assert capacity["available_people"] == 4
        connection.execute(
            "DELETE FROM shelter_capacity_budgets WHERE shelter_id = ?", (shelter_id,)
        )
    initiate(client)
    before = preview(client)
    household = next(h for h in before["households"] if h["family_id"])
    assert household["personalized"]["placement_status"] == "confirmed"
    with sqlite3.connect(path) as connection:
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM shelter_capacity_budgets WHERE shelter_id = ?",
                (shelter_id,),
            ).fetchone()[0]
            == 0
        )
    body = draft(client).json()
    assert body["unresolved_households"] == 0
    with sqlite3.connect(path) as connection:
        assert connection.execute(
            "SELECT allocation_budget FROM shelter_capacity_budgets WHERE shelter_id = ?",
            (shelter_id,),
        ).fetchone() == (10,)


def test_active_family_size_edit_reconciles_ledger_capacity_and_alerts(workflow_client):
    client, path = workflow_client
    create_shelter(client, "Central", -82.0, 10)
    family_id = create_family(client, "first", adults=2, children=1)
    initiate(client)
    body = draft(client).json()
    assert publish(client, body["revision"]).status_code == 200
    assert "diagnostics" in preview(client)

    increased = client.patch(
        f"/api/families/{family_id}", headers=auth("operator"), json={"adults": 8}
    )
    assert increased.status_code == 200, increased.text
    with sqlite3.connect(path) as connection:
        assert connection.execute(
            "SELECT people FROM current_assignments WHERE family_id = ?", (family_id,)
        ).fetchone() == (9,)
        capacity = json.loads(
            connection.execute("SELECT capacity_json FROM shelters").fetchone()[0]
        )
    assert capacity["available_people"] == 1
    assert "diagnostics" not in preview(client)
    confirmed = plan(client, family_id)
    assert confirmed["placement_status"] == "confirmed"
    assert confirmed["alerts"] == []

    overflowed = client.patch(
        f"/api/families/{family_id}", headers=auth("operator"), json={"adults": 10}
    )
    assert overflowed.status_code == 200, overflowed.text
    with sqlite3.connect(path) as connection:
        assert connection.execute(
            "SELECT people FROM current_assignments WHERE family_id = ?", (family_id,)
        ).fetchone() == (11,)
        capacity = json.loads(
            connection.execute("SELECT capacity_json FROM shelters").fetchone()[0]
        )
    assert capacity["available_people"] == 0
    assert "diagnostics" not in preview(client)
    overflow_plan = plan(client, family_id)
    assert overflow_plan["placement_status"] == "requires_intervention"
    plan_overflow = next(
        alert
        for alert in overflow_plan["alerts"]
        if alert["code"] == "shelter_capacity_overflow"
    )
    assert plan_overflow["assigned_people"] == 11
    assert plan_overflow["people_over_capacity"] == 1
    feed = client.get(f"{BASE}/alerts", headers=auth("operator")).json()["alerts"]
    capacity_alerts = [
        alert for alert in feed if alert["code"] == "shelter_capacity_overflow"
    ]
    assert len(capacity_alerts) == 1
    assert capacity_alerts[0]["details"]["assigned_people"] == 11
    assert capacity_alerts[0]["details"]["people_over_capacity"] == 1
    assert "diagnostics" not in preview(client)


def test_new_family_during_active_gets_pending_plan_without_reserving(workflow_client):
    client, path = workflow_client
    create_shelter(client, "Central", -82.0, 10)
    first = create_family(client, "first")
    initiate(client)
    published = state(path)
    newcomer = create_family(client, "second", longitude=-82.0)
    with sqlite3.connect(path) as connection:
        assert connection.execute(
            "SELECT COUNT(*) FROM current_assignments WHERE family_id = ?", (newcomer,)
        ).fetchone() == (0,)
    after_create = state(path)
    assert after_create[0] == published[0]
    assert after_create[2] == published[2]
    response = client.get(f"/api/families/{newcomer}/plan", headers=auth("second"))
    assert response.status_code == 200, response.text
    pending = response.json()
    assert pending["status"] == "no_match"
    assert pending["placement_status"] == "provisional"
    assert pending["shelter"] is None
    assert pending["capacity_reserved"] is False
    assert [alert["code"] for alert in pending["alerts"]] == ["assignment_pending"]
    generated = client.post(f"/api/families/{newcomer}/plan/generate", headers=auth("second"))
    assert generated.status_code == 200, generated.text
    assert generated.json() == pending
    assert plan(client, first)["placement_status"] == "confirmed"
    body = draft(client).json()
    assert any(
        move["family_id"] == newcomer and move["to_shelter_id"] is not None
        for move in body["moves"]
    )
    assert publish(client, body["revision"]).status_code == 200
    assert plan(client, newcomer, owner="second")["placement_status"] == "confirmed"


def test_publish_validation_and_operator_only(workflow_client):
    client, _ = workflow_client
    create_shelter(client, "Central", -82.0, 20)
    create_family(client, "first")
    assert client.post(DRAFT).status_code == 401
    assert client.post(PUBLISH, json={"revision": "x"}).status_code == 401
    assert client.post(DRAFT, headers=auth("outsider")).status_code == 403
    assert client.post(PUBLISH, headers=auth("outsider"), json={"revision": "x"}).status_code == 403
    initiate(client)
    assert client.post(PUBLISH, headers=auth("operator"), json={}).status_code == 400
    assert client.post(PUBLISH, headers=auth("operator"), json={"revision": ""}).status_code == 400
    assert (
        client.post("/api/disasters/missing/allocation/draft", headers=auth("operator")).status_code
        == 404
    )
    assert (
        client.post(
            "/api/disasters/missing/allocation/publish",
            headers=auth("operator"),
            json={"revision": "x"},
        ).status_code
        == 404
    )
