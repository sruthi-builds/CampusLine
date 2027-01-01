"""Regression tests covering all 7 backend fixes:
1. Registration deadline validation (events & fests, UTC/timezone comparisons).
2. Content moderation (abusive words, obfuscation, harmless-word safety, end-to-end persistence).
3. Completed event/fest filtering (upcoming, ongoing multi-day, completed, historical views).
4. `view_private` capability (college_admin allowed on registration sheets/exports; others isolated).
5. Personal calendar CRUD & strict owner isolation + scope=personal merge.
6. Club creation & faculty approval workflow (required coordinator, pending_approval, accept/reject/expire).
7. Dedicated strictly faculty/advisor-only club forum (`faculty_advisors`).
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import get_settings
from app.core.database import Base, get_db
from app.core.rate_limit import clear_rate_limits
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import College, CollegeDomain, User
from app.models.stage2 import Club, ClubRoleInvitation
from app.models.stage3 import Event
from app.models.stage4 import Fest, Forum
from app.services.content_moderation import moderate_str


@pytest.fixture()
def env(monkeypatch):
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("JWT_SECRET", "test-secret-key-at-least-32-bytes-long-ok")
    monkeypatch.setenv("AUTH_RATE_LIMIT_PER_MIN", "200")
    get_settings.cache_clear()
    clear_rate_limits()

    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(engine)
    SL = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)

    def override_db():
        db = SL()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    now = datetime.now(UTC)
    pw = hash_password("Pass#12345")

    with SL() as db:
        col = College(name="SNU Chennai", slug="snuc", timezone="Asia/Kolkata", city="Chennai")
        db.add(col)
        db.flush()
        db.add(CollegeDomain(college_id=col.id, domain="snuc.edu.in", is_active=True))

        founder = User(college_id=None, email="founder@campusline.app", password_hash=pw, role="founder", status="active", name="Founder", email_verified_at=now)
        admin = User(college_id=col.id, email="admin@snuc.edu.in", password_hash=pw, role="college_admin", status="active", name="Admin", email_verified_at=now, is_college_admin=True)
        fac_coord = User(college_id=col.id, email="coord@snuc.edu.in", password_hash=pw, role="faculty", status="active", name="Coord Faculty", email_verified_at=now)
        fac_adv = User(college_id=col.id, email="advisor@snuc.edu.in", password_hash=pw, role="faculty", status="active", name="Advisor Faculty", email_verified_at=now)
        fac_other = User(college_id=col.id, email="other@snuc.edu.in", password_hash=pw, role="faculty", status="active", name="Other Faculty", email_verified_at=now)
        stu1 = User(college_id=col.id, email="s1@snuc.edu.in", password_hash=pw, role="student", status="active", name="Student One", email_verified_at=now)
        stu2 = User(college_id=col.id, email="s2@snuc.edu.in", password_hash=pw, role="student", status="active", name="Student Two", email_verified_at=now)
        db.add_all([founder, admin, fac_coord, fac_adv, fac_other, stu1, stu2])
        db.commit()
        ids = {
            "college_id": str(col.id),
            "founder": str(founder.id),
            "admin": str(admin.id),
            "fac_coord": str(fac_coord.id),
            "fac_adv": str(fac_adv.id),
            "fac_other": str(fac_other.id),
            "stu1": str(stu1.id),
            "stu2": str(stu2.id),
        }

    client = TestClient(app)

    def login(email: str) -> dict[str, str]:
        r = client.post("/api/v1/auth/login", json={"email": email, "password": "Pass#12345"})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    headers = {
        "founder": login("founder@campusline.app"),
        "admin": login("admin@snuc.edu.in"),
        "fac_coord": login("coord@snuc.edu.in"),
        "fac_adv": login("advisor@snuc.edu.in"),
        "fac_other": login("other@snuc.edu.in"),
        "stu1": login("s1@snuc.edu.in"),
        "stu2": login("s2@snuc.edu.in"),
    }

    yield client, SL, ids, headers

    clear_rate_limits()
    app.dependency_overrides.clear()
    engine.dispose()
    get_settings.cache_clear()


def _create_approved_club(client, headers, ids, name="Robotics Club"):
    r = client.post(
        "/api/v1/manage/clubs",
        headers=headers["admin"],
        json={
            "name": name,
            "category": "Technical",
            "description": "A classic robotics club for innovators.",
            "faculty_coordinator_ids": [ids["fac_coord"]],
            "faculty_advisor_ids": [ids["fac_adv"]],
        },
    )
    assert r.status_code == 201, r.text
    club = r.json()
    assert club["approval_status"] == "pending_approval"
    assert club["is_active"] is False

    # Accept both proposed faculty invites
    for key in ("fac_coord", "fac_adv"):
        invs = client.get("/api/v1/clubs/my/invitations", headers=headers[key]).json()
        pending = [i for i in invs if i["club_id"] == club["id"] and i["status"] == "pending"]
        assert len(pending) == 1
        resp = client.post(
            f"/api/v1/clubs/invitations/{pending[0]['id']}/respond",
            headers=headers[key],
            json={"decision": "accepted"},
        )
        assert resp.status_code == 200, resp.text
    return club["id"]


def test_content_moderation_unit():
    # Abusive words, mixed casing, obfuscation, repeated letters
    assert moderate_str("what the fuck!") == "what the ****!"
    assert moderate_str("Total BullShit.") == "Total ********."
    assert moderate_str("f.u.c.k you") == "******* you"
    assert moderate_str("Stop being a b!tch, sh1t head") == "Stop being a *****, **** head"
    assert moderate_str("fuuuuck this") == "******* this"
    assert moderate_str("chutiya behaviour") == "******* behaviour"

    # Harmless words MUST remain untouched
    harmless = "A classic analytics assumption in the basement class button cocktail assassin session."
    assert moderate_str(harmless) == harmless


def test_issue1_registration_deadline_validation(env):
    client, _SL, ids, h = env
    club_id = _create_approved_club(client, h, ids)
    now = datetime.now(UTC)
    start = now + timedelta(days=3)
    end = start + timedelta(hours=2)

    # Event reg_close_at > end_at -> 422
    bad_ev = client.post(
        "/api/v1/events",
        headers=h["admin"],
        json={
            "club_id": club_id,
            "title": "Bad Deadline Event",
            "venue": "Hall A",
            "start_at": start.isoformat(),
            "end_at": end.isoformat(),
            "reg_close_at": (end + timedelta(minutes=1)).isoformat(),
            "capacity": 20,
        },
    )
    assert bad_ev.status_code == 422

    # Timezone comparison: +05:30 representing a LATER UTC instant than end_at -> 422
    end_utc = end.replace(microsecond=0)
    later_ist = (end_utc + timedelta(minutes=10)).astimezone(UTC)
    later_ist_str = (later_ist + timedelta(hours=5, minutes=30)).strftime("%Y-%m-%dT%H:%M:%S+05:30")
    bad_tz = client.post(
        "/api/v1/events",
        headers=h["admin"],
        json={
            "club_id": club_id,
            "title": "Bad TZ Event",
            "venue": "Hall B",
            "start_at": start.isoformat(),
            "end_at": end_utc.isoformat(),
            "reg_close_at": later_ist_str,
            "capacity": 20,
        },
    )
    assert bad_tz.status_code == 422

    # reg_open_at > end_at -> 422
    bad_open = client.post(
        "/api/v1/events",
        headers=h["admin"],
        json={
            "club_id": club_id,
            "title": "Bad Open Event",
            "venue": "Hall C",
            "start_at": start.isoformat(),
            "end_at": end.isoformat(),
            "reg_open_at": (end + timedelta(hours=1)).isoformat(),
            "capacity": 20,
        },
    )
    assert bad_open.status_code == 422

    # Valid event (reg_close_at == end_at) -> 201
    ok_ev = client.post(
        "/api/v1/events",
        headers=h["admin"],
        json={
            "club_id": club_id,
            "title": "Valid Event",
            "venue": "Hall D",
            "start_at": start.isoformat(),
            "end_at": end_utc.isoformat(),
            "reg_close_at": end_utc.isoformat(),
            "capacity": 20,
        },
    )
    assert ok_ev.status_code == 201, ok_ev.text
    ev_id = ok_ev.json()["id"]

    # Update event with reg_close_at > end_at -> 422
    bad_patch = client.patch(
        f"/api/v1/events/{ev_id}",
        headers=h["admin"],
        json={"reg_close_at": (end_utc + timedelta(hours=2)).isoformat()},
    )
    assert bad_patch.status_code == 422

    # Fest reg_close_at > end_at -> 422 on create & update
    f_start = now + timedelta(days=10)
    f_end = f_start + timedelta(days=2)
    bad_fest = client.post(
        "/api/v1/fests",
        headers=h["admin"],
        json={
            "name": "Bad Fest",
            "start_at": f_start.isoformat(),
            "end_at": f_end.isoformat(),
            "reg_close_at": (f_end + timedelta(days=1)).isoformat(),
            "is_paid": False,
            "pass_price_paise": 0,
            "pass_capacity": 50,
            "is_published": True,
        },
    )
    assert bad_fest.status_code == 422

    ok_fest = client.post(
        "/api/v1/fests",
        headers=h["admin"],
        json={
            "name": "Good Fest",
            "start_at": f_start.isoformat(),
            "end_at": f_end.isoformat(),
            "reg_close_at": f_end.isoformat(),
            "is_paid": False,
            "pass_price_paise": 0,
            "pass_capacity": 50,
            "is_published": True,
        },
    )
    assert ok_fest.status_code == 201, ok_fest.text
    bad_fest_patch = client.patch(
        f"/api/v1/fests/{ok_fest.json()['id']}",
        headers=h["admin"],
        json={"reg_close_at": (f_end + timedelta(hours=1)).isoformat()},
    )
    assert bad_fest_patch.status_code == 422


def test_issue2_moderation_end_to_end(env):
    client, _SL, ids, h = env
    club_id = _create_approved_club(client, h, ids)

    # DM request initial message moderated
    dm_req = client.post(
        "/api/v1/dm/requests",
        headers=h["stu1"],
        json={"recipient_user_id": ids["stu2"], "initial_message": "Hey, don't be a bastard!"},
    )
    assert dm_req.status_code == 201, dm_req.text
    assert dm_req.json()["initial_message"] == "Hey, don't be a *******!"

    # Accept DM & send moderated message
    acc = client.post(
        f"/api/v1/dm/requests/{dm_req.json()['id']}/respond",
        headers=h["stu2"],
        json={"decision": "accepted"},
    )
    assert acc.status_code == 200
    tid = acc.json()["thread_id"]
    msg = client.post(
        f"/api/v1/dm/threads/{tid}/messages",
        headers=h["stu1"],
        json={"body": "This is bullshit, classic assumption though."},
    )
    assert msg.status_code == 201, msg.text
    assert msg.json()["body"] == "This is ********, classic assumption though."

    # Forum post & event description moderated
    f_list = client.get(f"/api/v1/forums?club_id={club_id}", headers=h["stu1"]).json()
    open_fid = f_list[0]["id"]
    client.post(f"/api/v1/forums/{open_fid}/join", headers=h["stu1"])
    fp = client.post(
        f"/api/v1/forums/{open_fid}/messages",
        headers=h["stu1"],
        json={"body": "Total FuCk move"},
    )
    assert fp.status_code == 201, fp.text
    assert fp.json()["body"] == "Total **** move"

    now = datetime.now(UTC)
    ev = client.post(
        "/api/v1/events",
        headers=h["admin"],
        json={
            "club_id": club_id,
            "title": "Workshop",
            "description": "No shitty slides here.",
            "venue": "Lab 1",
            "start_at": (now + timedelta(days=2)).isoformat(),
            "end_at": (now + timedelta(days=2, hours=2)).isoformat(),
            "capacity": 30,
        },
    )
    assert ev.status_code == 201
    assert ev.json()["description"] == "No ****** slides here."


def test_issue3_completed_events_and_fests_hidden(env):
    client, SL, ids, h = env
    club_id = _create_approved_club(client, h, ids)
    now = datetime.now(UTC)

    with SL() as db:
        from uuid import UUID

        cid = UUID(ids["college_id"])
        clid = UUID(club_id)
        uid = UUID(ids["admin"])
        ev_past = Event(college_id=cid, club_id=clid, title="Past Event", venue="V1", start_at=now - timedelta(days=5), end_at=now - timedelta(days=4), capacity=10, is_published=True, created_by_user_id=uid)
        ev_live = Event(college_id=cid, club_id=clid, title="Ongoing Multi-Day", venue="V2", start_at=now - timedelta(hours=12), end_at=now + timedelta(days=1), capacity=10, is_published=True, created_by_user_id=uid)
        ev_next = Event(college_id=cid, club_id=clid, title="Upcoming Event", venue="V3", start_at=now + timedelta(days=3), end_at=now + timedelta(days=3, hours=2), capacity=10, is_published=True, created_by_user_id=uid)
        f_past = Fest(college_id=cid, name="Past Fest", start_at=now - timedelta(days=10), end_at=now - timedelta(days=8), is_published=True, created_by_user_id=uid)
        f_live = Fest(college_id=cid, name="Live Fest", start_at=now - timedelta(days=1), end_at=now + timedelta(days=1), is_published=True, created_by_user_id=uid)
        db.add_all([ev_past, ev_live, ev_next, f_past, f_live])
        db.commit()
        past_ev_id = str(ev_past.id)

    # Default discovery hides completed event & fest, keeps ongoing & upcoming
    active_events = [e["title"] for e in client.get("/api/v1/events", headers=h["stu1"]).json()]
    assert "Past Event" not in active_events
    assert "Ongoing Multi-Day" in active_events
    assert "Upcoming Event" in active_events

    # Historical query & direct detail & admin overview preserve completed records
    all_events = [e["title"] for e in client.get("/api/v1/events?include_completed=true", headers=h["stu1"]).json()]
    assert "Past Event" in all_events
    assert client.get(f"/api/v1/events/{past_ev_id}", headers=h["stu1"]).status_code == 200
    assert client.post(f"/api/v1/events/{past_ev_id}/register", headers=h["stu1"], json={}).status_code == 409
    admin_ov = [e["title"] for e in client.get("/api/v1/events/admin/overview", headers=h["admin"]).json()]
    assert "Past Event" in admin_ov

    active_fests = [f["name"] for f in client.get("/api/v1/fests", headers=h["stu1"]).json()]
    assert "Past Fest" not in active_fests
    assert "Live Fest" in active_fests
    all_fests = [f["name"] for f in client.get("/api/v1/fests?include_completed=true", headers=h["admin"]).json()]
    assert "Past Fest" in all_fests


def test_issue4_view_private_permissions(env):
    client, _SL, ids, h = env
    club_id = _create_approved_club(client, h, ids)
    now = datetime.now(UTC)
    ev = client.post(
        "/api/v1/events",
        headers=h["admin"],
        json={
            "club_id": club_id,
            "title": "Private Sheet Event",
            "venue": "Auditorium",
            "start_at": (now + timedelta(days=2)).isoformat(),
            "end_at": (now + timedelta(days=2, hours=2)).isoformat(),
            "capacity": 30,
        },
    ).json()
    ev_id = ev["id"]

    for ep in (
        f"/api/v1/events/{ev_id}/registrations",
        f"/api/v1/events/{ev_id}/sheet/versions",
        f"/api/v1/events/{ev_id}/registrations/export",
        f"/api/v1/events/{ev_id}/registrations/export.xlsx",
        f"/api/v1/events/{ev_id}/od/export",
    ):
        assert client.get(ep, headers=h["admin"]).status_code == 200, ep
        assert client.get(ep, headers=h["fac_coord"]).status_code == 200, ep
        assert client.get(ep, headers=h["fac_adv"]).status_code == 200, ep
        # Unauthorized roles remain strictly blocked
        assert client.get(ep, headers=h["stu1"]).status_code == 403, ep
        assert client.get(ep, headers=h["fac_other"]).status_code == 403, ep
        assert client.get(ep, headers=h["founder"]).status_code == 403, ep


def test_issue5_personal_calendar_crud_and_isolation(env):
    client, _SL, _ids, h = env
    now = datetime.now(UTC)
    start = now + timedelta(days=1)
    end = start + timedelta(hours=1)

    # Invalid end < start -> 422
    assert client.post(
        "/api/v1/calendar/personal",
        headers=h["stu1"],
        json={"title": "Bad", "start_at": end.isoformat(), "end_at": start.isoformat()},
    ).status_code == 422

    created = client.post(
        "/api/v1/calendar/personal",
        headers=h["stu1"],
        json={
            "title": "Study Session",
            "description": "No bullshit distractions",
            "location": "Library",
            "start_at": start.isoformat(),
            "end_at": end.isoformat(),
        },
    )
    assert created.status_code == 201, created.text
    eid = created.json()["id"]
    assert created.json()["item_type"] == "personal_entry"
    assert created.json()["description"] == "No ******** distractions"

    # Owner sees entry in both /calendar/personal and /calendar?scope=personal
    assert len(client.get("/api/v1/calendar/personal", headers=h["stu1"]).json()) == 1
    feed = client.get("/api/v1/calendar?scope=personal", headers=h["stu1"]).json()
    assert any(i["id"] == eid and i["item_type"] == "personal_entry" for i in feed)

    # Another user cannot see, edit, or delete it
    assert client.get("/api/v1/calendar/personal", headers=h["stu2"]).json() == []
    assert client.patch(f"/api/v1/calendar/personal/{eid}", headers=h["stu2"], json={"title": "Hack"}).status_code == 404
    assert client.delete(f"/api/v1/calendar/personal/{eid}", headers=h["stu2"]).status_code == 404

    # Owner updates & deletes
    upd = client.patch(f"/api/v1/calendar/personal/{eid}", headers=h["stu1"], json={"title": "Updated Study"})
    assert upd.status_code == 200 and upd.json()["title"] == "Updated Study"
    assert client.delete(f"/api/v1/calendar/personal/{eid}", headers=h["stu1"]).status_code == 200
    assert client.get("/api/v1/calendar/personal", headers=h["stu1"]).json() == []


def test_issue6_and_7_club_approval_and_faculty_advisors_forum(env):
    client, SL, ids, h = env

    # 6a. Creating a club without coordinator -> 422
    no_coord = client.post("/api/v1/manage/clubs", headers=h["admin"], json={"name": "Empty Club"})
    assert no_coord.status_code == 422

    # 6b. Creating with coordinator + advisor -> pending_approval & hidden from student discovery
    created = client.post(
        "/api/v1/manage/clubs",
        headers=h["admin"],
        json={
            "name": "Pending Club",
            "faculty_coordinator_ids": [ids["fac_coord"]],
            "faculty_advisor_ids": [ids["fac_adv"]],
        },
    )
    assert created.status_code == 201, created.text
    club_id = created.json()["id"]
    assert created.json()["approval_status"] == "pending_approval"
    assert created.json()["is_active"] is False
    assert all(c["id"] != club_id for c in client.get("/api/v1/clubs", headers=h["stu1"]).json()["items"])

    # Cannot prematurely activate while pending (admin lacks EDIT_CLUB -> 403; coordinator after accept -> 409)
    assert client.patch(f"/api/v1/manage/clubs/{club_id}", headers=h["admin"], json={"is_active": True}).status_code == 403

    # 1. Coordinator accepts -> club approval_status becomes 'approved' immediately (pending advisor does NOT block),
    #    but club remains hidden (is_active=False) until club head accepts AND vertical is configured.
    c_inv = next(i for i in client.get("/api/v1/clubs/my/invitations", headers=h["fac_coord"]).json() if i["club_id"] == club_id)
    assert client.post(f"/api/v1/clubs/invitations/{c_inv['id']}/respond", headers=h["fac_coord"], json={"decision": "accepted"}).status_code == 200
    assert client.patch(f"/api/v1/manage/clubs/{club_id}", headers=h["fac_coord"], json={"is_active": True}).status_code == 409
    with SL() as db:
        from uuid import UUID

        cl = db.query(Club).filter(Club.id == UUID(club_id)).one()
        assert cl.approval_status == "approved" and cl.is_active is False

    # 2. Advisor accepts independently; still hidden until club head + vertical exist
    a_inv = next(i for i in client.get("/api/v1/clubs/my/invitations", headers=h["fac_adv"]).json() if i["club_id"] == club_id)
    assert client.post(f"/api/v1/clubs/invitations/{a_inv['id']}/respond", headers=h["fac_adv"], json={"decision": "accepted"}).status_code == 200
    assert all(c["id"] != club_id for c in client.get("/api/v1/clubs", headers=h["stu1"]).json()["items"])

    # 7. Dedicated strictly faculty/advisor-only forum (`faculty_advisors`)
    coord_forums = client.get(f"/api/v1/forums?club_id={club_id}", headers=h["fac_coord"]).json()
    adv_only_forums = [f for f in coord_forums if f["forum_type"] == "faculty_advisors"]
    assert len(adv_only_forums) == 1
    fa_fid = adv_only_forums[0]["id"]

    # Coordinator & advisor can post/read; student, club_head, and other faculty CANNOT
    p = client.post(f"/api/v1/forums/{fa_fid}/messages", headers=h["fac_coord"], json={"body": "Faculty only update"})
    assert p.status_code == 201
    assert len(client.get(f"/api/v1/forums/{fa_fid}/messages", headers=h["fac_adv"]).json()) == 1
    assert client.get(f"/api/v1/forums/{fa_fid}/messages", headers=h["stu1"]).status_code == 404
    assert client.get(f"/api/v1/forums/{fa_fid}/messages", headers=h["fac_other"]).status_code == 404

    # Appoint stu1 as club_head -> STILL blocked from `faculty_advisors`, and club becomes visible once coordinator + head accept!
    ch_inv = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=h["fac_coord"],
        json={"to_user_id": ids["stu1"], "role": "club_head"},
    ).json()
    assert client.post(f"/api/v1/clubs/invitations/{ch_inv['id']}/respond", headers=h["stu1"], json={"decision": "accepted"}).status_code == 200
    assert client.get(f"/api/v1/forums/{fa_fid}/messages", headers=h["stu1"]).status_code == 404
    assert any(c["id"] == club_id for c in client.get("/api/v1/clubs", headers=h["stu1"]).json()["items"])

    # Configure first vertical -> club remains active/visible, and club head can still mark vertical setup complete
    v_resp = client.post(
        f"/api/v1/clubs/{club_id}/teams",
        headers=h["stu1"],
        json={"name": "Technical", "description": "Core engineering vertical"},
    )
    assert v_resp.status_code == 201, v_resp.text
    assert v_resp.json()["club_is_active"] is True
    assert any(c["id"] == club_id for c in client.get("/api/v1/clubs", headers=h["stu1"]).json()["items"])

    comp = client.post(f"/api/v1/clubs/{club_id}/verticals/complete", headers=h["stu1"])
    assert comp.status_code == 200, comp.text
    assert comp.json()["verticals_configured"] is True
    assert comp.json()["is_active"] is True
    assert any(c["id"] == club_id for c in client.get("/api/v1/clubs", headers=h["stu1"]).json()["items"])

    # Only college_admin can remove a faculty_advisor role; once removed, advisor immediately loses `faculty_advisors` access
    members = client.get(f"/api/v1/manage/clubs/{club_id}/members", headers=h["fac_coord"]).json()["items"]
    adv_role_id = next(m["id"] for m in members if m["user_id"] == ids["fac_adv"])
    assert client.delete(f"/api/v1/manage/clubs/{club_id}/roles/{adv_role_id}", headers=h["fac_coord"]).status_code == 403
    assert client.delete(f"/api/v1/manage/clubs/{club_id}/roles/{adv_role_id}", headers=h["admin"]).status_code == 200
    assert client.get(f"/api/v1/forums/{fa_fid}/messages", headers=h["fac_adv"]).status_code == 404

    # Only one `faculty_advisors` forum exists even after provisioning
    client.post(f"/api/v1/clubs/{club_id}/forums/provision-community", headers=h["fac_coord"])
    with SL() as db:
        from uuid import UUID

        assert db.query(Forum).filter(Forum.club_id == UUID(club_id), Forum.forum_type == "faculty_advisors").count() == 1

    # 6c. Rejection of sole coordinator marks club rejected
    rej_club = client.post(
        "/api/v1/manage/clubs",
        headers=h["admin"],
        json={"name": "Rejected Club", "faculty_coordinator_ids": [ids["fac_other"]]},
    ).json()
    r_inv = next(i for i in client.get("/api/v1/clubs/my/invitations", headers=h["fac_other"]).json() if i["club_id"] == rej_club["id"])
    assert client.post(f"/api/v1/clubs/invitations/{r_inv['id']}/respond", headers=h["fac_other"], json={"decision": "declined"}).status_code == 200
    with SL() as db:
        from uuid import UUID

        rc = db.query(Club).filter(Club.id == UUID(rej_club["id"])).one()
        assert rc.approval_status == "rejected" and rc.is_active is False

    # 6d. Expired invitation returns 409 and flips status to 'expired'
    exp_club = client.post(
        "/api/v1/manage/clubs",
        headers=h["admin"],
        json={"name": "Expired Invite Club", "faculty_coordinator_ids": [ids["fac_other"]]},
    ).json()
    with SL() as db:
        from uuid import UUID

        inv_row = db.query(ClubRoleInvitation).filter(ClubRoleInvitation.club_id == UUID(exp_club["id"])).one()
        inv_id = str(inv_row.id)
        inv_row.expires_at = datetime.now(UTC) - timedelta(hours=1)
        db.commit()
    resp_exp = client.post(f"/api/v1/clubs/invitations/{inv_id}/respond", headers=h["fac_other"], json={"decision": "accepted"})
    assert resp_exp.status_code == 409
    with SL() as db:
        from uuid import UUID

        assert db.query(ClubRoleInvitation).filter(ClubRoleInvitation.id == UUID(inv_id)).one().status == "expired"


def test_manage_forums_csv_xlsx_exports_and_dm_requests(env):
    import csv
    import io
    import xml.etree.ElementTree as ET
    import zipfile

    client, _SL, ids, h = env
    club_id = _create_approved_club(client, h, ids, "Audit Export Club")

    # 1. Forum creation permissions (`manage_forums`):
    # Ordinary student & unrelated faculty CANNOT create private club forums (403)
    assert (
        client.post(
            "/api/v1/forums",
            headers=h["stu2"],
            json={"club_id": club_id, "name": "Rogue Forum", "visibility": "private_visible"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/v1/forums",
            headers=h["fac_other"],
            json={"club_id": club_id, "name": "Other Fac Forum", "visibility": "private_visible"},
        ).status_code
        == 403
    )
    # College Admin CAN create a private club forum without needing separate faculty_coordinator ClubRole
    adm_forum = client.post(
        "/api/v1/forums",
        headers=h["admin"],
        json={"club_id": club_id, "name": "Admin Oversight Forum", "visibility": "private_visible"},
    )
    assert adm_forum.status_code == 201, adm_forum.text
    # Faculty Coordinator CAN create a club forum
    fac_forum = client.post(
        "/api/v1/forums",
        headers=h["fac_coord"],
        json={"club_id": club_id, "name": "Coordinator Strategy", "visibility": "private_visible"},
    )
    assert fac_forum.status_code == 201, fac_forum.text
    # Appoint stu1 as club_head -> CAN create a club forum too
    ch_inv = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=h["fac_coord"],
        json={"to_user_id": ids["stu1"], "role": "club_head"},
    ).json()
    assert client.post(f"/api/v1/clubs/invitations/{ch_inv['id']}/respond", headers=h["stu1"], json={"decision": "accepted"}).status_code == 200
    ch_forum = client.post(
        "/api/v1/forums",
        headers=h["stu1"],
        json={"club_id": club_id, "name": "Student Leads", "visibility": "private_visible"},
    )
    assert ch_forum.status_code == 201, ch_forum.text

    # 2. CSV & XLSX export verification (empty, populated, special chars, unauthorized 403)
    now = datetime.now(UTC)
    ev = client.post(
        "/api/v1/events",
        headers=h["admin"],
        json={
            "club_id": club_id,
            "title": "Export Verification Event",
            "venue": "Lab 1",
            "start_at": (now + timedelta(days=3)).isoformat(),
            "end_at": (now + timedelta(days=3, hours=2)).isoformat(),
            "capacity": 20,
            "is_published": True,
        },
    ).json()
    ev_id = ev["id"]

    # Empty CSV & XLSX return valid 200 headers
    empty_csv = client.get(f"/api/v1/events/{ev_id}/registrations/export", headers=h["admin"])
    assert empty_csv.status_code == 200
    assert empty_csv.headers["content-type"].startswith("text/csv")
    empty_rows = list(csv.reader(io.StringIO(empty_csv.text)))
    assert len(empty_rows) == 1
    assert empty_rows[0] == ["registration_id", "name", "email", "status", "amount_paise", "od_marked", "sheet_notes", "created_at"]

    empty_xlsx = client.get(f"/api/v1/events/{ev_id}/registrations/export.xlsx", headers=h["admin"])
    assert empty_xlsx.status_code == 200
    assert "spreadsheetml.sheet" in empty_xlsx.headers["content-type"]
    with zipfile.ZipFile(io.BytesIO(empty_xlsx.content)) as zf:
        assert "xl/worksheets/sheet1.xml" in zf.namelist()

    # Register stu2 and add special characters + formula-injection note via sheet PATCH
    reg = client.post(f"/api/v1/events/{ev_id}/register", headers=h["stu2"], json={"answers_json": {}}).json()
    client.patch(
        f"/api/v1/events/{ev_id}/registrations/{reg['id']}",
        headers=h["fac_coord"],
        json={"sheet_notes": '=SUM(A1), "Quoted" & line\nbreak', "od_marked": True},
    )

    # Unauthorized ordinary student cannot export (403)
    assert client.get(f"/api/v1/events/{ev_id}/registrations/export", headers=h["stu2"]).status_code == 403
    assert client.get(f"/api/v1/events/{ev_id}/registrations/export.xlsx", headers=h["stu2"]).status_code == 403

    # Populated CSV & XLSX verify escaping and workbook structure
    pop_csv = client.get(f"/api/v1/events/{ev_id}/registrations/export", headers=h["admin"])
    assert pop_csv.status_code == 200
    parsed_csv = list(csv.reader(io.StringIO(pop_csv.text)))
    assert len(parsed_csv) == 2
    assert parsed_csv[1][2] == "s2@snuc.edu.in"
    assert parsed_csv[1][6].startswith("'=SUM(A1)")

    pop_xlsx = client.get(f"/api/v1/events/{ev_id}/registrations/export.xlsx", headers=h["admin"])
    assert pop_xlsx.status_code == 200
    with zipfile.ZipFile(io.BytesIO(pop_xlsx.content)) as zf:
        sheet_root = ET.fromstring(zf.read("xl/worksheets/sheet1.xml"))
        ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        rows_xml = sheet_root.findall(".//s:row", ns)
        assert len(rows_xml) == 2
        row2_texts = [el.text or "" for el in rows_xml[1].findall(".//s:t", ns)]
        assert "s2@snuc.edu.in" in row2_texts
        assert any(t.startswith("'=SUM(A1)") for t in row2_texts)

    # 3. DM Request inbox visibility (direction + peer_name) & accept/thread flow
    req_resp = client.post(
        "/api/v1/dm/requests",
        headers=h["stu1"],
        json={"recipient_user_id": ids["stu2"], "initial_message": "Hey, team up?"},
    )
    assert req_resp.status_code == 201, req_resp.text
    dm_req_id = req_resp.json()["id"]

    # Recipient sees incoming with peer_name; sender sees outgoing with peer_name
    rec_list = client.get("/api/v1/dm/requests?direction=all", headers=h["stu2"]).json()
    inc = next(r for r in rec_list if r["id"] == dm_req_id)
    assert inc["direction"] == "incoming" and inc["status"] == "pending" and inc["peer_name"] == "Student One"

    snd_list = client.get("/api/v1/dm/requests?direction=all", headers=h["stu1"]).json()
    out = next(r for r in snd_list if r["id"] == dm_req_id)
    assert out["direction"] == "outgoing" and out["status"] == "pending" and out["peer_name"] == "Student Two"

    # Recipient accepts -> both users see the thread
    acc = client.post(f"/api/v1/dm/requests/{dm_req_id}/respond", headers=h["stu2"], json={"decision": "accepted"})
    assert acc.status_code == 200
    assert len(client.get("/api/v1/dm/threads", headers=h["stu1"]).json()) >= 1
    assert len(client.get("/api/v1/dm/threads", headers=h["stu2"]).json()) >= 1
