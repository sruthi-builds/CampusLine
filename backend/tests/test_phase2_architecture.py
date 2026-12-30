"""Phase 2 Full Architecture verification tests.

Covers:
1. Primary 4-role model (`founder`, `college_admin`, `faculty`, `student`) & separation from appointments.
2. Founder -> Primary College Admin appointment/replacement & Primary -> Additional Admin invite/accept/revoke.
3. College Admin club creation restriction & faculty deactivation cascade (with sole coordinator guard).
4. Delegated permissions (`faculty_advisor`, `club_head`, `senior_core`, escalation blocked with 403).
5. Nested verticals (`parent_vertical_id`) & nested sub-events (`parent_event_id`) + `CREATE_ACTIVITY`.
6. Recipient-specific forum invitations, `410` legacy shareable code join, explicit `forum_moderators` grant/revoke.
7. Complete removal of 1:1 Direct Messaging routes (`/social/dm` -> 404).
8. Strict PostgreSQL `chat_messages` membership-enforcing RLS verified directly as restricted `campusline_app` role!
9. Graduation advance reminder notifications & restricted-forum/team revocation on graduation sweep.
"""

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
from app.models.stage1 import (
    College,
    CollegeAdminAppointment,
    CollegeDomain,
    StudentProfile,
    User,
    UserSession,
)
from app.models.stage2 import Club, ClubTeamMember
from app.models.stage4 import ChatMessage, Forum, ForumMember, ForumModerator
from app.worker import run_graduation_sweep, send_upcoming_graduation_reminders


@pytest.fixture
def p2_env():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(engine)
    Local = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)

    def override_get_db():
        with Local() as db:
            yield db

    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app)

    now = datetime.now(UTC)
    pwd = hash_password("TestPass#2026")
    with Local() as db:
        c1 = College(name="Alpha U", slug="alpha-p2", timezone="Asia/Kolkata")
        c2 = College(name="Beta U", slug="beta-p2", timezone="Asia/Kolkata")
        db.add_all([c1, c2])
        db.flush()
        db.add(CollegeDomain(college_id=c1.id, domain="alpha.edu", allowed_role="both", is_active=True))
        db.add(CollegeDomain(college_id=c2.id, domain="beta.edu", allowed_role="both", is_active=True))

        def mk(college_id, email, role, name):
            u = User(
                college_id=college_id,
                email=email,
                password_hash=pwd,
                role=role,
                status="active",
                name=name,
                email_verified_at=now,
            )
            db.add(u)
            db.flush()
            return u

        founder = mk(None, "founder@campusline.app", "founder", "Founder")
        adm1 = mk(c1.id, "adm1@alpha.edu", "college_admin", "Primary Admin")
        fac1 = mk(c1.id, "fac1@alpha.edu", "faculty", "Faculty One")
        fac2 = mk(c1.id, "fac2@alpha.edu", "faculty", "Faculty Two")
        s1 = mk(c1.id, "s1@alpha.edu", "student", "Student One")
        s2 = mk(c1.id, "s2@alpha.edu", "student", "Student Two")
        s_grad = mk(c1.id, "grad@alpha.edu", "student", "Grad Student")
        sb = mk(c2.id, "sb@beta.edu", "student", "Beta Student")

        db.add(
            CollegeAdminAppointment(
                college_id=c1.id,
                user_id=adm1.id,
                position="primary_college_admin",
                status="active",
                appointed_by_user_id=founder.id,
                responded_at=now,
            )
        )
        db.add_all(
            [
                StudentProfile(user_id=s1.id, college_id=c1.id, reg_number="A1", batch="2024-2028", grad_year=2028, stream="CSE"),
                StudentProfile(user_id=s2.id, college_id=c1.id, reg_number="A2", batch="2024-2028", grad_year=2028, stream="ECE"),
                StudentProfile(user_id=s_grad.id, college_id=c1.id, reg_number="AG", batch="2022-2026", grad_year=now.year, stream="CSE"),
            ]
        )
        db.commit()

        def hdr(u: User) -> dict[str, str]:
            sess = UserSession(
                user_id=u.id,
                refresh_token_hash=uuid.uuid4().hex * 2,
                expires_at=now + timedelta(days=7),
            )
            db.add(sess)
            db.commit()
            tok, _ = create_access_token(
                user_id=u.id,
                college_id=u.college_id,
                role=u.role,
                status=u.status,
                session_id=sess.id,
            )
            return {"Authorization": f"Bearer {tok}"}

        hdrs = {
            "founder": hdr(founder),
            "adm1": hdr(adm1),
            "fac1": hdr(fac1),
            "fac2": hdr(fac2),
            "s1": hdr(s1),
            "s2": hdr(s2),
            "s_grad": hdr(s_grad),
            "sb": hdr(sb),
        }
        ids = {
            "c1": str(c1.id),
            "c2": str(c2.id),
            "adm1": str(adm1.id),
            "fac1": str(fac1.id),
            "fac2": str(fac2.id),
            "s1": str(s1.id),
            "s2": str(s2.id),
            "s_grad": str(s_grad.id),
            "sb": str(sb.id),
        }

    yield client, Local, hdrs, ids
    app.dependency_overrides.clear()
    engine.dispose()


def test_phase2_hierarchy_verticals_forums_events_and_dm_removal(p2_env):
    client, Local, h, ids = p2_env

    # 1. Ordinary faculty CANNOT create a club; only College Admin can
    assert (
        client.post(
            "/api/v1/manage/clubs",
            headers=h["fac1"],
            json={"name": "Rogue Club", "slug": "rogue-club"},
        ).status_code
        == 403
    )
    club_resp = client.post(
        "/api/v1/manage/clubs",
        headers=h["adm1"],
        json={"name": "Aero Guild", "slug": "aero-guild", "faculty_coordinator_ids": [ids["fac1"]]},
    )
    assert club_resp.status_code == 201, club_resp.text
    club_id = club_resp.json()["id"]

    # 2. Single College Administrator per college policy: additional admin invite blocked (409)
    add_inv = client.post(
        "/api/v1/college-admin/admins",
        headers=h["adm1"],
        json={"user_id": ids["fac2"], "reason": "Deputy admin"},
    )
    assert add_inv.status_code == 409
    # Non-founder CANNOT access founder primary admin listing or replacement endpoint
    assert client.get("/api/v1/founder/colleges/admins", headers=h["adm1"]).status_code == 403
    assert (
        client.post(
            f"/api/v1/founder/colleges/{ids['c1']}/primary-admin",
            headers=h["adm1"],
            json={"user_id": ids["fac2"]},
        ).status_code
        == 403
    )
    # Founder sees current sole primary admin in listing
    f_cols = client.get("/api/v1/founder/colleges/admins", headers=h["founder"])
    assert f_cols.status_code == 200
    c1_row = next(r for r in f_cols.json() if r["college_id"] == ids["c1"])
    assert c1_row["primary_admin"]["user_id"] == ids["adm1"]
    # fac2 remains ordinary faculty (cannot list college faculty)
    assert client.get("/api/v1/college-admin/faculty", headers=h["fac2"]).status_code == 403

    # 3. Delegated permissions & escalation prevention on club role invitations
    # First invite & accept adm1 as active faculty_coordinator (since create_club no longer auto-activates creator!)
    coord_inv = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=h["adm1"],
        json={"to_user_id": ids["adm1"], "role": "faculty_coordinator"},
    )
    # Self-appointment blocked (409) -> accept fac1's pending faculty_coordinator invitation from create_club
    assert coord_inv.status_code == 409
    fc_invs = client.get("/api/v1/clubs/my/invitations", headers=h["fac1"]).json()
    fc_inv = next(inv for inv in fc_invs if inv["club_id"] == club_id and inv["role"] == "faculty_coordinator")
    assert (
        client.post(
            f"/api/v1/clubs/invitations/{fc_inv['id']}/respond",
            headers=h["fac1"],
            json={"decision": "accepted"},
        ).status_code
        == 200
    )
    # Student cannot be delegated faculty-only `edit_club`
    assert (
        client.post(
            f"/api/v1/manage/clubs/{club_id}/invitations",
            headers=h["fac1"],
            json={"to_user_id": ids["s1"], "role": "senior_core", "permissions_json": {"edit_club": True}},
        ).status_code
        == 403
    )
    # Delegate `create_activity` to senior_core -> accept -> creates activity & sub-event
    sc_inv = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=h["fac1"],
        json={"to_user_id": ids["s1"], "role": "senior_core", "permissions_json": {"create_activity": True}},
    )
    assert sc_inv.status_code == 201
    assert (
        client.post(
            f"/api/v1/clubs/invitations/{sc_inv.json()['id']}/respond",
            headers=h["s1"],
            json={"decision": "accepted"},
        ).status_code
        == 200
    )
    now = datetime.now(UTC)
    main_ev = client.post(
        "/api/v1/events",
        headers=h["adm1"],
        json={
            "club_id": club_id,
            "title": "Annual Air Show",
            "start_at": (now + timedelta(days=5)).isoformat(),
            "end_at": (now + timedelta(days=6)).isoformat(),
            "capacity": 100,
        },
    )
    assert main_ev.status_code == 201
    sub_ev = client.post(
        "/api/v1/events",
        headers=h["s1"],
        json={
            "club_id": club_id,
            "parent_event_id": main_ev.json()["id"],
            "title": "Glider Sprint Heat 1",
            "category": "Activity",
            "start_at": (now + timedelta(days=5, hours=2)).isoformat(),
            "end_at": (now + timedelta(days=5, hours=4)).isoformat(),
            "capacity": 20,
        },
    )
    assert sub_ev.status_code == 201, sub_ev.text
    assert sub_ev.json()["parent_event_id"] == main_ev.json()["id"]

    # 4. Vertical nesting (`parent_vertical_id`)
    v1 = client.post(f"/api/v1/clubs/{club_id}/teams", headers=h["fac1"], json={"name": "Propulsion"})
    assert v1.status_code == 201
    v2 = client.post(
        f"/api/v1/clubs/{club_id}/teams",
        headers=h["fac1"],
        json={"name": "Electric Motors", "parent_vertical_id": v1.json()["id"]},
    )
    assert v2.status_code == 201
    assert v2.json()["parent_vertical_id"] == v1.json()["id"]

    # 5. Provision community forums (includes `club_members`), recipient invites, 410 legacy join, explicit moderator
    prov = client.post(f"/api/v1/clubs/{club_id}/forums/provision-community", headers=h["fac1"])
    assert prov.status_code == 200
    f_types = {f["forum_type"] for f in prov.json()["forums"]}
    assert "club_members" in f_types
    open_fid = next(f["id"] for f in prov.json()["forums"] if f["forum_type"] == "general")
    mem_fid = next(f["id"] for f in prov.json()["forums"] if f["forum_type"] == "club_members")

    # Non-member student cannot access club_members forum
    assert client.get(f"/api/v1/forums/{mem_fid}/messages", headers=h["s2"]).status_code == 404
    # Legacy shareable invite code returns 410 Gone
    assert client.post("/api/v1/forums/join-by-invite?code=OLDSHARECODE", headers=h["s2"]).status_code == 410
    # Open Club Forum is hidden from faculty and college_admin (404)
    assert client.get(f"/api/v1/forums/{open_fid}/messages", headers=h["adm1"]).status_code == 404
    assert client.get(f"/api/v1/forums/{open_fid}/moderators", headers=h["adm1"]).status_code == 404
    assert client.post(f"/api/v1/forums/{open_fid}/join", headers=h["adm1"]).status_code == 404
    # Appoint s1 as student club_head (faculty/college_admin cannot moderate Open Club Forums)
    ch_inv = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=h["fac1"],
        json={"to_user_id": ids["s1"], "role": "club_head"},
    )
    assert ch_inv.status_code == 201, ch_inv.text
    assert client.post(f"/api/v1/clubs/invitations/{ch_inv.json()['id']}/respond", headers=h["s1"], json={"decision": "accepted"}).status_code == 200
    # Grant & revoke explicit Open Club Forum moderator (by club_head student s1)
    gm = client.post(
        f"/api/v1/forums/{open_fid}/moderators",
        headers=h["s1"],
        json={"user_id": ids["s2"], "reason": "Trusted student moderator"},
    )
    assert gm.status_code == 201
    assert len(client.get(f"/api/v1/forums/{open_fid}/moderators", headers=h["s1"]).json()) == 1
    assert client.get(f"/api/v1/forums/{open_fid}/messages", headers=h["s2"]).status_code == 200
    assert client.delete(f"/api/v1/forums/{open_fid}/moderators/{ids['s2']}", headers=h["s1"]).status_code == 200
    assert client.get(f"/api/v1/forums/{open_fid}/messages", headers=h["s2"]).status_code == 403

    # 6. Profile exposes primary_role, college, active_appointments, club_positions
    prof = client.get("/api/v1/profile/me", headers=h["s1"]).json()
    assert prof["primary_role"] == "student"
    assert prof["college"]["slug"] == "alpha-p2"
    assert len(prof["club_positions"]) == 2

    # 7. Complete 1:1 Direct Messaging removal
    assert client.get("/api/v1/social/dm", headers=h["s1"]).status_code == 404
    assert client.post("/api/v1/social/dm", headers=h["s1"], json={"target_user_id": ids["s2"]}).status_code == 404

    # 8. College Admin grad-year correction & graduation sweep/reminders
    from app.core.config import get_settings

    settings = get_settings()
    cutoff_dt = datetime(
        now.year,
        settings.graduation_cutoff_month,
        settings.graduation_cutoff_day,
        tzinfo=UTC,
    )
    with Local() as db:
        # Advance graduation reminder fires within 30 days of configured cutoff
        sent_rem = send_upcoming_graduation_reminders(db, as_of=cutoff_dt - timedelta(days=10), lead_days=30)
        assert sent_rem == 1
    gy = client.patch(
        f"/api/v1/college-admin/students/{ids['s_grad']}/grad-year",
        headers=h["adm1"],
        json={"grad_year": now.year - 1, "reason": "Confirmed batch correction"},
    )
    assert gy.status_code == 200 and gy.json()["grad_year"] == now.year - 1
    with Local() as db:
        # Add s_grad to a vertical & restricted forum before sweeping
        db.add(ClubTeamMember(team_id=uuid.UUID(v1.json()["id"]), user_id=uuid.UUID(ids["s_grad"]), college_id=uuid.UUID(ids["c1"]), status="accepted", invited_by_user_id=uuid.UUID(ids["adm1"])))
        db.add(ForumMember(forum_id=uuid.UUID(mem_fid), user_id=uuid.UUID(ids["s_grad"]), college_id=uuid.UUID(ids["c1"]), role="member"))
        db.commit()
        assert run_graduation_sweep(db, as_of=now) >= 1
        assert db.query(ClubTeamMember).filter_by(user_id=uuid.UUID(ids["s_grad"]), status="accepted").first() is None
        assert db.query(ForumMember).filter_by(forum_id=uuid.UUID(mem_fid), user_id=uuid.UUID(ids["s_grad"])).first() is None

    # 9. Faculty deactivation guard blocks primary college admin & sole coordinator (409 until replaced)
    assert (
        client.post(
            f"/api/v1/college-admin/faculty/{ids['fac1']}/deactivate",
            headers=h["adm1"],
            json={"reason": "Left institution"},
        ).status_code
        == 409
    )
    rep_inv = client.post(
        f"/api/v1/manage/clubs/{club_id}/invitations",
        headers=h["adm1"],
        json={"to_user_id": ids["fac2"], "role": "faculty_coordinator"},
    )
    assert rep_inv.status_code == 201, rep_inv.text
    assert client.post(f"/api/v1/clubs/invitations/{rep_inv.json()['id']}/respond", headers=h["fac2"], json={"decision": "accepted"}).status_code == 200
    assert (
        client.post(
            f"/api/v1/college-admin/faculty/{ids['fac1']}/deactivate",
            headers=h["adm1"],
            json={"reason": "Left institution"},
        ).status_code
        == 200
    )

    # 10. Recipient-specific forum invitation inbox: ineligible user cannot accept (403) but CAN decline (200);
    # eligible user (s1, club member) CAN accept (200).
    finv = client.post(
        f"/api/v1/forums/{mem_fid}/invitations",
        headers=h["fac2"],
        json={"target_user_id": ids["s2"], "ttl_hours": 24},
    )
    assert finv.status_code == 201
    finv_id = finv.json()["id"]
    inbox = client.get("/api/v1/forums/my/invitations", headers=h["s2"])
    assert inbox.status_code == 200 and any(i["id"] == finv_id and i["status"] == "pending" for i in inbox.json())
    assert (
        client.post(
            f"/api/v1/forums/invitations/{finv_id}/respond",
            headers=h["s2"],
            json={"decision": "accepted"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"/api/v1/forums/invitations/{finv_id}/respond",
            headers=h["s2"],
            json={"decision": "declined"},
        ).status_code
        == 200
    )
    finv_ok = client.post(
        f"/api/v1/forums/{mem_fid}/invitations",
        headers=h["fac2"],
        json={"target_user_id": ids["s1"], "ttl_hours": 24},
    )
    assert finv_ok.status_code == 201
    assert (
        client.post(
            f"/api/v1/forums/invitations/{finv_ok.json()['id']}/respond",
            headers=h["s1"],
            json={"decision": "accepted"},
        ).status_code
        == 200
    )

    # 11. Founder replaces primary admin -> old primary reverts to faculty, new becomes primary
    rep_res = client.post(
        f"/api/v1/founder/colleges/{ids['c1']}/primary-admin",
        headers=h["founder"],
        json={"user_id": ids["fac2"], "reason": "Annual rotation"},
    )
    assert rep_res.status_code == 200 and rep_res.json()["user_id"] == ids["fac2"]
    f_cols_after = client.get("/api/v1/founder/colleges/admins", headers=h["founder"]).json()
    c1_after = next(r for r in f_cols_after if r["college_id"] == ids["c1"])
    assert c1_after["primary_admin"]["user_id"] == ids["fac2"]


def test_chat_messages_strict_membership_rls_postgres():
    """Verify PostgreSQL 0012 RLS enforces forum membership (NOT broad college-only OR) as `campusline_app`."""
    mig_url = os.environ.get("TEST_DATABASE_MIGRATION_URL")
    app_url = os.environ.get("TEST_DATABASE_URL")
    if not mig_url or not app_url:
        pytest.skip("PostgreSQL isolated test URLs not configured")

    mig_engine = create_engine(mig_url, future=True)
    app_engine = create_engine(app_url, future=True)
    MigSession = sessionmaker(bind=mig_engine, future=True)
    AppSession = sessionmaker(bind=app_engine, future=True)

    tag = uuid.uuid4().hex[:6]
    with MigSession() as db:
        c = College(name=f"RLS P2 {tag}", slug=f"rlsp2-{tag}", timezone="Asia/Kolkata")
        db.add(c)
        db.flush()
        u_mem = User(college_id=c.id, email=f"mem-{tag}@rls.edu", password_hash="x", role="student", status="active", name="Mem")
        u_out = User(college_id=c.id, email=f"out-{tag}@rls.edu", password_hash="x", role="student", status="active", name="Out")
        u_mod = User(college_id=c.id, email=f"mod-{tag}@rls.edu", password_hash="x", role="student", status="active", name="Mod")
        db.add_all([u_mem, u_out, u_mod])
        db.flush()
        club = Club(college_id=c.id, name="RLS Club", slug=f"rls-club-{tag}", category="Tech", created_by_user_id=u_mem.id)
        db.add(club)
        db.flush()
        forum = Forum(
            college_id=c.id,
            club_id=club.id,
            name="Private RLS Forum",
            visibility="private_hidden",
            forum_type="club_members",
            created_by_user_id=u_mem.id,
        )
        db.add(forum)
        db.flush()
        db.add(ForumMember(college_id=c.id, forum_id=forum.id, user_id=u_mem.id, role="member"))
        db.add(ForumModerator(college_id=c.id, forum_id=forum.id, user_id=u_mod.id, granted_by_user_id=u_mem.id))
        msg = ChatMessage(college_id=c.id, forum_id=forum.id, sender_user_id=u_mem.id, body=f"secret-{tag}")
        db.add(msg)
        db.commit()
        cid, fid, mem_id, out_id, mod_id, msg_id = c.id, forum.id, u_mem.id, u_out.id, u_mod.id, msg.id

    with AppSession() as db:
        # 1. Same-college NON-member MUST see 0 rows!
        set_rls_context(db, college_id=cid, current_user_id=out_id)
        assert db.execute(text("SELECT id FROM chat_messages WHERE id = :mid"), {"mid": msg_id}).fetchall() == []
        db.rollback()

        # 2. Actual forum member SEES the message!
        set_rls_context(db, college_id=cid, current_user_id=mem_id)
        rows = db.execute(text("SELECT id FROM chat_messages WHERE id = :mid"), {"mid": msg_id}).fetchall()
        assert len(rows) == 1
        db.rollback()

        # 3. Active explicit forum moderator SEES the message!
        set_rls_context(db, college_id=cid, current_user_id=mod_id)
        rows_mod = db.execute(text("SELECT id FROM chat_messages WHERE id = :mid"), {"mid": msg_id}).fetchall()
        assert len(rows_mod) == 1
        db.rollback()

    # 4. After moderator grant is revoked, PostgreSQL RLS immediately blocks access!
    with MigSession() as db:
        db.execute(
            text("UPDATE forum_moderators SET revoked_at = now() WHERE forum_id = :fid AND user_id = :uid"),
            {"fid": fid, "uid": mod_id},
        )
        db.commit()

    with AppSession() as db:
        set_rls_context(db, college_id=cid, current_user_id=mod_id)
        assert db.execute(text("SELECT id FROM chat_messages WHERE id = :mid"), {"mid": msg_id}).fetchall() == []
        db.rollback()

    mig_engine.dispose()
    app_engine.dispose()
