import asyncio
import json
import sqlite3
from collections import Counter
from contextlib import closing

from litestar.testing import TestClient

from haven.allocation_policy import compatibility_mismatches, distance
from haven.app import app
from haven.db import database_path
from haven.demo_data import (
    DEMO_ACCOUNTS,
    DEMO_DISASTER_ID,
    DEMO_FAMILY_ACCESSIBILITY,
    DEMO_FAMILY_ID,
    DEMO_FAMILY_LOCATION,
    DEMO_FAMILY_PROFILE,
    DEMO_LOCATIONS,
    DEMO_SHELTER_OPERATIONS,
    DEMO_SHELTER_SUPPORT,
    demo_shelter_snapshots,
    seed_demo_data,
)
from haven.demo_households import generate_households


def test_demo_accounts_can_sign_in(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "demo.sqlite3"))
    created = asyncio.run(seed_demo_data())
    assert created == {"family@family.com": "family", "gov@gov.com": "gov"}
    with TestClient(app=app) as client:
        for email, role, password in DEMO_ACCOUNTS:
            response = client.post("/api/auth/login", json={"email": email, "password": password})
            assert response.status_code == 200
            assert response.json()["user"]["role"] == role


def test_seeded_golden_gate_scenario(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "activity.sqlite3"))
    asyncio.run(seed_demo_data())
    with TestClient(app=app) as client:
        operator = client.post(
            "/api/auth/login",
            json={"email": "gov@gov.com", "password": "gov"},
        )
        assert operator.status_code == 200
        headers = {"Authorization": f"Bearer {operator.json()['access_token']}"}
        assert (
            client.get("/api/disasters", headers=headers).json()["disasters"][0]["id"]
            == DEMO_DISASTER_ID
        )
        assert client.get(
            "/api/shelters", params={"disaster_id": DEMO_DISASTER_ID}, headers=headers
        ).json()["shelters"]
        assert (
            client.get(
                "/api/families", params={"disaster_id": DEMO_DISASTER_ID}, headers=headers
            ).json()["total"]
            == 1001
        )
        page = client.get(
            f"/api/disasters/{DEMO_DISASTER_ID}/plans?limit=1000&offset=0",
            headers=headers,
        ).json()
        all_plans = page["plans"]
        second_page = client.get(
            f"/api/disasters/{DEMO_DISASTER_ID}/plans?limit=1000&offset=1000",
            headers=headers,
        ).json()
        plans = all_plans + second_page["plans"]
        assert len(plans) == page["total"] == 1001
        assert all(plan["shelter"] is not None and plan["capacity_reserved"] for plan in plans)
        statuses = Counter(plan["placement_status"] for plan in plans)
        assert statuses == {"confirmed": 534, "provisional": 241, "requires_intervention": 226}
        # The seeded fixture is genuinely short of pet spaces for the households
        # that also need special care. Keep that shortage visible instead of
        # confirming those plans or increasing the fixture's inventory.
        intervention = [
            plan for plan in plans if plan["placement_status"] == "requires_intervention"
        ]
        assert all(
            "pet_spaces_shortage"
            in next(
                alert["message"]
                for alert in plan["alerts"]
                if alert["code"] == "placement_requires_intervention"
            )
            for plan in intervention
        )
        assert all(
            "pickup_pending"
            in next(
                alert["message"]
                for alert in plan["alerts"]
                if alert["code"] == "placement_provisional"
            )
            for plan in plans
            if plan["placement_status"] == "provisional"
        )
        assert {alert["code"] for plan in plans for alert in plan["alerts"]} == {
            "placement_provisional",
            "placement_requires_intervention",
        }


def test_reseeding_recreates_the_entire_demo_database(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "scenario.sqlite3"))
    first_credentials = asyncio.run(seed_demo_data())
    with TestClient(app=app) as client:
        response = client.post(
            "/api/auth/login",
            json={
                "email": "gov@gov.com",
                "password": first_credentials["gov@gov.com"],
            },
        )
        old_token = response.json()["access_token"]
    with closing(sqlite3.connect(database_path())) as connection:
        connection.execute("UPDATE shelters SET name = 'Edited'")
        connection.execute("UPDATE families SET latitude = 0, longitude = 0")
        connection.execute("CREATE TABLE disposable_marker (value TEXT)")
        # A disposable database should be replaced even if its schema is stale.
        connection.execute("PRAGMA user_version = 999")
        connection.commit()
    second_credentials = asyncio.run(seed_demo_data())
    assert first_credentials == second_credentials
    with closing(sqlite3.connect(database_path())) as connection:
        assert connection.execute("SELECT count(*) FROM shelters").fetchone()[0] == 9
        assert connection.execute("SELECT count(*) FROM families").fetchone()[0] == 1001
        assert connection.execute("SELECT count(*) FROM current_assignments").fetchone()[0] == 1001
        assert connection.execute("SELECT count(*) FROM plans").fetchone()[0] == 1001
        assert connection.execute(
            "SELECT f.id, u.email, f.adults, f.children, f.latitude, f.longitude, "
            "f.needs_json, f.resources_json FROM families f JOIN users u ON u.id = f.owner_user_id "
            "WHERE f.id = ?",
            (DEMO_FAMILY_ID,),
        ).fetchone() == (
            DEMO_FAMILY_ID,
            "family@family.com",
            2,
            1,
            DEMO_FAMILY_LOCATION["latitude"],
            DEMO_FAMILY_LOCATION["longitude"],
            json.dumps(DEMO_FAMILY_PROFILE["needs"]),
            json.dumps(DEMO_FAMILY_PROFILE["resources"]),
        )
        assert connection.execute(
            "SELECT min(adults + children), max(adults + children) FROM families"
        ).fetchone() == (1, 8)
        assert (
            connection.execute(
                "SELECT count(*) FROM families WHERE adults = 1 AND children = 0 "
                "AND json_extract(needs_json, '$.immediate_medication') = 1 "
                "AND json_extract(needs_json, '$.accessibility_notes') IS NOT NULL "
                "AND json_extract(resources_json, '$.has_car') = 0"
            ).fetchone()[0]
            > 0
        )
        assert (
            connection.execute(
                "SELECT count(*) FROM families WHERE adults + children = 4 "
                "AND json_extract(resources_json, '$.has_car') = 1 "
                "AND json_extract(needs_json, '$.pets') = 1 "
                "AND json_extract(needs_json, '$.other_special_care') LIKE '%dog%'"
            ).fetchone()[0]
            > 0
        )
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
        assert (
            connection.execute(
                "SELECT name FROM sqlite_master WHERE name = 'disposable_marker'"
            ).fetchone()
            is None
        )
        locations = json.loads(DEMO_LOCATIONS.read_text())
        assert connection.execute(
            "SELECT latitude, longitude FROM families WHERE id LIKE 'family_%' ORDER BY id"
        ).fetchall() == [(h["latitude"], h["longitude"]) for h in locations["households"]]
        assert connection.execute(
            "SELECT address, latitude, longitude FROM shelters ORDER BY id"
        ).fetchall() == [
            (s["address"], s["latitude"], s["longitude"]) for s in locations["shelters"]
        ]
        assert (
            "Golden Gate Estates"
            in connection.execute(
                "SELECT name FROM disasters WHERE id = ?", (DEMO_DISASTER_ID,)
            ).fetchone()[0]
        )
    with TestClient(app=app) as client:
        assert (
            client.get("/api/me", headers={"Authorization": f"Bearer {old_token}"}).status_code
            == 401
        )
        for email, role, password in DEMO_ACCOUNTS:
            response = client.post("/api/auth/login", json={"email": email, "password": password})
            assert response.status_code == 200
            assert response.json()["user"]["role"] == role


def test_household_generation_is_repeatable_and_varied():
    profiles = generate_households(1000)
    assert len(profiles) == 1000
    assert profiles == generate_households(1000)
    assert profiles != generate_households(1000, seed=43)
    assert {p["adults"] + p["children"] for p in profiles} == set(range(1, 9))
    combinations = {
        (
            p["resources"]["has_car"],
            p["needs"]["pets"],
            p["needs"]["immediate_medication"],
            bool(p["needs"]["accessibility_notes"]),
        )
        for p in profiles
    }
    assert len(combinations) == 16
    for profile in profiles:
        assert profile["adults"] >= 1 and profile["children"] >= 0
        needs = profile["needs"]
        if needs["immediate_medication"]:
            assert needs["medical_notes"]
        if needs["pets"]:
            assert needs["other_special_care"]
        if "infant" in (needs["other_special_care"] or "").lower():
            assert profile["children"] > 0
        assert needs["mobility"] in {None, "independent", "assisted", "wheelchair"}
        assert needs["step_free_access"] in {None, True, False}
        assert needs["equipment_power"] in {None, True, False}
        assert needs["refrigeration"] in {None, True, False}
        assert needs["pickup_required"] in {None, True, False}
        assert isinstance(needs["pet_count"], int) and needs["pet_count"] >= 0
        assert (needs["pet_count"] > 0) == needs["pets"]
    assert {p["needs"]["mobility"] for p in profiles} == {
        None,
        "independent",
        "assisted",
        "wheelchair",
    }
    assert {p["needs"]["step_free_access"] for p in profiles} == {None, True, False}
    assert any(p["needs"]["equipment_power"] is True for p in profiles)
    assert any(p["needs"]["refrigeration"] is True for p in profiles)
    assert any(p["needs"]["pickup_required"] is True for p in profiles)
    assert any(p["needs"]["pickup_required"] is False for p in profiles)

    def declared_supports(profile):
        needs = profile["needs"]
        return sum(
            (
                needs["mobility"] == "wheelchair" or needs["step_free_access"] is True,
                needs["equipment_power"] is True,
                needs["refrigeration"] is True,
                needs["pet_count"] > 0,
            )
        )

    assert any(declared_supports(profile) >= 2 for profile in profiles)


def test_household_locations_are_distinct_verified_estates_homes():
    data = json.loads(DEMO_LOCATIONS.read_text())
    homes = data["households"]
    assert len(homes) == 1000
    for field in ("address_point_id", "building_id", "address"):
        assert len({h[field] for h in homes}) == 1000
    assert len({(h["latitude"], h["longitude"]) for h in homes}) == 1000
    # The previous 20 x 23 grid reused coordinates and rows. House coordinates
    # should follow irregular building positions instead of an arithmetic lattice.
    assert len({h["latitude"] for h in homes}) > 990
    assert len({h["longitude"] for h in homes}) > 990
    west, south, east, north = data["bounds"]
    assert all(south <= h["latitude"] <= north and west <= h["longitude"] <= east for h in homes)
    assert len(data["shelters"]) == 9
    assert all("Naples, FL" in s["address"] for s in data["shelters"])


def test_demo_shelter_support_inventory_is_explicit_and_finite():
    locations = json.loads(DEMO_LOCATIONS.read_text())
    shelters = {shelter["id"]: shelter for shelter in demo_shelter_snapshots(locations)}
    assert set(DEMO_SHELTER_SUPPORT) == set(DEMO_SHELTER_OPERATIONS) == set(shelters)
    for shelter_id, support in DEMO_SHELTER_SUPPORT.items():
        capacity = shelters[shelter_id]["capacity"]
        for field, value in support.items():
            assert capacity[field] == value
            assert isinstance(value, int) and value >= 0


def test_demo_family_is_failed_by_nearest_shelter_but_not_by_haven(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "resident.sqlite3"))
    asyncio.run(seed_demo_data())
    with TestClient(app=app) as client:
        login = client.post(
            "/api/auth/login", json={"email": "family@family.com", "password": "family"}
        )
        assert login.status_code == 200
        token = login.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}
        me = client.get("/api/me", headers=headers).json()
        assert me["family_id"] == DEMO_FAMILY_ID
        created = client.post(
            "/api/families",
            headers=headers,
            json={
                "disaster_id": DEMO_DISASTER_ID,
                "adults": 2,
                "children": 1,
                "location": DEMO_FAMILY_LOCATION,
                "needs": DEMO_FAMILY_PROFILE["needs"],
                "resources": DEMO_FAMILY_PROFILE["resources"],
            },
        )
        assert created.status_code == 409
        assert created.json()["error"]["code"] == "family_exists"
        family_data = client.get(f"/api/families/{DEMO_FAMILY_ID}", headers=headers).json()
        assert family_data["id"] == DEMO_FAMILY_ID
        assert family_data["location"] == DEMO_FAMILY_LOCATION
        assert family_data["needs"]["accessibility_notes"] == DEMO_FAMILY_ACCESSIBILITY
        assert family_data["needs"]["immediate_medication"] is True
        assert family_data["needs"]["pets"] is True
        assert family_data["resources"] == {"has_car": False}
        plan = client.get(f"/api/families/{DEMO_FAMILY_ID}/plan", headers=headers).json()
        assert plan["shelter"] is not None

        # A newly registered account can still create its own household independently.
        assert (
            client.post(
                "/api/auth/register",
                json={"email": "new-family@example.com", "password": "new-family-password"},
            ).status_code
            == 201
        )
        new_token = client.post(
            "/api/auth/login",
            json={"email": "new-family@example.com", "password": "new-family-password"},
        ).json()["access_token"]
        assert client.get("/api/me", headers={"Authorization": f"Bearer {new_token}"}).json()[
            "family_id"
        ] is None

    with closing(sqlite3.connect(database_path())) as connection:
        shelters = [
            {
                "id": shelter_id,
                "location": {"latitude": lat, "longitude": lon},
                "capabilities": json.loads(capabilities),
                "resources": json.loads(resources),
            }
            for shelter_id, lat, lon, capabilities, resources in connection.execute(
                "SELECT id, latitude, longitude, capabilities_json, resources_json FROM shelters"
            )
        ]
        family = {
            "location": family_data["location"],
            "needs": family_data["needs"],
            "adults": family_data["adults"],
            "children": family_data["children"],
        }
        nearest = min(shelters, key=lambda shelter: distance(family, shelter))
        assert not nearest["capabilities"]["medical_staff"]
        assert "medical_staff" in compatibility_mismatches(family, nearest)

        stored_plan = json.loads(
            connection.execute(
                "SELECT plan_json FROM plans WHERE family_id = ? ORDER BY version DESC LIMIT 1",
                (DEMO_FAMILY_ID,),
            ).fetchone()[0]
        )
        assert stored_plan["shelter"] is not None
        assert stored_plan["shelter"]["id"] != nearest["id"]
        assert not any(
            alert["code"] == "shelter_needs_mismatch" for alert in stored_plan["alerts"]
        )
        assert stored_plan["placement_status"] == "confirmed"
