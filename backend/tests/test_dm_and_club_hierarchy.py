"""Comprehensive test suite for Parts 1-8 (Direct Messaging + Strict Club Hierarchy & Activities)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session
from starlette.websockets import WebSocketDisconnect

from app.core.database import SessionLocal, set_rls_context
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.stage1 import AuditLog, College, CollegeDomain, User, UserSession
from app.models.stage2 import ClubRole


def _make_user(
    db: Session,
    *,
    college: College,
    role: str,
    email: str,
    name: str,
    status: str = "active",
) -> tuple[User, dict[str, str], str]:
    u = User(
        college_id=college.id,
        email=email,
        name=name,
        password_hash=hash_password("StrongPass!123"),
        role=role,
        status=status,
        email_verified_at=datetime.now(UTC),
    )
    db.add(u)
    db.flush()
    sess = UserSession(
        user_id=u.id,
        refresh_token_hash=uuid.uuid4().hex + uuid.uuid4().hex,
        expires_at=datetime.now(UTC) + timedelta(days=7),
    )
    db.add(sess)
    db.flush()
    token, _exp = create_access_token(
        user_id=u.id,
        session_id=sess.id,
        role=u.role,
        college_id=college.id,
        status=u.status,
    )
    return u, {"Authorization": f"Bearer {token}"}, token


def _setup_world(db: Session):
    set_rls_context(db, is_system=True)
    c1 = College(name="DM Alpha University", slug=f"dm-alpha-{uuid.uuid4().hex[:6]}", is_active=True)
    c2 = College(name="DM Beta University", slug=f"dm-beta-{uuid.uuid4().hex[:6]}", is_active=True)
    db.add_all([c1, c2])
    db.flush()
    db.add_all(
        [
            CollegeDomain(college_id=c1.id, domain=f"{c1.slug}.edu", is_active=True, allowed_role="both"),
            CollegeDomain(college_id=c2.id, domain=f"{c2.slug}.edu", is_active=True, allowed_role="both"),
        ]
    )
    db.flush()

    admin, admin_h, admin_tok = _make_user(db, college=c1, role="college_admin", email=f"admin@{c1.slug}.edu", name="Admin One")
    fac1, fac1_h, fac1_tok = _make_user(db, college=c1, role="faculty", email=f"fac1@{c1.slug}.edu", name="Dr. Priya Coord")
    fac2, fac2_h, fac2_tok = _make_user(db, college=c1, role="faculty", email=f"fac2@{c1.slug}.edu", name="Dr. Arjun Advisor")
    fac3, fac3_h, fac3_tok = _make_user(db, college=c1, role="faculty", email=f"fac3@{c1.slug}.edu", name="Dr. Other Faculty")
    stu1, stu1_h, stu1_tok = _make_user(db, college=c1, role="student", email=f"ananya@{c1.slug}.edu", name="Ananya Student")
    stu2, stu2_h, stu2_tok = _make_user(db, college=c1, role="student", email=f"rohan@{c1.slug}.edu", name="Rohan Peer")
    stu3, stu3_h, stu3_tok = _make_user(db, college=c1, role="student", email=f"kiran@{c1.slug}.edu", name="Kiran Core")
    stu_off, stu_off_h, stu_off_tok = _make_user(db, college=c1, role="student", email=f"disabled@{c1.slug}.edu", name="Disabled User", status="disabled")
    other_stu, other_stu_h, other_stu_tok = _make_user(db, college=c2, role="student", email=f"beta@{c2.slug}.edu", name="Beta Outsider")
    db.commit()
    return {
        "c1": c1,
        "c2": c2,
        "admin": (admin, admin_h, admin_tok),
        "fac1": (fac1, fac1_h, fac1_tok),
        "fac2": (fac2, fac2_h, fac2_tok),
        "fac3": (fac3, fac3_h, fac3_tok),
        "stu1": (stu1, stu1_h, stu1_tok),
        "stu2": (stu2, stu2_h, stu2_tok),
        "stu3": (stu3, stu3_h, stu3_tok),
        "stu_off": (stu_off, stu_off_h, stu_off_tok),
        "other_stu": (other_stu, other_stu_h, other_stu_tok),
    }


def test_dm_full_lifecycle_security_and_rls():
    db_session = SessionLocal()
    client = TestClient(app)
    try:
        w = _setup_world(db_session)
        stu1, s1_h, s1_tok = w["stu1"]
        stu2, s2_h, _s2_tok = w["stu2"]
        stu3, s3_h, s3_tok = w["stu3"]
        fac1, f1_h, _ = w["fac1"]
        _admin, admin_h, _ = w["admin"]
        other_stu, other_h, _ = w["other_stu"]
        stu_off, off_h, _ = w["stu_off"]

        # 1. Search by name & email (never creates a conversation; excludes other college & disabled users)
        by_name = client.get("/api/v1/dm/search?q=Rohan", headers=s1_h)
        assert by_name.status_code == 200
        assert any(u["id"] == str(stu2.id) and u["dm_status"] == "none" for u in by_name.json())
        assert all("reg_number" not in u and "password" not in u for u in by_name.json())
        assert all(u["id"] != str(other_stu.id) and u["id"] != str(stu_off.id) for u in by_name.json())

        by_email = client.get(f"/api/v1/dm/search?q={fac1.email}", headers=s1_h)
        assert by_email.status_code == 200
        assert len(by_email.json()) == 1 and by_email.json()[0]["id"] == str(fac1.id)
        assert client.get("/api/v1/dm/threads", headers=s1_h).json() == []

        # 2. Send request with initial message; prevent duplicate & reverse simultaneous request
        req = client.post(
            "/api/v1/dm/requests",
            headers=s1_h,
            json={"recipient_user_id": str(stu2.id), "initial_message": "Hey Rohan, want to team up?"},
        )
        assert req.status_code == 201, req.text
        req_id = req.json()["id"]

        assert client.post("/api/v1/dm/requests", headers=s1_h, json={"recipient_user_id": str(stu2.id)}).status_code == 409
        assert client.post("/api/v1/dm/requests", headers=s2_h, json={"recipient_user_id": str(stu1.id)}).status_code == 409
        assert client.post("/api/v1/dm/requests", headers=s1_h, json={"recipient_user_id": str(stu_off.id)}).status_code == 404
        assert client.post("/api/v1/dm/requests", headers=s1_h, json={"recipient_user_id": str(other_stu.id)}).status_code == 404
        assert client.post("/api/v1/dm/requests", headers=s1_h, json={"recipient_user_id": str(stu1.id)}).status_code == 409

        # Before acceptance: sender cannot chat normally
        assert client.get("/api/v1/dm/threads", headers=s1_h).json() == []
        assert client.post(f"/api/v1/dm/requests/{req_id}/respond", headers=s1_h, json={"decision": "accepted"}).status_code == 403

        inbox = client.get("/api/v1/dm/requests?direction=incoming&status_filter=pending", headers=s2_h).json()
        assert len(inbox) == 1 and inbox[0]["initial_message"] == "Hey Rohan, want to team up?"

        # 3b. Cancel outgoing request (stu3 -> fac1) & report incoming request (stu3 -> stu2)
        cancel_req = client.post(
            "/api/v1/dm/requests",
            headers=s3_h,
            json={"recipient_user_id": str(fac1.id), "initial_message": "Will cancel"},
        ).json()
        assert client.post(f"/api/v1/dm/requests/{cancel_req['id']}/cancel", headers=f1_h).status_code == 403
        assert client.post(f"/api/v1/dm/requests/{cancel_req['id']}/cancel", headers=s3_h).status_code == 200

        rep_req = client.post(
            "/api/v1/dm/requests",
            headers=s3_h,
            json={"recipient_user_id": str(stu2.id), "initial_message": "Spam test"},
        ).json()
        # Non-recipient cannot report someone else's request
        assert client.post(f"/api/v1/dm/requests/{rep_req['id']}/report", headers=s1_h, json={"reason": "Not mine"}).status_code == 404
        rep_resp = client.post(
            f"/api/v1/dm/requests/{rep_req['id']}/report",
            headers=s2_h,
            json={"reason": "Unwanted spam message request"},
        )
        assert rep_resp.status_code == 201, rep_resp.text
        assert client.post(f"/api/v1/dm/requests/{rep_req['id']}/respond", headers=s2_h, json={"decision": "rejected"}).status_code == 200

        # 3. Reject workflow (stu1 -> fac1)
        rej_req = client.post(
            "/api/v1/dm/requests",
            headers=s1_h,
            json={"recipient_user_id": str(fac1.id), "initial_message": "Quick question"},
        ).json()
        rej = client.post(f"/api/v1/dm/requests/{rej_req['id']}/respond", headers=f1_h, json={"decision": "rejected"})
        assert rej.status_code == 200 and rej.json()["thread_id"] is None

        # 4. Accept request -> active 1:1 conversation with opening message
        acc = client.post(f"/api/v1/dm/requests/{req_id}/respond", headers=s2_h, json={"decision": "accepted"})
        assert acc.status_code == 200, acc.text
        thread_id = acc.json()["thread_id"]
        assert thread_id

        msgs = client.get(f"/api/v1/dm/threads/{thread_id}/messages", headers=s2_h).json()
        assert len(msgs) == 1 and msgs[0]["body"] == "Hey Rohan, want to team up?"

        m2 = client.post(f"/api/v1/dm/threads/{thread_id}/messages", headers=s2_h, json={"body": "Sure, let's build!"})
        assert m2.status_code == 201
        s1_threads = client.get("/api/v1/dm/threads", headers=s1_h).json()
        assert s1_threads[0]["unread_count"] >= 1
        assert client.post(f"/api/v1/dm/threads/{thread_id}/read", headers=s1_h).status_code == 200
        assert client.get("/api/v1/dm/threads", headers=s1_h).json()[0]["unread_count"] == 0

        # 5. Cross-user & cross-college access strictly blocked (thread ID alone grants NOTHING)
        assert client.get(f"/api/v1/dm/threads/{thread_id}/messages", headers=s3_h).status_code == 404
        assert client.post(f"/api/v1/dm/threads/{thread_id}/messages", headers=s3_h, json={"body": "Snoop"}).status_code == 404
        assert client.get(f"/api/v1/dm/threads/{thread_id}/messages", headers=admin_h).status_code == 404
        assert client.get(f"/api/v1/dm/threads/{thread_id}/messages", headers=other_h).status_code == 404

        # 6. WebSocket authorization: participant allowed, outsider & disabled rejected
        with client.websocket_connect(f"/api/v1/ws/dm/{thread_id}?token={s1_tok}") as ws:
            ws.send_text("ping")
        with (
            pytest.raises(WebSocketDisconnect),
            client.websocket_connect(f"/api/v1/ws/dm/{thread_id}?token={s3_tok}") as ws,
        ):
            ws.receive_text()
        with (
            pytest.raises(WebSocketDisconnect),
            client.websocket_connect(f"/api/v1/ws/dm/{thread_id}?token={w['stu_off'][2]}") as ws,
        ):
            ws.receive_text()

        # 7. PostgreSQL RLS isolation check directly against DB session (outsider sees 0 rows)
        db_session.execute(
            text(
                "SELECT set_config('app.is_system', 'false', true), "
                "set_config('app.current_college_id', :cid, true), "
                "set_config('app.current_user_id', :uid, true), "
                "set_config('app.current_user_role', 'student', true)"
            ),
            {"cid": str(w["c1"].id), "uid": str(stu3.id)},
        )
        assert db_session.execute(text("SELECT count(*) FROM dm_threads WHERE id = :tid"), {"tid": thread_id}).scalar() == 0
        assert db_session.execute(text("SELECT count(*) FROM chat_messages WHERE dm_thread_id = :tid"), {"tid": thread_id}).scalar() == 0
        assert db_session.execute(text("SELECT count(*) FROM dm_requests WHERE id = :rid"), {"rid": req_id}).scalar() == 0

        # 8. Block stops messaging & new requests immediately
        assert client.post(f"/api/v1/social/blocks/{stu1.id}", headers=s2_h).status_code == 200
        assert client.post(f"/api/v1/dm/threads/{thread_id}/messages", headers=s1_h, json={"body": "After block"}).status_code == 403
        assert client.post("/api/v1/dm/requests", headers=s1_h, json={"recipient_user_id": str(stu2.id)}).status_code == 403
        assert client.get("/api/v1/dm/threads", headers=s1_h).json()[0]["is_blocked"] is True
        assert client.get("/api/v1/dm/requests", headers=off_h).status_code == 403

        # 9. Audit logs recorded for request/accept/reject/cancel/report/block
        db_session.execute(text("SELECT set_config('app.is_system', 'true', true)"))
        actions = {r[0] for r in db_session.query(AuditLog.action).filter(AuditLog.college_id == w["c1"].id).all()}
        assert {
            "dm.request_sent",
            "dm.request_accepted",
            "dm.request_rejected",
            "dm.request_cancelled",
            "dm.request_reported",
            "social.user_blocked",
        } <= actions

        # 10. Real concurrency test: simultaneous accept + block on a fresh pair (stu3 -> fac2)
        import concurrent.futures

        fac2, f2_h, _ = w["fac2"]
        race_req = client.post(
            "/api/v1/dm/requests",
            headers=s3_h,
            json={"recipient_user_id": str(fac2.id), "initial_message": "Race check"},
        )
        assert race_req.status_code == 201
        race_id = race_req.json()["id"]

        def _do_accept():
            return TestClient(app).post(
                f"/api/v1/dm/requests/{race_id}/respond",
                headers=f2_h,
                json={"decision": "accepted"},
            )

        def _do_block():
            return TestClient(app).post(f"/api/v1/social/blocks/{stu3.id}", headers=f2_h)

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            f_acc = pool.submit(_do_accept)
            f_blk = pool.submit(_do_block)
            r_acc = f_acc.result()
            r_blk = f_blk.result()
        assert r_blk.status_code == 200
        assert r_acc.status_code in (200, 403, 409)
        # Either way, once block completes, stu3 MUST NOT be able to send messages.
        if r_acc.status_code == 200 and r_acc.json().get("thread_id"):
            tid = r_acc.json()["thread_id"]
            assert client.post(f"/api/v1/dm/threads/{tid}/messages", headers=s3_h, json={"body": "Blocked"}).status_code == 403
        else:
            assert client.post("/api/v1/dm/requests", headers=s3_h, json={"recipient_user_id": str(fac2.id)}).status_code == 403
    finally:
        db_session.close()


def test_club_creation_hierarchy_verticals_and_activities():
    db_session = SessionLocal()
    client = TestClient(app)
    try:
        w = _setup_world(db_session)
        _admin, admin_h, _ = w["admin"]
        fac1, f1_h, _ = w["fac1"]
        fac2, f2_h, _ = w["fac2"]
        fac3, f3_h, _ = w["fac3"]
        stu1, s1_h, _ = w["stu1"]
        stu2, s2_h, _ = w["stu2"]
        stu3, s3_h, _ = w["stu3"]

        # 1. Only college_admin creates clubs; self-appointment blocked; selected faculty get PENDING invitations
        assert client.post("/api/v1/manage/clubs", headers=f1_h, json={"name": "Rogue Club"}).status_code == 403
        assert (
            client.post(
                "/api/v1/manage/clubs",
                headers=admin_h,
                json={"name": "Self Appoint Club", "faculty_coordinator_ids": [str(_admin.id)]},
            ).status_code
            == 409
        )
        club_resp = client.post(
            "/api/v1/manage/clubs",
            headers=admin_h,
            json={
                "name": "Robotics Guild",
                "category": "Technical",
                "faculty_coordinator_ids": [str(fac1.id)],
                "faculty_advisor_ids": [str(fac2.id)],
            },
        )
        assert club_resp.status_code == 201, club_resp.text
        club_id = club_resp.json()["id"]

        # Admin can inspect club leadership, applications, handovers & pending invitations
        assert client.get(f"/api/v1/manage/clubs/{club_id}/invitations", headers=admin_h).status_code == 200
        assert client.get(f"/api/v1/manage/clubs/{club_id}/applications", headers=admin_h).status_code == 200
        assert client.get(f"/api/v1/manage/clubs/{club_id}/handovers", headers=admin_h).status_code == 200

        # Cancel pending invitation test (invite fac3 to club_id then cancel)
        temp_inv = client.post(
            f"/api/v1/manage/clubs/{club_id}/invitations",
            headers=admin_h,
            json={"to_user_id": str(fac3.id), "role": "faculty_advisor"},
        )
        assert temp_inv.status_code == 201
        assert client.post(f"/api/v1/manage/clubs/{club_id}/invitations/{temp_inv.json()['id']}/cancel", headers=admin_h).status_code == 200
        assert client.post(f"/api/v1/clubs/invitations/{temp_inv.json()['id']}/respond", headers=f3_h, json={"decision": "accepted"}).status_code == 409

        mems_before = client.get(f"/api/v1/manage/clubs/{club_id}/members", headers=admin_h).json()
        assert mems_before["total"] == 0
        assert (
            client.post(
                f"/api/v1/manage/clubs/{club_id}/invitations",
                headers=f1_h,
                json={"to_user_id": str(stu1.id), "role": "club_head"},
            ).status_code
            == 403
        )

        club_b = client.post(
            "/api/v1/manage/clubs",
            headers=admin_h,
            json={"name": "Drama Club", "category": "Cultural", "faculty_coordinator_ids": [str(fac3.id)]},
        ).json()
        club_b_id = club_b["id"]

        # 2. Faculty accept appointments (Coordinator vs Advisor remain distinct)
        f1_invs = client.get("/api/v1/clubs/my/invitations", headers=f1_h).json()
        assert len(f1_invs) == 1 and f1_invs[0]["role"] == "faculty_coordinator"
        assert client.post(f"/api/v1/clubs/invitations/{f1_invs[0]['id']}/respond", headers=f1_h, json={"decision": "accepted"}).status_code == 200

        f2_invs = client.get("/api/v1/clubs/my/invitations", headers=f2_h).json()
        assert len(f2_invs) == 1 and f2_invs[0]["role"] == "faculty_advisor"
        assert client.post(f"/api/v1/clubs/invitations/{f2_invs[0]['id']}/respond", headers=f2_h, json={"decision": "accepted"}).status_code == 200

        # Coordinator cannot appoint faculty without explicit delegation; advisor/unrelated/cross-club denied
        assert client.post(f"/api/v1/manage/clubs/{club_id}/invitations", headers=f1_h, json={"to_user_id": str(fac3.id), "role": "faculty_coordinator"}).status_code == 403
        assert client.post(f"/api/v1/manage/clubs/{club_id}/invitations", headers=f2_h, json={"to_user_id": str(stu1.id), "role": "club_head"}).status_code == 403
        assert client.post(f"/api/v1/manage/clubs/{club_id}/invitations", headers=f3_h, json={"to_user_id": str(stu1.id), "role": "club_head"}).status_code == 403
        assert client.post(f"/api/v1/manage/clubs/{club_b_id}/invitations", headers=f1_h, json={"to_user_id": str(stu1.id), "role": "club_head"}).status_code == 403

        # 3. Assigned Faculty Coordinator appoints Club Head (student accepts)
        head_inv = client.post(
            f"/api/v1/manage/clubs/{club_id}/invitations",
            headers=f1_h,
            json={"to_user_id": str(stu1.id), "role": "club_head"},
        )
        assert head_inv.status_code == 201, head_inv.text
        assert client.post(f"/api/v1/clubs/invitations/{head_inv.json()['id']}/respond", headers=s1_h, json={"decision": "accepted"}).status_code == 200

        prof = client.get("/api/v1/profile/me", headers=s1_h).json()
        assert prof["primary_role"] == "student"
        assert any(cp["role"] == "club_head" and cp["club_id"] == club_id for cp in prof["club_positions"])

        assert client.post("/api/v1/manage/clubs", headers=s1_h, json={"name": "Fake Club"}).status_code == 403
        assert client.post(f"/api/v1/manage/clubs/{club_id}/invitations", headers=s1_h, json={"to_user_id": str(stu2.id), "role": "club_head"}).status_code == 403
        assert client.post(f"/api/v1/manage/clubs/{club_id}/invitations", headers=s1_h, json={"to_user_id": str(fac3.id), "role": "faculty_advisor"}).status_code == 403

        # 4. Senior Core (no delegation) vs explicit create_activity delegation
        sc_inv = client.post(
            f"/api/v1/manage/clubs/{club_id}/invitations",
            headers=f1_h,
            json={"to_user_id": str(stu3.id), "role": "senior_core", "permissions_json": {}},
        )
        assert sc_inv.status_code == 201
        client.post(f"/api/v1/clubs/invitations/{sc_inv.json()['id']}/respond", headers=s3_h, json={"decision": "accepted"})

        start = (datetime.now(UTC) + timedelta(days=5)).isoformat()
        end = (datetime.now(UTC) + timedelta(days=5, hours=2)).isoformat()
        act_payload = {
            "club_id": club_id,
            "title": "ROS2 Workshop",
            "category": "Activity",
            "venue": "Lab 204",
            "delivery_mode": "hybrid",
            "eligibility_text": "Open to all engineering students",
            "start_at": start,
            "end_at": end,
            "capacity": 40,
        }
        assert client.post("/api/v1/events", headers=s2_h, json=act_payload).status_code == 403
        assert client.post("/api/v1/events", headers=s3_h, json=act_payload).status_code == 403

        ev1 = client.post("/api/v1/events", headers=f1_h, json=act_payload)
        assert ev1.status_code == 201, ev1.text
        assert ev1.json()["delivery_mode"] == "hybrid"
        assert ev1.json()["eligibility_text"] == "Open to all engineering students"

        from urllib.parse import quote

        conf_resp = client.get(
            f"/api/v1/events/check-conflicts?club_id={club_id}&venue=Lab+204&start_at={quote(start)}&end_at={quote(end)}",
            headers=s1_h,
        )
        assert conf_resp.status_code == 200, conf_resp.text
        conf = conf_resp.json()
        assert conf["has_conflicts"] is True
        assert "same_venue" in conf["conflicts"][0]["reasons"]
        assert "same_club" in conf["conflicts"][0]["reasons"]

        # Conflict override MUST provide a reason when an actual scheduling conflict exists (409 without reason)
        assert (
            client.post(
                "/api/v1/events",
                headers=s1_h,
                json={**act_payload, "title": "No Reason Conflict"},
            ).status_code
            == 409
        )
        ev2 = client.post(
            "/api/v1/events",
            headers=s1_h,
            json={**act_payload, "title": "Parallel Bot Build", "conflict_override_reason": "Separate workbench bay approved"},
        )
        assert ev2.status_code == 201, ev2.text

        set_rls_context(db_session, is_system=True)
        sc_role_id = (
            db_session.query(ClubRole.id)
            .filter(ClubRole.club_id == club_id, ClubRole.user_id == stu3.id, ClubRole.role == "senior_core")
            .scalar()
        )
        upd = client.patch(
            f"/api/v1/manage/clubs/{club_id}/roles/{sc_role_id}",
            headers=f1_h,
            json={"permissions_json": {"create_activity": True}},
        )
        assert upd.status_code == 200, upd.text
        ev3 = client.post(
            "/api/v1/events",
            headers=s3_h,
            json={
                **act_payload,
                "title": "Senior Core Build Jam",
                "start_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
                "end_at": (datetime.now(UTC) + timedelta(days=7, hours=2)).isoformat(),
            },
        )
        assert ev3.status_code == 201, ev3.text

        # 5. Club Head creates verticals & invites student; self-invite blocked; revocation immediate
        team = client.post(f"/api/v1/clubs/{club_id}/teams", headers=s1_h, json={"name": "Perception"})
        assert team.status_code == 201, team.text
        team_id = team.json()["id"]
        assert client.post(f"/api/v1/clubs/teams/{team_id}/invite", headers=s1_h, json={"user_id": str(stu1.id)}).status_code == 409
        assert (
            client.post(
                f"/api/v1/clubs/teams/{team_id}/invite",
                headers=s1_h,
                json={"user_id": str(stu2.id), "position": "vertical_head", "permissions_json": {"create_activity": True}},
            ).status_code
            == 201
        )
        t_invs = client.get("/api/v1/clubs/my/team-invitations", headers=s2_h).json()
        assert t_invs[0]["position"] == "vertical_head"
        assert client.post(f"/api/v1/clubs/teams/{team_id}/respond", headers=s2_h, json={"decision": "accepted"}).status_code == 200

        # Delegated Vertical Head (`manage_verticals` + `create_activity`) privilege escalation checks!
        team2 = client.post(f"/api/v1/clubs/{club_id}/teams", headers=s1_h, json={"name": "Controls"})
        assert team2.status_code == 201
        team2_id = team2.json()["id"]
        assert (
            client.patch(
                f"/api/v1/clubs/teams/{team_id}/members/{stu2.id}",
                headers=s1_h,
                json={"permissions_json": {"create_activity": True, "manage_verticals": True}},
            ).status_code
            == 200
        )
        # Delegated Vertical Head CANNOT invite into another vertical (Controls)
        assert (
            client.post(
                f"/api/v1/clubs/teams/{team2_id}/invite",
                headers=s2_h,
                json={"user_id": str(stu3.id)},
            ).status_code
            == 403
        )
        # Delegated Vertical Head CANNOT grant flags they don't hold (e.g., scan_qr / review_applications)
        assert (
            client.post(
                f"/api/v1/clubs/teams/{team_id}/invite",
                headers=s2_h,
                json={"user_id": str(stu3.id), "permissions_json": {"scan_qr": True}},
            ).status_code
            == 403
        )
        # Delegated Vertical Head CAN invite with subset of own permissions (create_activity)
        assert (
            client.post(
                f"/api/v1/clubs/teams/{team_id}/invite",
                headers=s2_h,
                json={"user_id": str(stu3.id), "permissions_json": {"create_activity": True}},
            ).status_code
            == 201
        )
        # Remove vertical member -> immediate revocation of vertical forum & delegated permissions
        assert client.delete(f"/api/v1/clubs/teams/{team_id}/members/{stu2.id}", headers=s1_h).status_code == 200
        assert client.post("/api/v1/events", headers=s2_h, json={**act_payload, "title": "After Vert Revoke"}).status_code == 403
        assert client.get(f"/api/v1/forums/{team.json()['forum_id']}/messages", headers=s2_h).status_code == 404

        assert client.delete(f"/api/v1/manage/clubs/{club_id}/roles/{sc_role_id}", headers=f1_h).status_code == 200
        assert client.post("/api/v1/events", headers=s3_h, json={**act_payload, "title": "Should Fail"}).status_code == 403
        prof_after = client.get("/api/v1/profile/me", headers=s3_h).json()
        assert all(cp["role"] != "senior_core" for cp in prof_after["club_positions"])
        assert any(hp["role"] == "senior_core" for hp in prof_after["historical_club_positions"])
    finally:
        db_session.close()
