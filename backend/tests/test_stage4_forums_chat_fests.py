"""Stage 4 tests: forums visibility, invites, immediate revocation, dedup, DMs/blocking, profile, calendar, teammates, fests & PG RLS."""

from __future__ import annotations

import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db, set_rls_context
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.stage1 import College, User, UserSession
from app.models.stage2 import Club, ClubRole
from app.models.stage3 import Event, EventRegistration
from app.models.stage4 import Forum, ForumInvite

PG_MIG_URL = os.getenv("TEST_STAGE4_MIGRATION_URL") or os.getenv("TEST_STAGE3_MIGRATION_URL") or os.getenv("TEST_STAGE2B_MIGRATION_URL")
PG_APP_URL = os.getenv("TEST_STAGE4_APP_URL") or os.getenv("TEST_STAGE3_APP_URL") or os.getenv("TEST_STAGE2B_APP_URL")


def _auth(db, user: User) -> dict[str, str]:
    sess = UserSession(
        user_id=user.id,
        refresh_token_hash=uuid.uuid4().hex + uuid.uuid4().hex,
        expires_at=datetime.now(UTC) + timedelta(days=7),
    )
    db.add(sess)
    db.flush()
    token, _ = create_access_token(
        user_id=user.id, session_id=sess.id, role=user.role, college_id=user.college_id, status=user.status
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture()
def s4_env():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool, future=True)
    Base.metadata.create_all(engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)

    def override_get_db():
        db = SessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    with SessionLocal() as db:
        c1 = College(name="Alpha", slug="alpha-s4", timezone="Asia/Kolkata")
        c2 = College(name="Beta", slug="beta-s4", timezone="Asia/Kolkata")
        db.add_all([c1, c2])
        db.flush()
        pw = hash_password("TestPass#123")
        now = datetime.now(UTC)

        def mk(cid, email, role):
            u = User(
                college_id=cid,
                email=email,
                password_hash=pw,
                role=role,
                status="active",
                name=email.split("@")[0],
                email_verified_at=now,
            )
            db.add(u)
            db.flush()
            return u

        fac1 = mk(c1.id, "fac1@a.edu", "college_admin")
        s1 = mk(c1.id, "s1@a.edu", "student")
        s2 = mk(c1.id, "s2@a.edu", "student")
        sb = mk(c2.id, "sb@b.edu", "student")

        club1 = Club(college_id=c1.id, name="Rail Club", slug="rail-club", category="Tech", created_by_user_id=fac1.id)
        db.add(club1)
        db.flush()
        db.add(ClubRole(college_id=c1.id, club_id=club1.id, user_id=fac1.id, role="faculty_coordinator"))
        db.add(ClubRole(college_id=c1.id, club_id=club1.id, user_id=s1.id, role="member"))

        ev1 = Event(
            college_id=c1.id,
            club_id=club1.id,
            title="Keynote",
            venue="Main Hall",
            start_at=now + timedelta(days=5, hours=10),
            end_at=now + timedelta(days=5, hours=12),
            capacity=50,
            created_by_user_id=fac1.id,
        )
        ev2 = Event(
            college_id=c1.id,
            club_id=club1.id,
            title="Hack Sprint",
            venue="Lab B",
            start_at=now + timedelta(days=5, hours=11),
            end_at=now + timedelta(days=5, hours=13),
            capacity=50,
            created_by_user_id=fac1.id,
        )
        db.add_all([ev1, ev2])
        db.flush()
        db.add(
            EventRegistration(
                college_id=c1.id,
                event_id=ev1.id,
                user_id=s1.id,
                status="confirmed",
                amount_paise=0,
            )
        )
        db.commit()
        ctx = {
            "SessionLocal": SessionLocal,
            "c1": c1,
            "c2": c2,
            "fac1": fac1,
            "s1": s1,
            "s2": s2,
            "sb": sb,
            "club1": club1,
            "ev1": ev1,
            "ev2": ev2,
            "hdr_fac1": _auth(db, fac1),
            "hdr_s1": _auth(db, s1),
            "hdr_s2": _auth(db, s2),
            "hdr_sb": _auth(db, sb),
        }
        db.commit()

    yield TestClient(app), ctx
    app.dependency_overrides.clear()
    engine.dispose()


def test_forums_visibility_invites_revocation_and_chat_dedup(s4_env):
    client, ctx = s4_env
    club_id = str(ctx["club1"].id)

    # Create public, private_visible (admins_only), and private_hidden forums
    pub = client.post(
        "/api/v1/forums",
        headers=ctx["hdr_fac1"],
        json={"club_id": club_id, "name": "General", "visibility": "public", "posting_policy": "everyone"},
    )
    assert pub.status_code == 201
    pub_id = pub.json()["id"]

    priv_vis = client.post(
        "/api/v1/forums",
        headers=ctx["hdr_fac1"],
        json={"club_id": club_id, "name": "Announcements", "visibility": "private_visible", "posting_policy": "admins_only"},
    )
    assert priv_vis.status_code == 201
    pv_id = priv_vis.json()["id"]

    hidden = client.post(
        "/api/v1/forums",
        headers=ctx["hdr_fac1"],
        json={"club_id": club_id, "name": "Core Secret", "visibility": "private_hidden", "posting_policy": "everyone"},
    )
    assert hidden.status_code == 201
    hid_id = hidden.json()["id"]

    # Hidden forum is omitted from listing and returns 404 to non-member & cross-college
    s1_list = client.get(f"/api/v1/forums?club_id={club_id}", headers=ctx["hdr_s1"]).json()
    assert {f["id"] for f in s1_list} == {pub_id, pv_id}
    assert client.get(f"/api/v1/forums/{hid_id}/messages", headers=ctx["hdr_s1"]).status_code == 404
    assert client.get(f"/api/v1/forums/{pv_id}/messages", headers=ctx["hdr_s1"]).status_code == 403
    assert client.get(f"/api/v1/forums/{pub_id}/messages", headers=ctx["hdr_sb"]).status_code == 404

    # Legacy shareable invite codes are disabled (410 Gone); use recipient-specific forum invitations
    inv = client.post(
        f"/api/v1/forums/{pv_id}/invitations",
        headers=ctx["hdr_fac1"],
        json={"target_user_id": str(ctx["s1"].id), "ttl_hours": 2},
    )
    assert inv.status_code == 201
    inv_id = inv.json()["id"]
    assert client.post("/api/v1/forums/join-by-invite?code=ANYCODE", headers=ctx["hdr_s1"]).status_code == 410
    assert (
        client.post(
            f"/api/v1/forums/invitations/{inv_id}/respond",
            headers=ctx["hdr_s1"],
            json={"decision": "accepted"},
        ).status_code
        == 200
    )
    assert client.get(f"/api/v1/forums/{pv_id}/messages", headers=ctx["hdr_s1"]).status_code == 200

    # admins_only policy blocks member posting
    assert client.post(f"/api/v1/forums/{pv_id}/messages", headers=ctx["hdr_s1"], json={"body": "hi"}).status_code == 403
    assert client.post(f"/api/v1/forums/{pv_id}/messages", headers=ctx["hdr_fac1"], json={"body": "Welcome!"}).status_code == 201

    # Immediate access revocation after removing member
    assert client.delete(f"/api/v1/forums/{pv_id}/members/{ctx['s1'].id}", headers=ctx["hdr_fac1"]).status_code == 200
    assert client.get(f"/api/v1/forums/{pv_id}/messages", headers=ctx["hdr_s1"]).status_code == 403

    # Revoked invite cannot be accepted
    assert client.post(f"/api/v1/forums/invites/{inv_id}/revoke", headers=ctx["hdr_fac1"]).status_code == 200
    assert (
        client.post(
            f"/api/v1/forums/invitations/{inv_id}/respond",
            headers=ctx["hdr_s1"],
            json={"decision": "accepted"},
        ).status_code
        == 404
    )

    # Expired recipient invitation returns 409
    with ctx["SessionLocal"]() as db:
        exp_inv = ForumInvite(
            college_id=ctx["c1"].id,
            forum_id=uuid.UUID(hid_id),
            code="expiredcode99",
            target_user_id=ctx["s2"].id,
            status="pending",
            expires_at=datetime.now(UTC) - timedelta(hours=1),
            created_by_user_id=ctx["fac1"].id,
        )
        db.add(exp_inv)
        db.commit()
        exp_id = str(exp_inv.id)
    assert (
        client.post(
            f"/api/v1/forums/invitations/{exp_id}/respond",
            headers=ctx["hdr_s2"],
            json={"decision": "accepted"},
        ).status_code
        == 409
    )

    # Open Club Forum requires explicit student join before reading/posting/WebSocket
    assert client.get(f"/api/v1/forums/{pub_id}/messages", headers=ctx["hdr_s1"]).status_code == 403
    assert client.post(f"/api/v1/forums/{pub_id}/join", headers=ctx["hdr_s1"]).status_code == 200
    assert client.post(f"/api/v1/forums/{pub_id}/join", headers=ctx["hdr_s2"]).status_code == 200

    # Offline-retry client_msg_id deduplication
    m1 = client.post(f"/api/v1/forums/{pub_id}/messages", headers=ctx["hdr_s1"], json={"body": "Hello!", "client_msg_id": "retry-1"})
    m2 = client.post(f"/api/v1/forums/{pub_id}/messages", headers=ctx["hdr_s1"], json={"body": "Hello!", "client_msg_id": "retry-1"})
    assert m1.status_code == 201 and m2.status_code == 201
    assert m1.json()["id"] == m2.json()["id"]
    assert m2.json().get("deduplicated") is True

    # Real-time WebSocket auth & broadcast check using JWT token
    s1_token = ctx["hdr_s1"]["Authorization"].split(" ", 1)[1]
    with client.websocket_connect(f"/api/v1/ws/forums/{pub_id}?token={s1_token}") as ws:
        live = client.post(f"/api/v1/forums/{pub_id}/messages", headers=ctx["hdr_s2"], json={"body": "Live ping"})
        assert live.status_code == 201
        pkt = ws.receive_json()
        assert pkt["body"] == "Live ping"


def test_dm_blocking_profile_calendar_teammates_and_fest_clashes(s4_env):
    client, ctx = s4_env

    # 1:1 Direct Messaging was removed in Phase 2 (returns 404); user blocking remains active
    assert client.post("/api/v1/social/dm", headers=ctx["hdr_s1"], json={"target_user_id": str(ctx["s2"].id)}).status_code == 404
    assert client.get("/api/v1/social/dm", headers=ctx["hdr_s1"]).status_code == 404
    assert client.post(f"/api/v1/social/blocks/{ctx['s1'].id}", headers=ctx["hdr_s2"]).status_code == 200
    blocked_rows = client.get("/api/v1/social/blocks", headers=ctx["hdr_s2"]).json()
    assert any(r["blocked_user_id"] == str(ctx["s1"].id) for r in blocked_rows)

    # Profile GET/PUT
    assert client.put(
        "/api/v1/profile/me",
        headers=ctx["hdr_s1"],
        json={"headline": "Builder", "bio": "Love hackathons", "skills": ["Python", "Expo"]},
    ).status_code == 200
    prof = client.get("/api/v1/profile/me", headers=ctx["hdr_s1"]).json()
    assert prof["headline"] == "Builder" and prof["events_participated"] == 1

    # Calendar personal vs college
    personal = client.get("/api/v1/calendar?scope=personal", headers=ctx["hdr_s1"]).json()
    college = client.get("/api/v1/calendar?scope=college", headers=ctx["hdr_s1"]).json()
    assert len(personal) == 1 and len(college) == 2

    # Teammate Finder post, request, list requests, decision
    post = client.post(
        "/api/v1/teammates",
        headers=ctx["hdr_s1"],
        json={"title": "AI Squad", "looking_for": "Designer", "skills": ["Figma"]},
    )
    assert post.status_code == 201
    post_id = post.json()["id"]
    req = client.post(f"/api/v1/teammates/{post_id}/requests", headers=ctx["hdr_s2"], json={"note": "Count me in"})
    assert req.status_code == 201
    req_id = req.json()["id"]
    inc = client.get("/api/v1/teammates/requests", headers=ctx["hdr_s1"]).json()["incoming"]
    assert len(inc) == 1 and inc[0]["id"] == req_id
    out = client.get("/api/v1/teammates/requests", headers=ctx["hdr_s2"]).json()["outgoing"]
    assert len(out) == 1 and out[0]["id"] == req_id
    assert client.post(f"/api/v1/teammates/requests/{req_id}/decision", headers=ctx["hdr_s1"], json={"decision": "accepted"}).status_code == 200

    # Fests & passes with server-side time-clash detection
    now = datetime.now(UTC)
    fest = client.post(
        "/api/v1/fests",
        headers=ctx["hdr_fac1"],
        json={
            "name": "Nimbus 2026",
            "description": "Annual fest",
            "start_at": (now + timedelta(days=4)).isoformat(),
            "end_at": (now + timedelta(days=7)).isoformat(),
            "is_paid": True,
            "pass_price_paise": 10000,
            "pass_capacity": 10,
        },
    )
    assert fest.status_code == 201
    fest_id = fest.json()["id"]
    pass_id = fest.json()["pass_id"]
    assert client.post(f"/api/v1/fests/{fest_id}/sub-events/{ctx['ev1'].id}", headers=ctx["hdr_fac1"]).status_code == 200
    assert client.post(f"/api/v1/fests/{fest_id}/sub-events/{ctx['ev2'].id}", headers=ctx["hdr_fac1"]).status_code == 200

    purch = client.post(
        f"/api/v1/fests/passes/{pass_id}/purchase",
        headers=ctx["hdr_s1"],
        json={"selected_event_ids": [str(ctx["ev1"].id), str(ctx["ev2"].id)]},
    )
    assert purch.status_code == 201
    assert any("overlaps with" in c for c in purch.json()["time_clashes"])
    assert client.get("/api/v1/fests/my-passes", headers=ctx["hdr_s1"]).json()[0]["pass_name"] == "General Admission Pass"


@pytest.mark.skipif(not (PG_MIG_URL and PG_APP_URL), reason="Isolated PostgreSQL env vars not configured")
def test_stage4_rls_college_isolation_postgres():
    assert PG_MIG_URL and PG_APP_URL
    mig_eng = create_engine(PG_MIG_URL, future=True)
    app_eng = create_engine(PG_APP_URL, future=True)
    MigSession = sessionmaker(bind=mig_eng, autoflush=False, autocommit=False)
    AppSession = sessionmaker(bind=app_eng, autoflush=False, autocommit=False)

    with MigSession() as db:
        set_rls_context(db, is_system=True)
        c1 = College(name="PG Alpha S4", slug=f"pg-a-{uuid.uuid4().hex[:6]}", timezone="Asia/Kolkata")
        c2 = College(name="PG Beta S4", slug=f"pg-b-{uuid.uuid4().hex[:6]}", timezone="Asia/Kolkata")
        db.add_all([c1, c2])
        db.flush()
        now = datetime.now(UTC)
        u1 = User(college_id=c1.id, email=f"u1-{uuid.uuid4().hex[:6]}@a.edu", password_hash="x", role="faculty", status="active", name="U1", email_verified_at=now)
        db.add(u1)
        db.flush()
        club = Club(college_id=c1.id, name="PG Club", slug=f"pg-club-{uuid.uuid4().hex[:6]}", category="Tech", created_by_user_id=u1.id)
        db.add(club)
        db.flush()
        forum = Forum(college_id=c1.id, club_id=club.id, name="Secret", visibility="private_hidden", created_by_user_id=u1.id)
        db.add(forum)
        db.commit()
        c1_id, c2_id, forum_id = c1.id, c2.id, forum.id

    with AppSession() as db:
        assert db.execute(text("SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user")).scalar() is False
        set_rls_context(db, college_id=c1_id)
        assert db.query(Forum).filter(Forum.id == forum_id).first() is not None
        set_rls_context(db, college_id=c2_id)
        assert db.query(Forum).filter(Forum.id == forum_id).first() is None
        db.rollback()

    mig_eng.dispose()
    app_eng.dispose()
