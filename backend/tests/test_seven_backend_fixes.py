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

    # Coordinator accepts -> STILL pending because advisor has not yet responded
    c_inv = next(i for i in client.get("/api/v1/clubs/my/invitations", headers=h["fac_coord"]).json() if i["club_id"] == club_id)
    assert client.post(f"/api/v1/clubs/invitations/{c_inv['id']}/respond", headers=h["fac_coord"], json={"decision": "accepted"}).status_code == 200
    assert client.patch(f"/api/v1/manage/clubs/{club_id}", headers=h["fac_coord"], json={"is_active": True}).status_code == 409
    with SL() as db:
        from uuid import UUID

        cl = db.query(Club).filter(Club.id == UUID(club_id)).one()
        assert cl.approval_status == "pending_approval" and cl.is_active is False

    # Advisor accepts -> club becomes approved & active, visible to students
    a_inv = next(i for i in client.get("/api/v1/clubs/my/invitations", headers=h["fac_adv"]).json() if i["club_id"] == club_id)
    assert client.post(f"/api/v1/clubs/invitations/{a_inv['id']}/respond", headers=h["fac_adv"], json={"decision": "accepted"}).status_code == 200
    assert any(c["id"] == club_id for c in client.get("/api/v1/clubs", headers=h["stu1"]).json()["items"])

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

    # Appoint stu1 as club_head -> STILL blocked from `faculty_advisors`!
    ch_inv = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=h["fac_coord"],
        json={"to_user_id": ids["stu1"], "role": "club_head"},
    ).json()
    assert client.post(f"/api/v1/clubs/invitations/{ch_inv['id']}/respond", headers=h["stu1"], json={"decision": "accepted"}).status_code == 200
    assert client.get(f"/api/v1/forums/{fa_fid}/messages", headers=h["stu1"]).status_code == 404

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
