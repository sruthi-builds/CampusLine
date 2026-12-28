"""Regression tests covering all defects identified and fixed in the end-to-end audit.

Covers:
1. Deterministic FIFO waitlist promotion even when registrations share the exact same timestamp tick,
   plus idempotent worker expiration (`release_expired_reservations_and_waitlist`) with row locking.
2. Event deletion vs cancellation: hard-delete when 0 registrations; soft-cancel when registrations
   exist revokes active `event_scanners` and notifies affected registrants (`event_cancelled`).
3. Payment state-machine guards:
   - `POST /payments/fail` rejects `refunded` / `expired` with 409 and is idempotent on `failed`.
   - `POST /payments/fest-fail` rejects `refunded` / `cancelled` with 409 and is idempotent on `expired`.
   - `POST /payments/webhook` `payment.failed` never overwrites `refunded` / `expired` orders.
4. `POST /reports/message` enforces forum-type and participant access checks:
   - Staff (faculty / college_admin) cannot report Open Club Forum messages (404).
   - Club Head cannot report messages in an unjoined team forum (404).
   - Club Head cannot report messages in `college_faculty` forum (404).
   - Legitimate joined forum member can report another member's message (201).
5. Deactivation & graduation scanner revocation:
   - `POST /founder/users/{id}/disable` revokes active `event_scanners`.
   - `POST /college-admin/faculty/{id}/deactivate` revokes active `event_scanners`.
   - `run_graduation_sweep` revokes active `event_scanners` for graduated students.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.config import get_settings
from app.core.database import set_rls_context
from app.core.rate_limit import clear_rate_limits
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import College, Notification, StudentProfile, User
from app.models.stage2 import Club, ClubRole, ClubTeam, ClubTeamMember
from app.models.stage3 import Event, EventRegistration, EventScanner, PaymentOrder
from app.models.stage4 import ChatMessage, Fest, FestPass, FestPassPurchase, Forum, ForumMember
from app.worker import release_expired_reservations_and_waitlist, run_graduation_sweep

pytestmark = pytest.mark.skipif(
    not os.environ.get("TEST_DATABASE_MIGRATION_URL"),
    reason="TEST_DATABASE_MIGRATION_URL not set",
)


def _login(client: TestClient, email: str, password: str) -> dict[str, str]:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, f"Login failed for {email}: {r.text}"
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _sign_webhook(raw_body: bytes) -> str:
    sec = (get_settings().razorpay_webhook_secret or "rzp_webhook_dev_secret_campusline").encode("utf-8")
    return hmac.new(sec, raw_body, hashlib.sha256).hexdigest()


def _make_session():
    eng = create_engine(os.environ["TEST_DATABASE_MIGRATION_URL"], future=True)
    return eng, sessionmaker(bind=eng, future=True)


def test_waitlist_fifo_monotonic_and_idempotent_worker_sweep():
    eng, Session = _make_session()
    pw = "AuditPass!2345"
    tag = uuid.uuid4().hex[:6]
    now = datetime.now(UTC)

    try:
        with Session() as db:
            set_rls_context(db, is_system=True)
            col = College(slug=f"wl-{tag}", name="Waitlist College", timezone="Asia/Kolkata", is_active=True)
            db.add(col)
            db.flush()

            def mk(email: str, name: str, role: str) -> User:
                u = User(
                    college_id=col.id,
                    email=email,
                    name=name,
                    password_hash=hash_password(pw),
                    role=role,
                    status="active",
                    email_verified_at=now,
                )
                db.add(u)
                db.flush()
                return u

            fac = mk(f"fac-{tag}@wl.edu", "WL Fac", "faculty")
            s1 = mk(f"s1-{tag}@wl.edu", "S1", "student")
            s2 = mk(f"s2-{tag}@wl.edu", "S2", "student")
            s3 = mk(f"s3-{tag}@wl.edu", "S3", "student")

            club = Club(
                college_id=col.id, name="WL Club", slug=f"wl-club-{tag}", category="Tech", created_by_user_id=fac.id
            )
            db.add(club)
            db.flush()
            db.add(ClubRole(college_id=col.id, club_id=club.id, user_id=fac.id, role="faculty_coordinator"))
            ev = Event(
                college_id=col.id,
                club_id=club.id,
                title="Single Seat FIFO",
                category="Tech",
                venue="Room 1",
                start_at=now + timedelta(days=3),
                end_at=now + timedelta(days=3, hours=2),
                capacity=1,
                price_paise=10000,
                waitlist_enabled=True,
                is_published=True,
                created_by_user_id=fac.id,
            )
            db.add(ev)
            db.commit()
            ids = {"ev": ev.id, "s1": s1.email, "s2": s2.email, "s3": s3.email, "s2_id": s2.id, "s3_id": s3.id}

        client = TestClient(app)
        clear_rate_limits()
        h1 = _login(client, ids["s1"], pw)
        h2 = _login(client, ids["s2"], pw)
        h3 = _login(client, ids["s3"], pw)

        # Register s1 (pending_payment), s2 (waitlisted), s3 (waitlisted) back-to-back.
        r1 = client.post(f"/api/v1/events/{ids['ev']}/register", headers=h1, json={})
        r2 = client.post(f"/api/v1/events/{ids['ev']}/register", headers=h2, json={})
        r3 = client.post(f"/api/v1/events/{ids['ev']}/register", headers=h3, json={})
        assert r1.status_code == 201 and r1.json()["status"] == "pending_payment"
        assert r2.status_code == 201 and r2.json()["status"] == "waitlisted"
        assert r3.status_code == 201 and r3.json()["status"] == "waitlisted"

        # Verify strictly monotonic created_at timestamps across all 3 registrations.
        with Session() as db:
            set_rls_context(db, is_system=True)
            reg_rows = (
                db.query(EventRegistration)
                .filter(EventRegistration.event_id == ids["ev"])
                .order_by(EventRegistration.created_at.asc())
                .all()
            )
            assert len(reg_rows) == 3
            assert reg_rows[0].created_at < reg_rows[1].created_at < reg_rows[2].created_at
            # Expire s1's reservation and run worker sweep twice -> only s2 offered, never s3.
            reg_rows[0].reservation_expires_at = datetime.now(UTC) - timedelta(minutes=5)
            db.commit()

            first_released = release_expired_reservations_and_waitlist(db)
            second_released = release_expired_reservations_and_waitlist(db)
            assert first_released == 1
            assert second_released == 0

            r2_after = db.query(EventRegistration).filter(EventRegistration.id == reg_rows[1].id).one()
            r3_after = db.query(EventRegistration).filter(EventRegistration.id == reg_rows[2].id).one()
            assert r2_after.status == "waitlist_offered"
            assert r3_after.status == "waitlisted"
    finally:
        eng.dispose()


def test_event_delete_vs_cancel_revokes_scanners_and_notifies_registrants():
    eng, Session = _make_session()
    pw = "AuditPass!2345"
    tag = uuid.uuid4().hex[:6]
    now = datetime.now(UTC)

    try:
        with Session() as db:
            set_rls_context(db, is_system=True)
            col = College(slug=f"evc-{tag}", name="Cancel College", timezone="Asia/Kolkata", is_active=True)
            db.add(col)
            db.flush()

            def mk(email: str, name: str, role: str) -> User:
                u = User(
                    college_id=col.id,
                    email=email,
                    name=name,
                    password_hash=hash_password(pw),
                    role=role,
                    status="active",
                    email_verified_at=now,
                )
                db.add(u)
                db.flush()
                return u

            fac = mk(f"fac-{tag}@evc.edu", "EVC Fac", "faculty")
            stu = mk(f"stu-{tag}@evc.edu", "EVC Stu", "student")
            scanner_u = mk(f"sc-{tag}@evc.edu", "EVC Scanner", "student")
            club = Club(
                college_id=col.id, name="EVC Club", slug=f"evc-club-{tag}", category="Tech", created_by_user_id=fac.id
            )
            db.add(club)
            db.flush()
            db.add(ClubRole(college_id=col.id, club_id=club.id, user_id=fac.id, role="faculty_coordinator"))

            ev_empty = Event(
                college_id=col.id,
                club_id=club.id,
                title="Empty Event",
                category="Tech",
                venue="Hall A",
                start_at=now + timedelta(days=5),
                end_at=now + timedelta(days=5, hours=2),
                capacity=10,
                is_published=True,
                created_by_user_id=fac.id,
            )
            ev_booked = Event(
                college_id=col.id,
                club_id=club.id,
                title="Booked Event",
                category="Tech",
                venue="Hall B",
                start_at=now + timedelta(days=6),
                end_at=now + timedelta(days=6, hours=2),
                capacity=10,
                is_published=True,
                created_by_user_id=fac.id,
            )
            db.add_all([ev_empty, ev_booked])
            db.flush()
            db.add(
                EventScanner(
                    college_id=col.id, event_id=ev_booked.id, user_id=scanner_u.id, assigned_by_user_id=fac.id
                )
            )
            db.commit()
            ids = {
                "fac": fac.email,
                "stu": stu.email,
                "stu_id": stu.id,
                "ev_empty": ev_empty.id,
                "ev_booked": ev_booked.id,
                "scanner_id": scanner_u.id,
            }

        client = TestClient(app)
        clear_rate_limits()
        h_fac = _login(client, ids["fac"], pw)
        h_stu = _login(client, ids["stu"], pw)

        # Hard delete when 0 registrations.
        del_empty = client.delete(f"/api/v1/events/{ids['ev_empty']}", headers=h_fac)
        assert del_empty.status_code == 200 and del_empty.json()["result"] == "deleted"

        # Register student on booked event, then soft-cancel it.
        reg = client.post(f"/api/v1/events/{ids['ev_booked']}/register", headers=h_stu, json={})
        assert reg.status_code == 201 and reg.json()["status"] == "confirmed"
        cancel = client.delete(f"/api/v1/events/{ids['ev_booked']}", headers=h_fac)
        assert cancel.status_code == 200 and cancel.json()["result"] == "cancelled"

        with Session() as db:
            set_rls_context(db, is_system=True)
            assert db.query(Event).filter(Event.id == ids["ev_empty"]).first() is None
            ev_row = db.query(Event).filter(Event.id == ids["ev_booked"]).one()
            assert ev_row.is_cancelled is True and ev_row.is_published is False
            sc_row = (
                db.query(EventScanner)
                .filter(EventScanner.event_id == ids["ev_booked"], EventScanner.user_id == ids["scanner_id"])
                .one()
            )
            assert sc_row.revoked_at is not None
            notif = (
                db.query(Notification)
                .filter(Notification.user_id == ids["stu_id"], Notification.category == "event_cancelled")
                .first()
            )
            assert notif is not None
    finally:
        eng.dispose()


def test_payment_state_machine_guards_and_webhook_no_overwrite():
    eng, Session = _make_session()
    pw = "AuditPass!2345"
    tag = uuid.uuid4().hex[:6]
    now = datetime.now(UTC)

    try:
        with Session() as db:
            set_rls_context(db, is_system=True)
            col = College(slug=f"pay-{tag}", name="Pay College", timezone="Asia/Kolkata", is_active=True)
            db.add(col)
            db.flush()

            fac = User(
                college_id=col.id,
                email=f"fac-{tag}@pay.edu",
                name="Pay Fac",
                password_hash=hash_password(pw),
                role="faculty",
                status="active",
                email_verified_at=now,
            )
            stu = User(
                college_id=col.id,
                email=f"stu-{tag}@pay.edu",
                name="Pay Stu",
                password_hash=hash_password(pw),
                role="student",
                status="active",
                email_verified_at=now,
            )
            db.add_all([fac, stu])
            db.flush()

            club = Club(
                college_id=col.id, name="Pay Club", slug=f"pay-club-{tag}", category="Tech", created_by_user_id=fac.id
            )
            db.add(club)
            db.flush()
            ev = Event(
                college_id=col.id,
                club_id=club.id,
                title="Paid Event",
                category="Tech",
                venue="Room 2",
                start_at=now + timedelta(days=4),
                end_at=now + timedelta(days=4, hours=2),
                capacity=5,
                price_paise=50000,
                is_published=True,
                created_by_user_id=fac.id,
            )
            db.add(ev)
            db.flush()

            def mk_order(status_val: str, suffix: str) -> str:
                reg = EventRegistration(
                    college_id=col.id,
                    event_id=ev.id,
                    user_id=stu.id,
                    status="cancelled" if status_val == "refunded" else status_val if status_val in ("expired",) else "pending_payment",
                    amount_paise=50000,
                )
                db.add(reg)
                db.flush()
                oid = f"order_audit_{tag}_{suffix}"
                db.add(
                    PaymentOrder(
                        college_id=col.id,
                        registration_id=reg.id,
                        user_id=stu.id,
                        provider="demo_test",
                        provider_order_id=oid,
                        amount_paise=50000,
                        status=status_val,
                    )
                )
                return oid

            oid_refunded = mk_order("refunded", "ref")
            oid_expired = mk_order("expired", "exp")
            oid_failed = mk_order("failed", "fail")

            fest = Fest(
                college_id=col.id,
                name="Audit Fest",
                start_at=now + timedelta(days=10),
                end_at=now + timedelta(days=12),
                is_published=True,
                created_by_user_id=fac.id,
            )
            db.add(fest)
            db.flush()
            def mk_fp(status_val: str, suffix: str) -> str:
                fp_i = FestPass(college_id=col.id, fest_id=fest.id, name=f"Pass {suffix}", price_paise=20000)
                db.add(fp_i)
                db.flush()
                oid = f"order_fp_{tag}_{suffix}"
                db.add(
                    FestPassPurchase(
                        college_id=col.id,
                        pass_id=fp_i.id,
                        user_id=stu.id,
                        status=status_val,
                        amount_paise=20000,
                        provider_order_id=oid,
                    )
                )
                return oid

            foid_ref = mk_fp("refunded", "ref")
            foid_can = mk_fp("cancelled", "can")
            foid_exp = mk_fp("expired", "exp")
            db.commit()
            stu_email = stu.email

        client = TestClient(app)
        clear_rate_limits()
        h_stu = _login(client, stu_email, pw)

        assert client.post("/api/v1/payments/fail", headers=h_stu, json={"provider_order_id": oid_refunded}).status_code == 409
        assert client.post("/api/v1/payments/fail", headers=h_stu, json={"provider_order_id": oid_expired}).status_code == 409
        r_idem = client.post("/api/v1/payments/fail", headers=h_stu, json={"provider_order_id": oid_failed})
        assert r_idem.status_code == 200 and r_idem.json()["status"] == "failed" and r_idem.json()["seat_released"] is False

        assert client.post("/api/v1/payments/fest-fail", headers=h_stu, json={"provider_order_id": foid_ref}).status_code == 409
        assert client.post("/api/v1/payments/fest-fail", headers=h_stu, json={"provider_order_id": foid_can}).status_code == 409
        rf_idem = client.post("/api/v1/payments/fest-fail", headers=h_stu, json={"provider_order_id": foid_exp})
        assert rf_idem.status_code == 200 and rf_idem.json()["status"] == "expired" and rf_idem.json()["seat_released"] is False

        # Webhook payment.failed MUST NOT overwrite refunded order.
        raw = json.dumps(
            {
                "event": "payment.failed",
                "payload": {"payment": {"entity": {"order_id": oid_refunded, "id": f"pay_{tag}"}}},
            }
        ).encode("utf-8")
        wh = client.post(
            "/api/v1/payments/webhook",
            content=raw,
            headers={
                "Content-Type": "application/json",
                "X-Razorpay-Signature": _sign_webhook(raw),
                "X-Razorpay-Event-Id": f"evt_audit_{tag}_1",
            },
        )
        assert wh.status_code == 200
        with Session() as db:
            set_rls_context(db, is_system=True)
            assert db.query(PaymentOrder).filter(PaymentOrder.provider_order_id == oid_refunded).one().status == "refunded"
    finally:
        eng.dispose()


def test_report_message_enforces_forum_type_and_participant_checks():
    eng, Session = _make_session()
    pw = "AuditPass!2345"
    tag = uuid.uuid4().hex[:6]
    now = datetime.now(UTC)

    try:
        with Session() as db:
            set_rls_context(db, is_system=True)
            col = College(slug=f"rpt-{tag}", name="Report College", timezone="Asia/Kolkata", is_active=True)
            db.add(col)
            db.flush()

            def mk(email: str, name: str, role: str) -> User:
                u = User(
                    college_id=col.id,
                    email=email,
                    name=name,
                    password_hash=hash_password(pw),
                    role=role,
                    status="active",
                    email_verified_at=now,
                )
                db.add(u)
                db.flush()
                return u

            fac = mk(f"fac-{tag}@rpt.edu", "Rpt Fac", "faculty")
            head = mk(f"head-{tag}@rpt.edu", "Rpt Head", "student")
            stu1 = mk(f"s1-{tag}@rpt.edu", "Rpt S1", "student")
            stu2 = mk(f"s2-{tag}@rpt.edu", "Rpt S2", "student")

            club = Club(
                college_id=col.id, name="Rpt Club", slug=f"rpt-club-{tag}", category="Tech", created_by_user_id=fac.id
            )
            db.add(club)
            db.flush()
            db.add(ClubRole(college_id=col.id, club_id=club.id, user_id=fac.id, role="faculty_coordinator"))
            db.add(ClubRole(college_id=col.id, club_id=club.id, user_id=head.id, role="club_head"))

            open_f = Forum(
                college_id=col.id,
                club_id=club.id,
                name="Open Club Forum",
                visibility="public",
                forum_type="general",
                created_by_user_id=fac.id,
            )
            team = ClubTeam(college_id=col.id, club_id=club.id, name="Secret Team", created_by_user_id=fac.id)
            db.add_all([open_f, team])
            db.flush()
            team_f = Forum(
                college_id=col.id,
                club_id=club.id,
                team_id=team.id,
                name="Secret Team Forum",
                visibility="private_hidden",
                forum_type="team",
                created_by_user_id=fac.id,
            )
            fac_f = Forum(
                college_id=col.id,
                club_id=None,
                name="College Faculty Forum",
                visibility="private_hidden",
                forum_type="college_faculty",
                created_by_user_id=fac.id,
            )
            db.add_all([team_f, fac_f])
            db.flush()
            db.add_all(
                [
                    ForumMember(forum_id=open_f.id, user_id=stu1.id, college_id=col.id, role="member"),
                    ForumMember(forum_id=open_f.id, user_id=stu2.id, college_id=col.id, role="member"),
                    ForumMember(forum_id=team_f.id, user_id=stu1.id, college_id=col.id, role="member"),
                    ClubTeamMember(
                        team_id=team.id,
                        user_id=stu1.id,
                        college_id=col.id,
                        status="accepted",
                        position="vertical_member",
                        invited_by_user_id=fac.id,
                        responded_at=now,
                    ),
                    ForumMember(forum_id=fac_f.id, user_id=fac.id, college_id=col.id, role="member"),
                ]
            )
            msg_open = ChatMessage(college_id=col.id, forum_id=open_f.id, sender_user_id=stu1.id, body="Hello open")
            msg_team = ChatMessage(college_id=col.id, forum_id=team_f.id, sender_user_id=stu1.id, body="Team secret")
            msg_fac = ChatMessage(college_id=col.id, forum_id=fac_f.id, sender_user_id=fac.id, body="Faculty only")
            db.add_all([msg_open, msg_team, msg_fac])
            db.commit()
            ids = {
                "fac": fac.email,
                "head": head.email,
                "stu2": stu2.email,
                "msg_open": str(msg_open.id),
                "msg_team": str(msg_team.id),
                "msg_fac": str(msg_fac.id),
            }

        client = TestClient(app)
        clear_rate_limits()
        h_fac = _login(client, ids["fac"], pw)
        h_head = _login(client, ids["head"], pw)
        h_stu2 = _login(client, ids["stu2"], pw)

        # Faculty cannot report Open Club Forum message.
        assert client.post("/api/v1/reports/message", headers=h_fac, json={"message_id": ids["msg_open"], "reason": "Test"}).status_code == 404
        # Club Head cannot report unjoined team forum message or college_faculty message.
        assert client.post("/api/v1/reports/message", headers=h_head, json={"message_id": ids["msg_team"], "reason": "Test"}).status_code == 404
        assert client.post("/api/v1/reports/message", headers=h_head, json={"message_id": ids["msg_fac"], "reason": "Test"}).status_code == 404
        # Joined student can legitimately report another member's message in Open Club Forum.
        ok = client.post("/api/v1/reports/message", headers=h_stu2, json={"message_id": ids["msg_open"], "reason": "Harassment"})
        assert ok.status_code == 201 and ok.json()["status"] == "open"
    finally:
        eng.dispose()


def test_disable_deactivate_and_graduation_revoke_event_scanners():
    eng, Session = _make_session()
    pw = "AuditPass!2345"
    tag = uuid.uuid4().hex[:6]
    now = datetime.now(UTC)

    try:
        with Session() as db:
            set_rls_context(db, is_system=True)
            col = College(slug=f"scn-{tag}", name="Scanner Revoke College", timezone="Asia/Kolkata", is_active=True)
            db.add(col)
            db.flush()

            founder = User(
                college_id=None,
                email=f"founder-{tag}@campusline.edu",
                name="Founder",
                password_hash=hash_password(pw),
                role="founder",
                status="active",
                email_verified_at=now,
            )
            admin = User(
                college_id=col.id,
                email=f"admin-{tag}@scn.edu",
                name="Admin",
                password_hash=hash_password(pw),
                role="college_admin",
                status="active",
                is_college_admin=True,
                email_verified_at=now,
            )
            fac1 = User(
                college_id=col.id,
                email=f"fac1-{tag}@scn.edu",
                name="Fac 1",
                password_hash=hash_password(pw),
                role="faculty",
                status="active",
                email_verified_at=now,
            )
            stu_disable = User(
                college_id=col.id,
                email=f"stud-{tag}@scn.edu",
                name="Stu Disable",
                password_hash=hash_password(pw),
                role="student",
                status="active",
                email_verified_at=now,
            )
            stu_grad = User(
                college_id=col.id,
                email=f"stug-{tag}@scn.edu",
                name="Stu Grad",
                password_hash=hash_password(pw),
                role="student",
                status="active",
                email_verified_at=now,
            )
            db.add_all([founder, admin, fac1, stu_disable, stu_grad])
            db.flush()
            db.add(
                StudentProfile(
                    user_id=stu_grad.id,
                    college_id=col.id,
                    reg_number=f"GRAD-{tag}",
                    batch="2020-2024",
                    grad_year=now.year - 1,
                    stream="CSE",
                )
            )
            club = Club(
                college_id=col.id, name="SCN Club", slug=f"scn-club-{tag}", category="Tech", created_by_user_id=admin.id
            )
            db.add(club)
            db.flush()
            ev = Event(
                college_id=col.id,
                club_id=club.id,
                title="Scanner Event",
                category="Tech",
                venue="Room 3",
                start_at=now + timedelta(days=2),
                end_at=now + timedelta(days=2, hours=2),
                capacity=20,
                is_published=True,
                created_by_user_id=admin.id,
            )
            db.add(ev)
            db.flush()
            db.add_all(
                [
                    EventScanner(college_id=col.id, event_id=ev.id, user_id=fac1.id, assigned_by_user_id=admin.id),
                    EventScanner(college_id=col.id, event_id=ev.id, user_id=stu_disable.id, assigned_by_user_id=admin.id),
                    EventScanner(college_id=col.id, event_id=ev.id, user_id=stu_grad.id, assigned_by_user_id=admin.id),
                ]
            )
            db.commit()
            ids = {
                "founder": founder.email,
                "admin": admin.email,
                "fac1_id": fac1.id,
                "stu_disable_id": stu_disable.id,
                "stu_grad_id": stu_grad.id,
                "ev_id": ev.id,
            }

        client = TestClient(app)
        clear_rate_limits()
        h_founder = _login(client, ids["founder"], pw)
        h_admin = _login(client, ids["admin"], pw)

        # 1. Founder disables student -> scanner revoked.
        r_dis = client.post(
            f"/api/v1/founder/users/{ids['stu_disable_id']}/disable",
            headers=h_founder,
            json={"reason": "Policy violation test"},
        )
        assert r_dis.status_code == 200

        # 2. College admin deactivates faculty -> scanner revoked.
        r_deact = client.post(
            f"/api/v1/college-admin/faculty/{ids['fac1_id']}/deactivate",
            headers=h_admin,
            json={"reason": "Left institution test"},
        )
        assert r_deact.status_code == 200

        # 3. Graduation sweep disables past-grad student -> scanner revoked.
        with Session() as db:
            swept = run_graduation_sweep(db)
            assert swept >= 1

            set_rls_context(db, is_system=True)
            for uid in (ids["stu_disable_id"], ids["fac1_id"], ids["stu_grad_id"]):
                sc = (
                    db.query(EventScanner)
                    .filter(EventScanner.event_id == ids["ev_id"], EventScanner.user_id == uid)
                    .one()
                )
                assert sc.revoked_at is not None, f"Scanner assignment not revoked for {uid}"
    finally:
        eng.dispose()
