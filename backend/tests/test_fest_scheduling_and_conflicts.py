"""Tests for explicit fest schedule (start_at, end_at, reg_close_at), editing, deadline enforcement, and conflict detection."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient

from app.core.database import SessionLocal, set_rls_context
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import College, CollegeAdminAppointment, CollegeDomain, User
from app.models.stage2 import Club, ClubRole


def _login(client: TestClient, email: str) -> dict[str, str]:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": "FestTest#2026"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_fest_schedule_deadline_editing_and_conflict_detection():
    suffix = uuid.uuid4().hex[:6]
    pwd = hash_password("FestTest#2026")
    now = datetime.now(UTC)

    with SessionLocal() as db:
        set_rls_context(db, is_system=True)
        c = College(name="Fest Uni", slug=f"fest-{suffix}", timezone="Asia/Kolkata", is_active=True)
        db.add(c)
        db.flush()
        db.add(CollegeDomain(college_id=c.id, domain=f"f-{suffix}.edu", is_active=True, allowed_role="both"))
        adm = User(college_id=c.id, email=f"adm@{suffix}.edu", name="Admin", password_hash=pwd, role="college_admin", status="active", email_verified_at=now)
        fac = User(college_id=c.id, email=f"fac@{suffix}.edu", name="Fac", password_hash=pwd, role="faculty", status="active", email_verified_at=now)
        stu = User(college_id=c.id, email=f"stu@{suffix}.edu", name="Stu", password_hash=pwd, role="student", status="active", email_verified_at=now)
        db.add_all([adm, fac, stu])
        db.flush()
        db.add(CollegeAdminAppointment(college_id=c.id, user_id=adm.id, position="primary_college_admin", status="active", responded_at=now))
        club = Club(college_id=c.id, name="Tech Club", slug=f"tech-{suffix}", category="Tech", created_by_user_id=adm.id)
        db.add(club)
        db.flush()
        db.add(ClubRole(college_id=c.id, club_id=club.id, user_id=fac.id, role="faculty_coordinator", permissions_json={}))
        db.commit()
        club_id = str(club.id)
        adm_email, stu_email = adm.email, stu.email

    client = TestClient(app)
    adm_h = _login(client, adm_email)
    stu_h = _login(client, stu_email)

    s = now + timedelta(days=10)
    e = now + timedelta(days=12)
    dl = now + timedelta(days=9)

    # Reject end <= start and deadline > end
    assert client.post("/api/v1/fests", headers=adm_h, json={"name": "Bad Order", "start_at": e.isoformat(), "end_at": s.isoformat()}).status_code == 422
    assert client.post("/api/v1/fests", headers=adm_h, json={"name": "Bad Deadline", "start_at": s.isoformat(), "end_at": e.isoformat(), "reg_close_at": (e + timedelta(hours=1)).isoformat()}).status_code == 422

    # Valid fest creation with explicit schedule & deadline
    created = client.post(
        "/api/v1/fests",
        headers=adm_h,
        json={
            "name": "Winter Tech Fest",
            "description": "Three-day flagship fest",
            "start_at": s.isoformat(),
            "end_at": e.isoformat(),
            "reg_close_at": dl.isoformat(),
            "is_paid": False,
            "pass_capacity": 100,
            "is_published": True,
        },
    )
    assert created.status_code == 201, created.text
    fest_id = created.json()["id"]
    pass_id = created.json()["pass_id"]
    assert created.json()["reg_close_at"] is not None

    # List fests includes reg_close_at
    listed = next(f for f in client.get("/api/v1/fests", headers=adm_h).json() if f["id"] == fest_id)
    assert listed["reg_close_at"] is not None

    # Event conflict check detects overlapping fest
    ev_conf = client.get(
        "/api/v1/events/check-conflicts",
        headers=adm_h,
        params={
            "club_id": club_id,
            "venue": "Main Auditorium",
            "start_at": (s + timedelta(hours=2)).isoformat(),
            "end_at": (s + timedelta(hours=5)).isoformat(),
        },
    )
    assert ev_conf.status_code == 200, ev_conf.text
    assert ev_conf.json()["has_conflicts"] is True
    assert any("overlapping_fest" in c["reasons"] for c in ev_conf.json()["conflicts"])

    # Fest conflict check detects overlapping fest AND excludes itself
    f_conf = client.get(
        "/api/v1/fests/check-conflicts",
        headers=adm_h,
        params={"start_at": (s + timedelta(hours=2)).isoformat(), "end_at": (e - timedelta(hours=2)).isoformat()},
    )
    assert f_conf.status_code == 200 and f_conf.json()["has_conflicts"] is True
    f_self = client.get(
        "/api/v1/fests/check-conflicts",
        headers=adm_h,
        params={
            "start_at": (s + timedelta(hours=2)).isoformat(),
            "end_at": (e - timedelta(hours=2)).isoformat(),
            "exclude_fest_id": fest_id,
        },
    )
    assert f_self.status_code == 200 and f_self.json()["has_conflicts"] is False

    # Edit fest schedule to set a past deadline -> student pass purchase blocked (409)
    upd = client.patch(
        f"/api/v1/fests/{fest_id}",
        headers=adm_h,
        json={"reg_close_at": (now - timedelta(minutes=10)).isoformat()},
    )
    assert upd.status_code == 200, upd.text
    blocked = client.post(f"/api/v1/fests/passes/{pass_id}/purchase", headers=stu_h, json={"selected_event_ids": []})
    assert blocked.status_code == 409
    assert "deadline" in blocked.json()["detail"].lower()

    # Clear deadline -> student pass purchase works again
    clr = client.patch(f"/api/v1/fests/{fest_id}", headers=adm_h, json={"clear_reg_close_at": True})
    assert clr.status_code == 200 and clr.json()["reg_close_at"] is None
    assert client.post(f"/api/v1/fests/passes/{pass_id}/purchase", headers=stu_h, json={"selected_event_ids": []}).status_code == 201
