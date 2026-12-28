"""Isolated PostgreSQL tests for the complete Student Club Head event-creation & management flow."""

from __future__ import annotations

import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.database import set_rls_context
from app.core.rate_limit import clear_rate_limits
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import College, User
from app.models.stage2 import Club, ClubRole, ClubTeam, ClubTeamMember

pytestmark = pytest.mark.skipif(
    not os.environ.get("TEST_DATABASE_MIGRATION_URL"),
    reason="TEST_DATABASE_MIGRATION_URL not set",
)


def _login(client: TestClient, email: str, password: str) -> dict[str, str]:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, f"Login failed for {email}: {r.text}"
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_student_club_head_event_creation_management_and_guards():
    mig_url = os.environ["TEST_DATABASE_MIGRATION_URL"]
    eng = create_engine(mig_url, future=True)
    Session = sessionmaker(bind=eng, future=True)
    pw = "HeadPass!2345"
    tag = uuid.uuid4().hex[:6]

    with Session() as db:
        set_rls_context(db, is_system=True)
        col = College(slug=f"ch-{tag}", name="ClubHead Test College", timezone="Asia/Kolkata", is_active=True)
        db.add(col)
        db.flush()

        def mk(email: str, name: str, role: str, is_adm: bool = False) -> User:
            u = User(
                college_id=col.id,
                email=email,
                name=name,
                password_hash=hash_password(pw),
                role=role,
                status="active",
                is_college_admin=is_adm,
                email_verified_at=datetime.now(UTC),
            )
            db.add(u)
            db.flush()
            return u

        fac = mk(f"fac-{tag}@test.edu", "Coord Fac", "faculty")
        head = mk(f"head-{tag}@test.edu", "Student Head", "student")
        vm = mk(f"vm-{tag}@test.edu", "Vertical Member", "student")
        stu = mk(f"stu-{tag}@test.edu", "Ordinary Student", "student")

        club_a = Club(
            college_id=col.id,
            name="Club Alpha",
            slug=f"alpha-{tag}",
            category="Technical",
            is_active=True,
            created_by_user_id=fac.id,
        )
        club_b = Club(
            college_id=col.id,
            name="Club Beta",
            slug=f"beta-{tag}",
            category="Cultural",
            is_active=True,
            created_by_user_id=fac.id,
        )
        db.add_all([club_a, club_b])
        db.flush()

        head_role = ClubRole(college_id=col.id, club_id=club_a.id, user_id=head.id, role="club_head", permissions_json={}, appointed_by_user_id=fac.id)
        db.add(ClubRole(college_id=col.id, club_id=club_a.id, user_id=fac.id, role="faculty_coordinator", permissions_json={}, appointed_by_user_id=fac.id))
        db.add(head_role)
        db.add(ClubRole(college_id=col.id, club_id=club_b.id, user_id=fac.id, role="faculty_coordinator", permissions_json={}, appointed_by_user_id=fac.id))

        team = ClubTeam(college_id=col.id, club_id=club_a.id, name="Events Vertical", created_by_user_id=head.id)
        db.add(team)
        db.flush()
        db.add(
            ClubTeamMember(
                team_id=team.id,
                user_id=vm.id,
                college_id=col.id,
                status="accepted",
                position="vertical_member",
                permissions_json={},
                invited_by_user_id=head.id,
                responded_at=datetime.now(UTC),
            )
        )
        db.commit()

        ids = {
            "club_a": str(club_a.id),
            "club_b": str(club_b.id),
            "head_email": head.email,
            "fac_email": fac.email,
            "vm_email": vm.email,
            "vm_id": str(vm.id),
            "stu_email": stu.email,
            "head_id": str(head.id),
            "head_role_id": str(head_role.id),
        }

    client = TestClient(app)
    clear_rate_limits()
    try:
        fac_h = _login(client, ids["fac_email"], pw)
        head_h = _login(client, ids["head_email"], pw)
        vm_h = _login(client, ids["vm_email"], pw)
        stu_h = _login(client, ids["stu_email"], pw)

        now = datetime.now(UTC)
        start = now + timedelta(days=5)
        end = start + timedelta(hours=3)
        reg_close = start - timedelta(hours=2)

        # 1. Club Head CANNOT create college-wide fest or college-wide event category
        assert (
            client.post(
                "/api/v1/fests",
                headers=head_h,
                json={"name": "Fake Fest", "start_at": start.isoformat(), "end_at": (end + timedelta(days=1)).isoformat()},
            ).status_code
            == 403
        )
        assert (
            client.post(
                "/api/v1/events",
                headers=head_h,
                json={
                    "club_id": ids["club_a"],
                    "title": "College Wide Takeover",
                    "category": "college_wide",
                    "venue": "Main Ground",
                    "start_at": start.isoformat(),
                    "end_at": end.isoformat(),
                    "capacity": 100,
                },
            ).status_code
            == 403
        )

        # 2. Club Head CANNOT create events for unrelated Club Beta
        assert (
            client.post(
                "/api/v1/events",
                headers=head_h,
                json={
                    "club_id": ids["club_b"],
                    "title": "Unauthorized Beta Event",
                    "category": "Workshop",
                    "venue": "Hall B",
                    "start_at": start.isoformat(),
                    "end_at": end.isoformat(),
                    "capacity": 30,
                },
            ).status_code
            == 403
        )

        # 3. Club Head CANNOT attach event under another club's parent event
        beta_ev = client.post(
            "/api/v1/events",
            headers=fac_h,
            json={
                "club_id": ids["club_b"],
                "title": "Beta Main",
                "category": "Cultural",
                "venue": "Hall B",
                "start_at": (start + timedelta(days=2)).isoformat(),
                "end_at": (end + timedelta(days=2)).isoformat(),
                "capacity": 50,
            },
        )
        assert beta_ev.status_code == 201, beta_ev.text
        assert (
            client.post(
                "/api/v1/events",
                headers=head_h,
                json={
                    "club_id": ids["club_a"],
                    "parent_event_id": beta_ev.json()["id"],
                    "title": "Cross Club Attach",
                    "category": "Activity",
                    "venue": "Lab 1",
                    "start_at": start.isoformat(),
                    "end_at": end.isoformat(),
                    "capacity": 20,
                },
            ).status_code
            == 403
        )

        # 4. Invalid registration deadline (> end_at) rejected with 422
        assert (
            client.post(
                "/api/v1/events",
                headers=head_h,
                json={
                    "club_id": ids["club_a"],
                    "title": "Bad Deadline Event",
                    "category": "Workshop",
                    "venue": "Lab 1",
                    "start_at": start.isoformat(),
                    "end_at": end.isoformat(),
                    "reg_close_at": (end + timedelta(hours=1)).isoformat(),
                    "capacity": 25,
                },
            ).status_code
            == 422
        )

        # 5. Club Head creates draft activity/event with full fields
        created = client.post(
            "/api/v1/events",
            headers=head_h,
            json={
                "club_id": ids["club_a"],
                "title": "Arduino Build Sprint",
                "description": "Hands-on microcontroller workshop",
                "category": "Workshop",
                "venue": "Maker Lab",
                "delivery_mode": "offline",
                "eligibility_text": "Open to all SNUC students",
                "start_at": start.isoformat(),
                "end_at": end.isoformat(),
                "reg_close_at": reg_close.isoformat(),
                "capacity": 40,
                "price_paise": 0,
                "od_eligible": True,
                "waitlist_enabled": True,
                "is_published": False,
            },
        )
        assert created.status_code == 201, created.text
        ev_id = created.json()["id"]
        assert created.json()["is_published"] is False

        # Draft hidden from ordinary student discovery, visible to Club Head with include_drafts=true
        assert not any(e["id"] == ev_id for e in client.get("/api/v1/events", headers=stu_h).json())
        assert any(
            e["id"] == ev_id
            for e in client.get(f"/api/v1/events?club_id={ids['club_a']}&include_drafts=true", headers=head_h).json()
        )

        # 6. Club Head edits & publishes event; ordinary student registers and gets QR ticket
        upd = client.patch(
            f"/api/v1/events/{ev_id}",
            headers=head_h,
            json={
                "venue": "Innovation Hub",
                "capacity": 45,
                "eligibility_text": "1st-4th year SNUC students",
                "is_published": True,
            },
        )
        assert upd.status_code == 200, upd.text
        assert upd.json()["venue"] == "Innovation Hub"
        assert upd.json()["capacity"] == 45
        assert upd.json()["is_published"] is True

        # Student cannot convert to college_wide via PATCH either
        assert client.patch(f"/api/v1/events/{ev_id}", headers=head_h, json={"category": "fest"}).status_code == 403

        reg = client.post(f"/api/v1/events/{ev_id}/register", headers=stu_h, json={})
        assert reg.status_code == 201, reg.text
        qr_payload = reg.json()["qr_payload"]
        assert qr_payload.startswith("cl1.")

        # Club Head views analytics & registrations
        an = client.get(f"/api/v1/events/{ev_id}/analytics", headers=head_h).json()
        assert an["confirmed_registrations"] == 1
        assert an["capacity"] == 45
        regs = client.get(f"/api/v1/events/{ev_id}/registrations", headers=head_h).json()
        assert len(regs) == 1

        # 7. Club Head & Vertical Member CANNOT scan by default; Club Head assigns/revokes scanner duty
        assert client.post(f"/api/v1/events/{ev_id}/attendance/sessions", headers=head_h, json={"name": "Blocked"}).status_code == 403
        assert client.post(f"/api/v1/events/{ev_id}/attendance/sessions", headers=vm_h, json={"name": "Blocked"}).status_code == 403
        assign = client.post(f"/api/v1/events/{ev_id}/scanners", headers=head_h, json={"user_id": ids["vm_id"]})
        assert assign.status_code == 201, assign.text
        scanner_id = assign.json()["id"]

        sess = client.post(f"/api/v1/events/{ev_id}/attendance/sessions", headers=vm_h, json={"name": "Check-in Desk"})
        assert sess.status_code == 201, sess.text
        scan = client.post(
            f"/api/v1/events/{ev_id}/attendance/scan",
            headers=vm_h,
            json={"session_id": sess.json()["id"], "qr_payload": qr_payload},
        )
        assert scan.status_code == 201, scan.text
        assert (
            client.post(
                f"/api/v1/events/{ev_id}/attendance/scan",
                headers=vm_h,
                json={"session_id": sess.json()["id"], "qr_payload": qr_payload},
            ).status_code
            == 409
        )

        # Revoke scanner duty -> immediate 403
        assert client.delete(f"/api/v1/events/{ev_id}/scanners/{scanner_id}", headers=head_h).status_code == 200
        assert client.post(f"/api/v1/events/{ev_id}/attendance/sessions", headers=vm_h, json={"name": "After Revoke"}).status_code == 403

        # 8. Revoking Club Head role immediately blocks event management
        assert client.delete(f"/api/v1/manage/clubs/{ids['club_a']}/roles/{ids['head_role_id']}", headers=fac_h).status_code == 200
        assert client.patch(f"/api/v1/events/{ev_id}", headers=head_h, json={"venue": "Hijack"}).status_code == 403
        assert client.get(f"/api/v1/events/{ev_id}/registrations", headers=head_h).status_code == 403
    finally:
        clear_rate_limits()
        eng.dispose()
