"""Tests for unified role architecture, single College Admin DB/API invariant,
explicit event-level QR scanner duties, live responsibilities API, and cross-portal sync hub.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.database import SessionLocal, set_rls_context
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import College, CollegeAdminAppointment, CollegeDomain, User
from app.models.stage2 import Club, ClubRole, ClubTeam, ClubTeamMember
from app.models.stage3 import Event, EventScanner
from app.services.audit import write_audit


def _login(client: TestClient, email: str) -> dict[str, str]:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": "StrongTest#2026"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_unified_roles_event_scanners_single_admin_and_sync():
    suffix = uuid.uuid4().hex[:6]
    pwd = hash_password("StrongTest#2026")
    now = datetime.now(UTC)

    with SessionLocal() as db:
        set_rls_context(db, is_system=True)
        c1 = College(name="Sync Uni A", slug=f"sync-a-{suffix}", timezone="Asia/Kolkata", is_active=True)
        c2 = College(name="Sync Uni B", slug=f"sync-b-{suffix}", timezone="Asia/Kolkata", is_active=True)
        db.add_all([c1, c2])
        db.flush()
        db.add_all([
            CollegeDomain(college_id=c1.id, domain=f"a-{suffix}.edu", is_active=True, allowed_role="both"),
            CollegeDomain(college_id=c2.id, domain=f"b-{suffix}.edu", is_active=True, allowed_role="both"),
        ])
        admin = User(college_id=c1.id, email=f"adm@{suffix}.edu", name="Admin A", password_hash=pwd, role="college_admin", status="active", email_verified_at=now)
        coord = User(college_id=c1.id, email=f"coord@{suffix}.edu", name="Coord A", password_hash=pwd, role="faculty", status="active", email_verified_at=now)
        fac2 = User(college_id=c1.id, email=f"fac2@{suffix}.edu", name="Fac Two", password_hash=pwd, role="faculty", status="active", email_verified_at=now)
        head = User(college_id=c1.id, email=f"head@{suffix}.edu", name="Head Stu", password_hash=pwd, role="student", status="active", email_verified_at=now)
        vm = User(college_id=c1.id, email=f"vm@{suffix}.edu", name="Vert Mem", password_hash=pwd, role="student", status="active", email_verified_at=now)
        stu = User(college_id=c1.id, email=f"stu@{suffix}.edu", name="Reg Stu", password_hash=pwd, role="student", status="active", email_verified_at=now)
        other_stu = User(college_id=c2.id, email=f"other@{suffix}.edu", name="Other B", password_hash=pwd, role="student", status="active", email_verified_at=now)
        db.add_all([admin, coord, fac2, head, vm, stu, other_stu])
        db.flush()

        db.add(CollegeAdminAppointment(college_id=c1.id, user_id=admin.id, position="primary_college_admin", status="active", responded_at=now))
        club1 = Club(college_id=c1.id, name="Club One", slug=f"club1-{suffix}", category="Tech", created_by_user_id=admin.id)
        club2 = Club(college_id=c1.id, name="Club Two", slug=f"club2-{suffix}", category="Arts", created_by_user_id=admin.id)
        db.add_all([club1, club2])
        db.flush()

        db.add_all([
            ClubRole(college_id=c1.id, club_id=club1.id, user_id=coord.id, role="faculty_coordinator", permissions_json={}),
            ClubRole(college_id=c1.id, club_id=club1.id, user_id=head.id, role="club_head", permissions_json={}),
            ClubRole(college_id=c1.id, club_id=club1.id, user_id=vm.id, role="junior_core", permissions_json={}),
            ClubRole(college_id=c1.id, club_id=club2.id, user_id=vm.id, role="senior_core", permissions_json={"create_activity": True}),
        ])
        team = ClubTeam(college_id=c1.id, club_id=club1.id, name="Logistics", created_by_user_id=head.id)
        db.add(team)
        db.flush()
        db.add(ClubTeamMember(team_id=team.id, user_id=vm.id, college_id=c1.id, status="accepted", position="vertical_member", permissions_json={}, invited_by_user_id=head.id, responded_at=now))

        ev1 = Event(
            college_id=c1.id, club_id=club1.id, title="Target Event", venue="Hall A",
            start_at=now + timedelta(days=2), end_at=now + timedelta(days=2, hours=2),
            capacity=10, price_paise=0, is_published=True, od_eligible=True, created_by_user_id=coord.id,
        )
        ev2 = Event(
            college_id=c1.id, club_id=club1.id, title="Unassigned Event", venue="Hall B",
            start_at=now + timedelta(days=3), end_at=now + timedelta(days=3, hours=2),
            capacity=10, price_paise=0, is_published=True, od_eligible=True, created_by_user_id=coord.id,
        )
        db.add_all([ev1, ev2])
        db.commit()

        # 1. Database-level single active College Admin unique index enforcement
        set_rls_context(db, is_system=True)
        try:
            with db.begin_nested():
                db.add(CollegeAdminAppointment(college_id=c1.id, user_id=fac2.id, position="additional_college_admin", status="active", responded_at=now))
                db.flush()
            raise AssertionError("Expected IntegrityError for second active college_admin_appointments row")
        except IntegrityError:
            pass
        set_rls_context(db, is_system=True)

        ids = {
            "c1": c1.id, "c2": c2.id, "club1": club1.id, "club2": club2.id,
            "ev1": ev1.id, "ev2": ev2.id, "vm": vm.id, "admin": admin.id, "stu": stu.id,
            "fac2": fac2.id, "other_stu": other_stu.id,
            "adm_email": admin.email, "coord_email": coord.email,
            "head_email": head.email, "vm_email": vm.email,
            "stu_email": stu.email, "other_email": other_stu.email,
        }

    # 2. PostgreSQL RLS ENABLE + FORCE on event_scanners & cross-college isolation
    with SessionLocal() as db:
        set_rls_context(db, is_system=True)
        flags = db.execute(text("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'event_scanners'")).one()
        assert flags == (True, True)

    client = TestClient(app)
    adm_h = _login(client, ids["adm_email"])
    coord_h = _login(client, ids["coord_email"])
    head_h = _login(client, ids["head_email"])
    vm_h = _login(client, ids["vm_email"])
    stu_h = _login(client, ids["stu_email"])
    other_h = _login(client, ids["other_email"])
    vm_tok = vm_h["Authorization"].split()[1]
    other_tok = other_h["Authorization"].split()[1]

    # 3. API-level single admin policy
    assert client.post("/api/v1/college-admin/admins", headers=adm_h, json={"user_id": str(ids["fac2"])}).status_code == 409

    # 4. Student holds multiple simultaneous club roles across club1 & club2; primary role stays 'student'
    r_vm = client.get("/api/v1/auth/me/responsibilities", headers=vm_h).json()
    assert r_vm["primary_role"] == "student"
    assert len(r_vm["club_roles"]) == 2
    by_club = {r["club_id"]: r for r in r_vm["club_roles"]}
    assert "create_activity" not in by_club[str(ids["club1"])]["effective_capabilities"]
    assert "create_activity" in by_club[str(ids["club2"])]["effective_capabilities"]
    # Vertical member does NOT automatically gain QR scanning access!
    assert r_vm["can_scan_any_events"] is False
    assert r_vm["event_scanner_duties"] == []
    assert client.get("/api/v1/events/my-scannable", headers=vm_h).json() == []
    assert client.post(f"/api/v1/events/{ids['ev1']}/attendance/sessions", headers=vm_h, json={"name": "Nope"}).status_code == 403

    # 5. College Admin cannot assign themselves or scan QR codes
    assert client.post(f"/api/v1/events/{ids['ev1']}/scanners", headers=coord_h, json={"user_id": str(ids["admin"])}).status_code == 409
    assert client.post(f"/api/v1/events/{ids['ev1']}/scanners", headers=adm_h, json={"user_id": str(ids["vm"])}).status_code == 403

    # 6. Club Head explicitly assigns vertical member QR duty on ev1 ONLY
    assign = client.post(f"/api/v1/events/{ids['ev1']}/scanners", headers=head_h, json={"user_id": str(ids["vm"])})
    assert assign.status_code == 201, assign.text
    scanner_id = assign.json()["id"]

    # Cross-college user cannot read event scanners under RLS
    assert client.get(f"/api/v1/events/{ids['ev1']}/scanners", headers=other_h).status_code == 404

    # Responsibilities & my-scannable immediately reflect ONLY ev1
    r_vm2 = client.get("/api/v1/auth/me/responsibilities", headers=vm_h).json()
    assert r_vm2["can_scan_any_events"] is True
    assert [d["event_id"] for d in r_vm2["event_scanner_duties"]] == [str(ids["ev1"])]
    assert [e["id"] for e in client.get("/api/v1/events/my-scannable", headers=vm_h).json()] == [str(ids["ev1"])]

    # Student registers -> receives unique QR ticket -> vm scans ev1 -> duplicate rejected -> wallet updated!
    reg = client.post(f"/api/v1/events/{ids['ev1']}/register", headers=stu_h, json={})
    assert reg.status_code == 201, reg.text
    ticket = next(t for t in client.get("/api/v1/wallet/tickets", headers=stu_h).json() if t["event_id"] == str(ids["ev1"]))
    sess = client.post(f"/api/v1/events/{ids['ev1']}/attendance/sessions", headers=vm_h, json={"name": "Door A"})
    assert sess.status_code == 201, sess.text
    sess_id = sess.json()["id"]
    # Still BLOCKED on unassigned ev2!
    assert client.post(f"/api/v1/events/{ids['ev2']}/attendance/sessions", headers=vm_h, json={"name": "Blocked"}).status_code == 403

    scan_ok = client.post(f"/api/v1/events/{ids['ev1']}/attendance/scan", headers=vm_h, json={"session_id": sess_id, "qr_payload": ticket["qr_payload"]})
    assert scan_ok.status_code == 201, scan_ok.text
    assert client.post(f"/api/v1/events/{ids['ev1']}/attendance/scan", headers=vm_h, json={"session_id": sess_id, "qr_payload": ticket["qr_payload"]}).status_code == 409

    # Wallet immediately reflects attended + OD marked
    ticket_after = next(t for t in client.get("/api/v1/wallet/tickets", headers=stu_h).json() if t["event_id"] == str(ids["ev1"]))
    assert ticket_after["attended"] is True
    assert ticket_after["od_marked"] is True
    assert ticket_after["ticket_state"] == "used"

    # Revoke scanner duty -> IMMEDIATELY loses access
    assert client.delete(f"/api/v1/events/{ids['ev1']}/scanners/{scanner_id}", headers=coord_h).status_code == 200
    assert client.post(f"/api/v1/events/{ids['ev1']}/attendance/sessions", headers=vm_h, json={"name": "After Revoke"}).status_code == 403
    assert client.get("/api/v1/auth/me/responsibilities", headers=vm_h).json()["can_scan_any_events"] is False

    # 7. Cross-portal Sync WebSocket: ready frame, post-commit invalidation, rolled-back silence, college isolation
    with client.websocket_connect(f"/api/v1/ws/sync?token={vm_tok}") as ws_a, client.websocket_connect(f"/api/v1/ws/sync?token={other_tok}") as ws_b:
        assert ws_a.receive_json() == {"type": "ready"}
        assert ws_b.receive_json() == {"type": "ready"}
        # Rolled-back audit MUST NOT emit anything
        with SessionLocal() as db:
            set_rls_context(db, is_system=True)
            write_audit(db, action="event.rollback_test", entity_type="event", college_id=ids["c1"])
            db.rollback()
        # Committed audit emits ONLY minimal invalidation hint to college A (never B)
        with SessionLocal() as db:
            set_rls_context(db, is_system=True)
            write_audit(db, action="event.updated", entity_type="event", college_id=ids["c1"])
            db.commit()
        msg = ws_a.receive_json()
        assert msg["type"] == "sync"
        assert "events" in msg["domains"]
        assert "wallet" in msg["domains"]
        # Ensure ws_b is clean (ping/pong only, no leaked college A event)
        ws_b.send_text("ping")
        assert ws_b.receive_text() == "pong"

    # Clean up EventScanner RLS sanity
    with SessionLocal() as db:
        set_rls_context(db, college_id=ids["c2"], current_user_id=ids["other_stu"], current_user_role="student")
        assert db.query(EventScanner).filter(EventScanner.event_id == ids["ev1"]).count() == 0
