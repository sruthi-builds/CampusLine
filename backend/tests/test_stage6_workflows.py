"""Stage 6 tests: college verification admin & policies, localhost-free verify links,
notifications unread count, faculty RBAC & calendar, single-pass fest analytics,
coordinator invitations & limits, organizing teams, community forums, event conflicts & analytics.
"""

from __future__ import annotations

import hashlib
import hmac
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import College, CollegeDomain, Notification, StudentProfile, User
from app.models.stage2 import Club, ClubRole


@pytest.fixture()
def s6_env(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("EMAIL_BACKEND", "local_file")
    monkeypatch.setenv("PUBLIC_APP_URL", "http://localhost:8081")
    monkeypatch.setenv("LOCAL_STORAGE_DIR", str(tmp_path / "files"))
    monkeypatch.setenv("MAIL_OUTBOX_DIR", str(tmp_path / "mail"))
    monkeypatch.setenv("QR_SIGNING_SECRET", "test-qr-secret-key-32-bytes-minimum!!")
    monkeypatch.setenv("RAZORPAY_KEY_SECRET", "test-rzp-key-secret-32-bytes-min!!")
    monkeypatch.setenv("RAZORPAY_WEBHOOK_SECRET", "test-rzp-wh-secret-32-bytes-min!!")
    monkeypatch.setenv("EMAIL_PAYLOAD_ENCRYPTION_KEY", "B" * 43 + "=")

    from app.core.config import get_settings

    get_settings.cache_clear()
    eng = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool, future=True)
    Base.metadata.create_all(eng)
    Local = sessionmaker(bind=eng, future=True)

    def override_db():
        with Local() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    with Local() as db:
        c1 = College(name="Alpha U", slug="alpha-u", timezone="Asia/Kolkata")
        c2 = College(name="Beta U", slug="beta-u", timezone="Asia/Kolkata")
        db.add_all([c1, c2])
        db.flush()
        db.add(CollegeDomain(college_id=c1.id, domain="alphau.edu.in", is_active=True))
        db.add(CollegeDomain(college_id=c2.id, domain="betau.edu.in", is_active=True))
        pwd = hash_password("TestPass#2026")
        fac1 = User(college_id=c1.id, email="fac1@alphau.edu.in", password_hash=pwd, role="faculty_mgmt", status="active", name="Dr. One")
        fac2 = User(college_id=c1.id, email="fac2@alphau.edu.in", password_hash=pwd, role="faculty_mgmt", status="active", name="Dr. Two")
        s1 = User(college_id=c1.id, email="s1@alphau.edu.in", password_hash=pwd, role="student", status="active", name="Stu One")
        s2 = User(college_id=c1.id, email="s2@alphau.edu.in", password_hash=pwd, role="student", status="active", name="Stu Two")
        fac_b = User(college_id=c2.id, email="fac@betau.edu.in", password_hash=pwd, role="faculty_mgmt", status="active", name="Dr. Beta")
        founder = User(college_id=None, email="founder@campusline.app", password_hash=pwd, role="founder", status="active", name="Founder")
        db.add_all([fac1, fac2, s1, s2, fac_b, founder])
        db.flush()
        db.add(StudentProfile(user_id=s1.id, college_id=c1.id, reg_number="24CS001", batch="2024-2028", grad_year=2028, stream="CSE"))
        db.add(StudentProfile(user_id=s2.id, college_id=c1.id, reg_number="24CS002", batch="2024-2028", grad_year=2028, stream="CSE"))
        club = Club(college_id=c1.id, name="Code Club", slug="code-club", category="Tech", created_by_user_id=fac1.id)
        db.add(club)
        db.flush()
        db.add(ClubRole(college_id=c1.id, club_id=club.id, user_id=fac1.id, role="faculty_coordinator", permissions_json={}))
        db.commit()
        ids = {
            "c1_id": str(c1.id),
            "c2_id": str(c2.id),
            "club_id": str(club.id),
            "fac1_id": str(fac1.id),
            "fac2_id": str(fac2.id),
            "s1_id": str(s1.id),
            "s2_id": str(s2.id),
        }

    client = TestClient(app)

    def login(email: str) -> dict[str, str]:
        r = client.post("/api/v1/auth/login", json={"email": email, "password": "TestPass#2026"})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    try:
        yield client, Local, login, ids, tmp_path
    finally:
        app.dependency_overrides.clear()
        get_settings.cache_clear()


def test_college_admin_policy_and_deep_link_verification(s6_env):
    client, _Local, login, ids, tmp_path = s6_env
    fac1_h = login("fac1@alphau.edu.in")
    fac_b_h = login("fac@betau.edu.in")
    founder_h = login("founder@campusline.app")

    # 1. Faculty requests college admin -> founder approves
    req = client.post("/api/v1/college-admin/requests", headers=fac1_h, json={"reason": "Dean representative"})
    assert req.status_code == 201, req.text
    rid = req.json()["id"]
    dec = client.post(f"/api/v1/founder/college-admin-requests/{rid}/decision", headers=founder_h, json={"decision": "approved"})
    assert dec.status_code == 200 and dec.json()["is_college_admin"] is True

    # 2. Invalid regex rejected 422; valid policy saved
    bad = client.put("/api/v1/college-admin/policy", headers=fac1_h, json={"student_reg_regex": "[unclosed"})
    assert bad.status_code == 422
    ok = client.put(
        "/api/v1/college-admin/policy",
        headers=fac1_h,
        json={"student_id_prefix": "24", "student_reg_regex": r"^24[A-Z]{2}\d{3}$", "eligible_grad_year_min": 2025, "eligible_grad_year_max": 2030},
    )
    assert ok.status_code == 200, ok.text

    # 3. Registration enforces college policy & uses deep link instead of localhost!
    bad_reg = client.post(
        "/api/v1/auth/register/student",
        json={"name": "Bad Reg", "email": "new1@alphau.edu.in", "password": "Password#123", "reg_number": "99XX", "batch": "2024-2028", "grad_year": 2028, "stream": "CSE"},
    )
    assert bad_reg.status_code == 422

    good_reg = client.post(
        "/api/v1/auth/register/student",
        json={"name": "Good Reg", "email": "new2@alphau.edu.in", "password": "Password#123", "reg_number": "24CS999", "batch": "2024-2028", "grad_year": 2028, "stream": "CSE"},
    )
    assert good_reg.status_code == 202, good_reg.text
    assert good_reg.json()["uses_deep_link"] is True
    outbox_files = list((tmp_path / "mail").glob("*.json"))
    assert len(outbox_files) >= 1
    assert "campusline://verify-email?token=" in outbox_files[-1].read_text()
    assert "http://localhost" not in outbox_files[-1].read_text()

    # 4. Cross-college isolation: Beta U faculty cannot manage Alpha U college admin APIs
    assert client.get("/api/v1/college-admin/policy", headers=fac_b_h).status_code == 403

    # 5. Founder emergency verification suspension blocks college admin immediately
    susp = client.post(f"/api/v1/founder/colleges/{ids['c1_id']}/verification-suspended", headers=founder_h, json={"suspended": True, "reason": "Audit"})
    assert susp.status_code == 200 and susp.json()["verification_suspended"] is True
    assert client.get("/api/v1/college-admin/policy", headers=fac1_h).status_code == 403


def test_notifications_unread_count_and_faculty_rbac_and_calendar(s6_env):
    client, Local, login, ids, _tmp = s6_env
    fac1_h = login("fac1@alphau.edu.in")
    s1_h = login("s1@alphau.edu.in")
    now = datetime.now(UTC)

    # 1. Seed 2 unread notifications for faculty -> test unread-count, idempotent mark-read, read-all
    from uuid import UUID

    with Local() as db:
        n1 = Notification(college_id=UUID(ids["c1_id"]), user_id=UUID(ids["fac1_id"]), category="test", title="N1", body="B1")
        n2 = Notification(college_id=UUID(ids["c1_id"]), user_id=UUID(ids["fac1_id"]), category="test", title="N2", body="B2")
        db.add_all([n1, n2])
        db.commit()
        n1_id = str(n1.id)

    assert client.get("/api/v1/notifications/unread-count", headers=fac1_h).json()["unread_count"] == 2
    r1 = client.post(f"/api/v1/notifications/{n1_id}/read", headers=fac1_h).json()
    assert r1["unread_count"] == 1
    # Idempotent repeat read
    r1_dup = client.post(f"/api/v1/notifications/{n1_id}/read", headers=fac1_h).json()
    assert r1_dup["read_at"] == r1["read_at"] and r1_dup["unread_count"] == 1
    r_all = client.post("/api/v1/notifications/read-all", headers=fac1_h).json()
    assert r_all["unread_count"] == 0
    assert client.get("/api/v1/notifications/unread-count", headers=fac1_h).json()["unread_count"] == 0

    # 2. Faculty blocked from student-only DM endpoints
    assert client.get("/api/v1/social/dm", headers=fac1_h).status_code == 403
    assert client.post("/api/v1/social/dm", headers=fac1_h, json={"target_user_id": ids["s1_id"]}).status_code == 403

    # 3. Calendar returns events, fests & responsibilities for faculty
    client.post(
        "/api/v1/events",
        headers=fac1_h,
        json={
            "club_id": ids["club_id"],
            "title": "Cal Event",
            "venue": "Main Hall",
            "start_at": (now + timedelta(days=3)).isoformat(),
            "end_at": (now + timedelta(days=3, hours=2)).isoformat(),
            "capacity": 40,
            "is_published": True,
        },
    )
    client.post(
        "/api/v1/fests",
        headers=fac1_h,
        json={"name": "Spring Fest", "start_at": (now + timedelta(days=7)).isoformat(), "end_at": (now + timedelta(days=8)).isoformat(), "is_paid": False},
    )
    cal_col = client.get("/api/v1/calendar?scope=college", headers=fac1_h).json()
    assert {x["item_type"] for x in cal_col} >= {"event", "fest"}
    cal_resp = client.get("/api/v1/calendar?scope=responsibilities", headers=fac1_h).json()
    assert len(cal_resp) == 1 and cal_resp[0]["title"] == "Cal Event"
    # Student cannot register as faculty (already enforced)
    assert client.get("/api/v1/calendar?scope=fests", headers=s1_h).json()[0]["title"] == "Spring Fest"


def test_single_pass_fest_and_payment_analytics_and_event_conflicts(s6_env):
    client, _Local, login, ids, _tmp = s6_env
    fac1_h = login("fac1@alphau.edu.in")
    s1_h = login("s1@alphau.edu.in")
    now = datetime.now(UTC)

    # 1. Single-pass PAID fest creates exactly 1 pass; attempting a 2nd tier returns 409!
    fest = client.post(
        "/api/v1/fests",
        headers=fac1_h,
        json={
            "name": "OnePass Fest",
            "start_at": (now + timedelta(days=10)).isoformat(),
            "end_at": (now + timedelta(days=11)).isoformat(),
            "is_paid": True,
            "pass_price_paise": 25000,
            "pass_capacity": 100,
        },
    )
    assert fest.status_code == 201, fest.text
    fest_id = fest.json()["id"]
    pass_id = fest.json()["pass_id"]

    second_pass = client.post(
        f"/api/v1/fests/{fest_id}/passes",
        headers=fac1_h,
        json={"name": "VIP Gold Pass", "pass_type": "tier", "price_paise": 99000, "capacity": 20},
    )
    assert second_pass.status_code == 409

    # Student buys & confirms paid single pass -> fest analytics shows payer & amount
    purch = client.post(f"/api/v1/fests/passes/{pass_id}/purchase", headers=s1_h, json={"selected_event_ids": []}).json()
    oid = purch["payment_order"]["provider_order_id"]
    sig = hmac.new(b"test-rzp-key-secret-32-bytes-min!!", f"{oid}|pay_f1".encode(), hashlib.sha256).hexdigest()
    assert client.post("/api/v1/payments/fest-confirm", headers=s1_h, json={"provider_order_id": oid, "provider_payment_id": "pay_f1", "razorpay_signature": sig}).status_code == 200

    fa = client.get(f"/api/v1/fests/{fest_id}/analytics", headers=fac1_h).json()
    assert fa["confirmed_passes"] == 1
    assert fa["successful_payments"] == 1
    assert fa["amount_received_paise"] == 25000
    assert fa["transactions"][0]["payer_email"] == "s1@alphau.edu.in"

    # 2. Event conflict detection & analytics
    start = now + timedelta(days=4)
    end = start + timedelta(hours=3)
    ev = client.post(
        "/api/v1/events",
        headers=fac1_h,
        json={"club_id": ids["club_id"], "title": "Hack Night", "venue": "Auditorium", "start_at": start.isoformat(), "end_at": end.isoformat(), "capacity": 20, "is_published": True},
    ).json()
    conf = client.get(
        "/api/v1/events/check-conflicts",
        headers=fac1_h,
        params={"club_id": ids["club_id"], "venue": "Auditorium", "start_at": (start + timedelta(hours=1)).isoformat(), "end_at": (end + timedelta(hours=1)).isoformat()},
    ).json()
    assert conf["has_conflicts"] is True
    assert "same_venue" in conf["conflicts"][0]["reasons"]
    assert "same_club" in conf["conflicts"][0]["reasons"]

    client.post(f"/api/v1/events/{ev['id']}/register", headers=s1_h, json={"answers_json": {}})
    ea = client.get(f"/api/v1/events/{ev['id']}/analytics", headers=fac1_h).json()
    assert ea["total_applications"] == 1 and ea["confirmed_registrations"] == 1


def test_coordinator_invitations_teams_and_community_forums(s6_env):
    client, _Local, login, ids, _tmp = s6_env
    fac1_h = login("fac1@alphau.edu.in")
    s1_h = login("s1@alphau.edu.in")
    s2_h = login("s2@alphau.edu.in")

    # 1. Limits & invitation-based student coordinator appointment (not silent!)
    assert client.patch(f"/api/v1/manage/clubs/{ids['club_id']}/limits", headers=fac1_h, json={"max_student_coordinators": 1}).status_code == 200
    inv = client.post(f"/api/v1/manage/clubs/{ids['club_id']}/invitations", headers=fac1_h, json={"to_user_id": ids["s1_id"], "role": "student_coordinator"})
    assert inv.status_code == 201, inv.text
    inv_id = inv.json()["id"]

    # Before accepting, student 1 has NO coordinator role
    assert client.get("/api/v1/clubs/my/memberships", headers=s1_h).json() == []
    assert client.post(f"/api/v1/clubs/invitations/{inv_id}/respond", headers=s1_h, json={"decision": "accepted"}).status_code == 200
    assert any(m["role"] == "student_coordinator" for m in client.get("/api/v1/clubs/my/memberships", headers=s1_h).json())

    # Limit of 1 blocks inviting a second student coordinator
    over = client.post(f"/api/v1/manage/clubs/{ids['club_id']}/invitations", headers=fac1_h, json={"to_user_id": ids["s2_id"], "role": "student_coordinator"})
    assert over.status_code == 409

    # 2. Student coordinator provisions community forums -> CANNOT see faculty_coordinators forum!
    prov = client.post(f"/api/v1/clubs/{ids['club_id']}/forums/provision-community", headers=fac1_h).json()
    fac_forum_id = next(f["id"] for f in prov["forums"] if f["forum_type"] == "faculty_coordinators")
    stu_forums = client.get(f"/api/v1/forums?club_id={ids['club_id']}", headers=s1_h).json()
    assert not any(f["forum_type"] == "faculty_coordinators" for f in stu_forums)
    assert client.get(f"/api/v1/forums/{fac_forum_id}/messages", headers=s1_h).status_code == 404

    # 3. College-wide faculty forum strictly faculty-only
    assert client.get("/api/v1/forums/college-faculty", headers=s1_h).status_code == 403
    cf = client.get("/api/v1/forums/college-faculty", headers=fac1_h)
    assert cf.status_code == 200 and cf.json()["forum_type"] == "college_faculty"

    # 4. Student coordinator creates organizing team -> invites s2 -> accepts -> access granted -> revoked on removal!
    tm = client.post(f"/api/v1/clubs/{ids['club_id']}/teams", headers=s1_h, json={"name": "Technical"}).json()
    team_id = tm["id"]
    team_forum_id = tm["forum_id"]
    assert client.post(f"/api/v1/clubs/teams/{team_id}/invite", headers=s1_h, json={"user_id": ids["s2_id"]}).status_code == 201
    # Before accepting, s2 cannot read team forum
    assert client.get(f"/api/v1/forums/{team_forum_id}/messages", headers=s2_h).status_code == 404
    assert client.post(f"/api/v1/clubs/teams/{team_id}/respond", headers=s2_h, json={"decision": "accepted"}).status_code == 200
    assert client.get(f"/api/v1/forums/{team_forum_id}/messages", headers=s2_h).status_code == 200

    # Removing s2 immediately revokes team forum access!
    assert client.delete(f"/api/v1/clubs/teams/{team_id}/members/{ids['s2_id']}", headers=s1_h).status_code == 200
    assert client.get(f"/api/v1/forums/{team_forum_id}/messages", headers=s2_h).status_code == 404
