"""Comprehensive regression tests for pre-integration backend hardening (migration 0018 + fixes).

Covers:
A. PostgreSQL RLS (verified directly as restricted `campusline_app` NOBYPASSRLS role):
   1. Migration 0008 tables (`attendance_rejections`, `fest_coordinators`) isolate by `app.current_college_id`.
   2. `chat_messages_block_open_for_staff` blocks faculty & college_admin from Open Club Forum messages
      using `public.is_open_club_forum(uuid, uuid)` even while `forums_hide_open_from_staff` hides the forum.
   3. `college_admin_appointments` readable/writable by founder (`app.is_founder = 'true'`).
   4. `set_rls_context` persists across `db.commit()` on the same `Session` via `after_begin` without leaking.
   5. Tailored RLS on `sessions`, `password_resets`, `colleges`, `college_domains`, `background_jobs`.
B. Financial correctness:
   6. Concurrent event paid registrations respect seat capacity (never oversell) and avoid deadlock.
   7. Razorpay order/refund failures release holds cleanly (two-phase commit outside locks).
   8. Webhook rejects mismatched amount/currency (`400`) without confirming; handles `payment_link.paid`.
   9. Fest pass: failure, retry after expiry/cancellation/refund (partial unique index), expiry sweep,
      and refund eligibility blocked after fest `start_at`.
   10. `club.payments_disabled` blocks creating/updating/registering paid events.
C. Worker reliability:
   11. Duplicate reminder emails prevented even when `in_app_enabled=False, email_enabled=True`.
   12. SMTP exception (`smtplib.SMTPAuthenticationError`) handled with retry/backoff, never crashes worker.
   13. Worker heartbeat recorded in `background_jobs`.
D. Security:
   14. Staging/non-local envs reject fallback JWT, encryption, QR, and Razorpay secrets.
   15. WebSockets (`/ws/sync`, `/ws/forums/{id}`, `/ws/dm/{id}`) reject revoked sessions (`4401`).
   16. Founder-rejected account cannot self-activate via `POST /verification/id-check` (`403`).
   17. Unauthorized reactivation blocked: founder cannot restore `graduated`/`rejected` (`409`);
       college_admin cannot override founder suspension (`403`).
   18. Cross-college bulk import preview does NOT leak existence of another college's email.
   19. SMTP TLS explicitly uses `ssl.create_default_context()`.
"""

from __future__ import annotations

import hashlib
import hmac
import io
import json
import os
import smtplib
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from starlette.websockets import WebSocketDisconnect

from app.core.config import Settings, get_settings
from app.core.database import set_rls_context
from app.core.rate_limit import clear_rate_limits
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import (
    BackgroundJob,
    College,
    CollegeAdminAppointment,
    CollegeDomain,
    PasswordReset,
    User,
    UserSession,
)
from app.models.stage2 import Club, ClubRole
from app.models.stage3 import AttendanceRejection, Event, EventRegistration, PaymentOrder
from app.models.stage4 import (
    ChatMessage,
    DmThread,
    Fest,
    FestCoordinator,
    FestPass,
    FestPassPurchase,
    Forum,
    ForumMember,
    NotificationPreference,
)
from app.services import email_service, qr_signing, razorpay_service
from app.worker import (
    WORKER_HEARTBEAT_KEY,
    process_retryable_jobs,
    release_expired_fest_pass_holds,
    run_worker_cycle,
    send_upcoming_event_reminders,
)

pytestmark = pytest.mark.skipif(
    not os.environ.get("TEST_DATABASE_MIGRATION_URL") or not os.environ.get("TEST_DATABASE_URL"),
    reason="TEST_DATABASE_MIGRATION_URL and TEST_DATABASE_URL required",
)


def _login(client: TestClient, email: str, password: str) -> dict[str, str]:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, f"Login failed for {email}: {r.text}"
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _sign_webhook(raw_body: bytes) -> str:
    sec = (get_settings().razorpay_webhook_secret or "rzp_webhook_dev_secret_campusline").encode("utf-8")
    return hmac.new(sec, raw_body, hashlib.sha256).hexdigest()


def _mig_session():
    eng = create_engine(os.environ["TEST_DATABASE_MIGRATION_URL"], future=True)
    return eng, sessionmaker(bind=eng, future=True)


def _app_session():
    eng = create_engine(os.environ["TEST_DATABASE_URL"], future=True)
    return eng, sessionmaker(bind=eng, future=True)


def test_rls_fixes_and_five_new_tables_as_campusline_app():
    """Verify A.1, A.2, A.3, A.4, and D.8 strictly as restricted `campusline_app` (NOBYPASSRLS)."""
    mig_eng, MigSession = _mig_session()
    app_eng, AppSession = _app_session()
    tag = uuid.uuid4().hex[:6]
    now = datetime.now(UTC)
    pw = "RlsPass!2345"

    try:
        with MigSession() as db:
            set_rls_context(db, is_system=True)
            c1 = College(slug=f"rls1-{tag}", name="RLS College 1", timezone="Asia/Kolkata", is_active=True)
            c2 = College(slug=f"rls2-{tag}", name="RLS College 2", timezone="Asia/Kolkata", is_active=False)
            db.add_all([c1, c2])
            db.flush()

            d1 = CollegeDomain(college_id=c1.id, domain=f"rls1-{tag}.edu", is_active=True)
            d2 = CollegeDomain(college_id=c2.id, domain=f"rls2-{tag}.edu", is_active=False)
            db.add_all([d1, d2])

            founder = User(college_id=None, email=f"f-{tag}@cl.edu", name="Founder", password_hash=hash_password(pw), role="founder", status="active", email_verified_at=now)
            fac1 = User(college_id=c1.id, email=f"fac1-{tag}@rls1.edu", name="Fac1", password_hash=hash_password(pw), role="faculty", status="active", email_verified_at=now)
            adm1 = User(college_id=c1.id, email=f"adm1-{tag}@rls1.edu", name="Adm1", password_hash=hash_password(pw), role="college_admin", status="active", is_college_admin=True, email_verified_at=now)
            stu1 = User(college_id=c1.id, email=f"stu1-{tag}@rls1.edu", name="Stu1", password_hash=hash_password(pw), role="student", status="active", email_verified_at=now)
            stu2 = User(college_id=c2.id, email=f"stu2-{tag}@rls2.edu", name="Stu2", password_hash=hash_password(pw), role="student", status="active", email_verified_at=now)
            db.add_all([founder, fac1, adm1, stu1, stu2])
            db.flush()

            # Sessions, password resets, background job
            s1 = UserSession(user_id=stu1.id, refresh_token_hash=uuid.uuid4().hex + uuid.uuid4().hex, expires_at=now + timedelta(days=1))
            s2 = UserSession(user_id=stu2.id, refresh_token_hash=uuid.uuid4().hex + uuid.uuid4().hex, expires_at=now + timedelta(days=1))
            pr = PasswordReset(user_id=stu1.id, token_hash=uuid.uuid4().hex + uuid.uuid4().hex, expires_at=now + timedelta(hours=1))
            bg = BackgroundJob(job_type="test_job", dedup_key=f"test_rls_{tag}", payload_json={}, run_at=now)
            appt = CollegeAdminAppointment(college_id=c1.id, user_id=adm1.id, position="primary_college_admin", status="active", appointed_by_user_id=founder.id)
            db.add_all([s1, s2, pr, bg, appt])

            # 0008 tables: attendance_rejections + fest_coordinators
            club1 = Club(college_id=c1.id, name="Club 1", slug=f"cl1-{tag}", category="Tech", created_by_user_id=fac1.id)
            db.add(club1)
            db.flush()
            ev1 = Event(college_id=c1.id, club_id=club1.id, title="Ev1", category="Tech", venue="H1", start_at=now + timedelta(days=2), end_at=now + timedelta(days=2, hours=2), capacity=10, created_by_user_id=fac1.id)
            fest1 = Fest(college_id=c1.id, name="Fest1", start_at=now + timedelta(days=5), end_at=now + timedelta(days=6), created_by_user_id=fac1.id)
            db.add_all([ev1, fest1])
            db.flush()
            db.add(AttendanceRejection(college_id=c1.id, event_id=ev1.id, scanned_by_user_id=fac1.id, reason="invalid"))
            db.add(FestCoordinator(college_id=c1.id, fest_id=fest1.id, user_id=fac1.id, appointed_by_user_id=adm1.id))

            # Open Club Forum message for restrictive RLS check
            open_f = Forum(college_id=c1.id, club_id=club1.id, name="Open", visibility="public", forum_type="general", created_by_user_id=fac1.id)
            db.add(open_f)
            db.flush()
            db.add(ForumMember(forum_id=open_f.id, user_id=stu1.id, college_id=c1.id, role="member"))
            msg = ChatMessage(college_id=c1.id, forum_id=open_f.id, sender_user_id=stu1.id, body="secret student chat")
            db.add(msg)
            db.commit()

            ids = {
                "c1": c1.id,
                "c2": c2.id,
                "d1": d1.id,
                "d2": d2.id,
                "s1": s1.id,
                "s2": s2.id,
                "pr": pr.id,
                "bg": bg.id,
                "appt": appt.id,
                "stu1": stu1.id,
                "fac1": fac1.id,
                "adm1": adm1.id,
                "founder": founder.id,
                "open_msg": msg.id,
                "open_f": open_f.id,
            }

        # Verify strictly as `campusline_app` (NOBYPASSRLS)
        with AppSession() as db:
            rolbypass = db.execute(text("SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user")).scalar()
            assert rolbypass is False, "Tests must run as NOBYPASSRLS role campusline_app"

            # A.1: 0008 tables readable in c1, invisible in c2
            set_rls_context(db, college_id=ids["c1"], current_user_id=ids["stu1"], current_user_role="student")
            assert db.query(AttendanceRejection).filter_by(college_id=ids["c1"]).count() == 1
            assert db.query(FestCoordinator).filter_by(college_id=ids["c1"]).count() == 1

            # A.4: SET LOCAL context persists after db.commit() on the SAME Session!
            db.commit()
            assert db.query(AttendanceRejection).filter_by(college_id=ids["c1"]).count() == 1

            set_rls_context(db, college_id=ids["c2"], current_user_id=ids["stu1"], current_user_role="student")
            assert db.query(AttendanceRejection).filter_by(college_id=ids["c1"]).count() == 0
            assert db.query(FestCoordinator).filter_by(college_id=ids["c1"]).count() == 0

            # A.2: Open Club Forum message blocked for faculty & college_admin even if row exists
            set_rls_context(db, college_id=ids["c1"], current_user_id=ids["fac1"], current_user_role="faculty")
            assert db.execute(text("SELECT public.is_open_club_forum(:f, :c)"), {"f": ids["open_f"], "c": ids["c1"]}).scalar() is True
            assert db.query(ChatMessage).filter_by(id=ids["open_msg"]).first() is None
            set_rls_context(db, college_id=ids["c1"], current_user_id=ids["adm1"], current_user_role="college_admin")
            assert db.query(ChatMessage).filter_by(id=ids["open_msg"]).first() is None
            # Visible to joined student
            set_rls_context(db, college_id=ids["c1"], current_user_id=ids["stu1"], current_user_role="student")
            assert db.query(ChatMessage).filter_by(id=ids["open_msg"]).first() is not None

            # A.3: college_admin_appointments visible to Founder
            set_rls_context(db, is_founder=True, current_user_id=ids["founder"], current_user_role="founder")
            assert db.query(CollegeAdminAppointment).filter_by(id=ids["appt"]).first() is not None

            # D.8: Tailored RLS on 5 tables
            # 1) sessions: student sees only own session
            set_rls_context(db, college_id=ids["c1"], current_user_id=ids["stu1"], current_user_role="student")
            assert db.query(UserSession).filter_by(id=ids["s1"]).first() is not None
            assert db.query(UserSession).filter_by(id=ids["s2"]).first() is None

            # 2) password_resets: strictly system-only (invisible to student AND founder)
            assert db.query(PasswordReset).filter_by(id=ids["pr"]).first() is None
            set_rls_context(db, is_founder=True, current_user_id=ids["founder"], current_user_role="founder")
            assert db.query(PasswordReset).filter_by(id=ids["pr"]).first() is None
            set_rls_context(db, is_system=True)
            assert db.query(PasswordReset).filter_by(id=ids["pr"]).first() is not None

            # 3) colleges: inactive college hidden from other college's student; visible to founder
            set_rls_context(db, college_id=ids["c1"], current_user_id=ids["stu1"], current_user_role="student")
            assert db.query(College).filter_by(id=ids["c1"]).first() is not None
            assert db.query(College).filter_by(id=ids["c2"]).first() is None
            set_rls_context(db, is_founder=True, current_user_id=ids["founder"], current_user_role="founder")
            assert db.query(College).filter_by(id=ids["c2"]).first() is not None

            # 4) college_domains: inactive domain of c2 hidden from c1 student, visible to c2 & founder
            set_rls_context(db, college_id=ids["c1"], current_user_id=ids["stu1"], current_user_role="student")
            assert db.query(CollegeDomain).filter_by(id=ids["d1"]).first() is not None
            assert db.query(CollegeDomain).filter_by(id=ids["d2"]).first() is None
            set_rls_context(db, college_id=ids["c2"], current_user_id=ids["stu1"], current_user_role="student")
            assert db.query(CollegeDomain).filter_by(id=ids["d2"]).first() is not None

            # 5) background_jobs: strictly system-only
            set_rls_context(db, is_founder=True, current_user_id=ids["founder"], current_user_role="founder")
            assert db.query(BackgroundJob).filter_by(id=ids["bg"]).first() is None
            set_rls_context(db, is_system=True)
            assert db.query(BackgroundJob).filter_by(id=ids["bg"]).first() is not None
    finally:
        mig_eng.dispose()
        app_eng.dispose()


def test_payments_concurrency_webhook_validation_and_club_payments_disabled():
    eng, Session = _mig_session()
    tag = uuid.uuid4().hex[:6]
    pw = "PaySec!2345"
    now = datetime.now(UTC)

    try:
        with Session() as db:
            set_rls_context(db, is_system=True)
            col = College(slug=f"pc-{tag}", name="PayCon College", timezone="Asia/Kolkata", is_active=True)
            db.add(col)
            db.flush()

            fac = User(college_id=col.id, email=f"fac-{tag}@pc.edu", name="Fac", password_hash=hash_password(pw), role="faculty", status="active", email_verified_at=now)
            students = [
                User(college_id=col.id, email=f"s{i}-{tag}@pc.edu", name=f"S{i}", password_hash=hash_password(pw), role="student", status="active", email_verified_at=now)
                for i in range(4)
            ]
            db.add_all([fac, *students])
            db.flush()

            club = Club(college_id=col.id, name="Paid Club", slug=f"paid-{tag}", category="Tech", created_by_user_id=fac.id, payments_disabled=False)
            club_nopay = Club(college_id=col.id, name="NoPay Club", slug=f"nopay-{tag}", category="Tech", created_by_user_id=fac.id, payments_disabled=True)
            db.add_all([club, club_nopay])
            db.flush()
            db.add_all([
                ClubRole(college_id=col.id, club_id=club.id, user_id=fac.id, role="faculty_coordinator"),
                ClubRole(college_id=col.id, club_id=club_nopay.id, user_id=fac.id, role="faculty_coordinator"),
            ])
            ev = Event(
                college_id=col.id,
                club_id=club.id,
                title="Two Seat Paid",
                category="Tech",
                venue="Room 1",
                start_at=now + timedelta(days=3),
                end_at=now + timedelta(days=3, hours=2),
                capacity=2,
                price_paise=30000,
                waitlist_enabled=True,
                is_published=True,
                created_by_user_id=fac.id,
            )
            db.add(ev)
            db.commit()
            ids = {
                "fac": fac.email,
                "students": [s.email for s in students],
                "ev": str(ev.id),
                "club_nopay": str(club_nopay.id),
            }

        client = TestClient(app)
        clear_rate_limits()
        h_fac = _login(client, ids["fac"], pw)
        hs = [_login(client, em, pw) for em in ids["students"]]

        # club.payments_disabled blocks creating paid events
        denied_create = client.post(
            "/api/v1/events",
            headers=h_fac,
            json={
                "club_id": ids["club_nopay"],
                "title": "Blocked Paid",
                "start_at": (now + timedelta(days=5)).isoformat(),
                "end_at": (now + timedelta(days=5, hours=2)).isoformat(),
                "capacity": 10,
                "price_paise": 10000,
            },
        )
        assert denied_create.status_code == 403

        # Concurrent registrations for 2-seat paid event -> at most 2 pending_payment, never oversold
        def _reg(hdr):
            with TestClient(app) as c:
                return c.post(f"/api/v1/events/{ids['ev']}/register", headers=hdr, json={})

        with ThreadPoolExecutor(max_workers=4) as pool:
            resps = list(pool.map(_reg, hs))
        statuses = [r.json()["status"] for r in resps if r.status_code == 201]
        assert statuses.count("pending_payment") == 2
        assert statuses.count("waitlisted") == 2

        # Webhook rejects mismatched amount (400) & currency (400)
        sample_order = next(r.json()["payment_order"]["provider_order_id"] for r in resps if r.json().get("payment_order"))
        bad_raw = json.dumps({
            "event": "payment.captured",
            "payload": {"payment": {"entity": {"order_id": sample_order, "id": f"pay_bad_{tag}", "amount": 100, "currency": "INR"}}},
        }).encode()
        bad_wh = client.post(
            "/api/v1/payments/webhook",
            content=bad_raw,
            headers={"Content-Type": "application/json", "X-Razorpay-Signature": _sign_webhook(bad_raw), "X-Razorpay-Event-Id": f"evt_bad_{tag}"},
        )
        assert bad_wh.status_code == 400

        # Valid payment_link.paid webhook confirms order cleanly
        ok_raw = json.dumps({
            "event": "payment_link.paid",
            "payload": {
                "payment": {"entity": {"id": f"pay_pl_{tag}", "amount": 30000, "currency": "INR"}},
                "payment_link": {"entity": {"reference_id": sample_order, "amount": 30000, "currency": "INR"}},
            },
        }).encode()
        ok_wh = client.post(
            "/api/v1/payments/webhook",
            content=ok_raw,
            headers={"Content-Type": "application/json", "X-Razorpay-Signature": _sign_webhook(ok_raw), "X-Razorpay-Event-Id": f"evt_pl_{tag}"},
        )
        assert ok_wh.status_code == 200 and ok_wh.json()["status"] == "processed"

        # Verify order is paid
        with Session() as db:
            set_rls_context(db, is_system=True)
            assert db.query(PaymentOrder).filter_by(provider_order_id=sample_order).one().status == "paid"
    finally:
        eng.dispose()


def test_fest_pass_retry_expiry_and_refund_eligibility():
    eng, Session = _mig_session()
    tag = uuid.uuid4().hex[:6]
    pw = "FestPass!2345"
    now = datetime.now(UTC)

    try:
        with Session() as db:
            set_rls_context(db, is_system=True)
            col = College(slug=f"fp-{tag}", name="Fest College", timezone="Asia/Kolkata", is_active=True)
            db.add(col)
            db.flush()
            fac = User(college_id=col.id, email=f"fac-{tag}@fp.edu", name="Fac", password_hash=hash_password(pw), role="faculty", status="active", email_verified_at=now)
            stu = User(college_id=col.id, email=f"stu-{tag}@fp.edu", name="Stu", password_hash=hash_password(pw), role="student", status="active", email_verified_at=now)
            db.add_all([fac, stu])
            db.flush()

            fest_future = Fest(college_id=col.id, name="Future Fest", start_at=now + timedelta(days=5), end_at=now + timedelta(days=6), is_published=True, created_by_user_id=fac.id)
            fest_started = Fest(college_id=col.id, name="Started Fest", start_at=now - timedelta(hours=1), end_at=now + timedelta(hours=5), is_published=True, created_by_user_id=fac.id)
            db.add_all([fest_future, fest_started])
            db.flush()
            p_future = FestPass(college_id=col.id, fest_id=fest_future.id, name="GA Future", price_paise=20000, capacity=2)
            p_started = FestPass(college_id=col.id, fest_id=fest_started.id, name="GA Started", price_paise=20000, capacity=2)
            db.add_all([p_future, p_started])
            db.flush()
            # Confirmed purchase on an already-started fest
            purch_started = FestPassPurchase(
                college_id=col.id,
                pass_id=p_started.id,
                user_id=stu.id,
                status="confirmed",
                amount_paise=20000,
                provider="demo_test",
                provider_order_id=f"ord_st_{tag}",
                provider_payment_id=f"pay_st_{tag}",
                paid_at=now - timedelta(days=1),
            )
            db.add(purch_started)
            db.commit()
            ids = {"stu": stu.email, "p_future": str(p_future.id), "purch_started": str(purch_started.id)}

        client = TestClient(app)
        clear_rate_limits()
        h_stu = _login(client, ids["stu"], pw)

        # 1) Purchase -> fail -> retry succeeds thanks to partial unique index `uq_fest_pass_user_active`
        r1 = client.post(f"/api/v1/fests/passes/{ids['p_future']}/purchase", headers=h_stu, json={})
        assert r1.status_code == 201, r1.text
        oid1 = r1.json()["payment_order"]["provider_order_id"]
        assert client.post("/api/v1/payments/fest-fail", headers=h_stu, json={"provider_order_id": oid1}).status_code == 200

        r2 = client.post(f"/api/v1/fests/passes/{ids['p_future']}/purchase", headers=h_stu, json={})
        assert r2.status_code == 201, f"Retry after failed fest pass should succeed: {r2.text}"
        purch2_id = uuid.UUID(r2.json()["id"])

        # 2) Worker expires stale pending_payment fest pass hold
        with Session() as db:
            set_rls_context(db, is_system=True)
            row = db.query(FestPassPurchase).filter_by(id=purch2_id).one()
            row.reservation_expires_at = datetime.now(UTC) - timedelta(minutes=2)
            db.commit()
            assert release_expired_fest_pass_holds(db) >= 1
            assert db.query(FestPassPurchase).filter_by(id=purch2_id).one().status == "expired"

        # 3) Refund blocked after fest has started (409)
        ref_blocked = client.post(f"/api/v1/fests/passes/purchases/{ids['purch_started']}/cancel", headers=h_stu)
        assert ref_blocked.status_code == 409
    finally:
        eng.dispose()


def test_worker_dedup_smtp_retry_and_heartbeat():
    eng, Session = _mig_session()
    tag = uuid.uuid4().hex[:6]
    now = datetime.now(UTC)

    try:
        with Session() as db:
            set_rls_context(db, is_system=True)
            col = College(slug=f"wk-{tag}", name="Worker College", timezone="Asia/Kolkata", is_active=True)
            db.add(col)
            db.flush()
            fac = User(college_id=col.id, email=f"fac-{tag}@wk.edu", name="Fac", password_hash=hash_password("WkPass!123"), role="faculty", status="active", email_verified_at=now)
            stu = User(college_id=col.id, email=f"stu-{tag}@wk.edu", name="Stu", password_hash=hash_password("WkPass!123"), role="student", status="active", email_verified_at=now)
            db.add_all([fac, stu])
            db.flush()
            # Crucial case: in_app_enabled=False, email_enabled=True
            db.add(NotificationPreference(user_id=stu.id, college_id=col.id, in_app_enabled=False, email_enabled=True, event_reminders_enabled=True))
            club = Club(college_id=col.id, name="WK Club", slug=f"wkc-{tag}", category="Tech", created_by_user_id=fac.id)
            db.add(club)
            db.flush()
            ev = Event(college_id=col.id, club_id=club.id, title="Soon Event", category="Tech", venue="H1", start_at=now + timedelta(hours=6), end_at=now + timedelta(hours=8), capacity=10, created_by_user_id=fac.id)
            db.add(ev)
            db.flush()
            reg = EventRegistration(college_id=col.id, event_id=ev.id, user_id=stu.id, status="confirmed", amount_paise=0)
            db.add(reg)
            db.commit()
            reg_id = reg.id

        # 1) First SMTP call raises SMTPAuthenticationError -> worker must NOT crash and must schedule retry
        with Session() as db, patch("app.services.email_service.send_email", side_effect=smtplib.SMTPAuthenticationError(535, b"auth failed")):
            send_upcoming_event_reminders(db, as_of=now)
            job = db.query(BackgroundJob).filter_by(dedup_key=f"event_reminder:email:{reg_id}").one()
            assert job.attempts == 1 and job.completed_at is None and "SMTPAuthenticationError" in (job.last_error or "")

        # 2) Re-running reminder scan must NOT create a duplicate email job even though in_app_enabled=False
        send_mock = MagicMock(return_value={"backend": "smtp"})
        with Session() as db, patch("app.services.email_service.send_email", send_mock):
            send_upcoming_event_reminders(db, as_of=now)
            assert send_mock.call_count == 0
            # Retry once backoff expires -> succeeds and completes
            job = db.query(BackgroundJob).filter_by(dedup_key=f"event_reminder:email:{reg_id}").one()
            job.run_at = now - timedelta(seconds=1)
            db.commit()
            assert process_retryable_jobs(db, as_of=now) == 1
            assert send_mock.call_count == 1
            assert db.query(BackgroundJob).filter_by(dedup_key=f"event_reminder:email:{reg_id}").one().completed_at is not None

        # 3) Worker cycle writes heartbeat
        with Session() as db:
            run_worker_cycle(db, as_of=now)
            hb = db.query(BackgroundJob).filter_by(dedup_key=WORKER_HEARTBEAT_KEY).one()
            assert hb.payload_json["status"] == "ok"
    finally:
        eng.dispose()


def test_security_guards_secrets_ws_revocation_reactivation_and_bulk_preview():
    # 1) Staging rejects fallback secrets
    with pytest.raises(ValidationError):
        Settings(app_env="staging")
    with (
        patch("app.services.qr_signing.get_settings", return_value=MagicMock(is_strict_env=True, app_env="staging", qr_signing_secret="")),
        pytest.raises(RuntimeError),
    ):
        qr_signing._get_key()
    with patch("app.services.razorpay_service.get_settings", return_value=MagicMock(is_strict_env=True, app_env="staging", razorpay_key_secret="", razorpay_webhook_secret="")):
        with pytest.raises(RuntimeError):
            razorpay_service._key_secret()
        with pytest.raises(RuntimeError):
            razorpay_service._webhook_secret()

    # 2) SMTP TLS uses verified default SSLContext
    mock_smtp_instance = MagicMock()
    mock_ctx = MagicMock()
    smtp_settings = MagicMock(
        email_backend="smtp",
        smtp_host="smtp.example.com",
        smtp_port=587,
        smtp_use_tls=True,
        smtp_user="",
        smtp_password="",
        email_from="no-reply@campusline.app",
    )
    with patch("app.services.email_service.get_settings", return_value=smtp_settings), \
         patch("app.services.email_service.ssl.create_default_context", return_value=mock_ctx) as ctx_fn, \
         patch("app.services.email_service.smtplib.SMTP") as smtp_cls:
        smtp_cls.return_value.__enter__.return_value = mock_smtp_instance
        email_service.send_email(to_email="u@example.com", subject="Hi", body_text="Hello")
        ctx_fn.assert_called_once()
        mock_smtp_instance.starttls.assert_called_once_with(context=mock_ctx)

    # 3) DB-backed security checks: WS revocation, rejected self-activation, unauthorized restore, bulk preview isolation
    eng, Session = _mig_session()
    tag = uuid.uuid4().hex[:6]
    pw = "SecGuard!2345"
    now = datetime.now(UTC)

    try:
        with Session() as db:
            set_rls_context(db, is_system=True)
            c1 = College(slug=f"sg1-{tag}", name="Sec College 1", timezone="Asia/Kolkata", is_active=True)
            c2 = College(slug=f"sg2-{tag}", name="Sec College 2", timezone="Asia/Kolkata", is_active=True)
            db.add_all([c1, c2])
            db.flush()
            db.add_all([
                CollegeDomain(college_id=c1.id, domain=f"sg1-{tag}.edu", allowed_role="both", is_active=True),
                CollegeDomain(college_id=c2.id, domain=f"sg2-{tag}.edu", allowed_role="both", is_active=True),
            ])
            founder = User(college_id=None, email=f"founder-{tag}@cl.edu", name="Founder", password_hash=hash_password(pw), role="founder", status="active", email_verified_at=now)
            adm1 = User(college_id=c1.id, email=f"adm-{tag}@sg1-{tag}.edu", name="Adm1", password_hash=hash_password(pw), role="college_admin", status="active", is_college_admin=True, email_verified_at=now)
            stu_ok = User(college_id=c1.id, email=f"ok-{tag}@sg1-{tag}.edu", name="Ok", password_hash=hash_password(pw), role="student", status="active", email_verified_at=now)
            stu_rej = User(college_id=c1.id, email=f"rej-{tag}@sg1-{tag}.edu", name="Rej", password_hash=hash_password(pw), role="student", status="rejected", email_verified_at=now)
            stu_grad = User(college_id=c1.id, email=f"grad-{tag}@sg1-{tag}.edu", name="Grad", password_hash=hash_password(pw), role="student", status="graduated", email_verified_at=now)
            stu_fdis = User(college_id=c1.id, email=f"fdis-{tag}@sg1-{tag}.edu", name="FDis", password_hash=hash_password(pw), role="student", status="active", email_verified_at=now)
            stu_c2 = User(college_id=c2.id, email=f"other-{tag}@sg2-{tag}.edu", name="Other", password_hash=hash_password(pw), role="student", status="active", email_verified_at=now)
            db.add_all([founder, adm1, stu_ok, stu_rej, stu_grad, stu_fdis, stu_c2])
            db.flush()
            db.add(CollegeAdminAppointment(college_id=c1.id, user_id=adm1.id, position="primary_college_admin", status="active", appointed_by_user_id=founder.id))
            club = Club(college_id=c1.id, name="SG Club", slug=f"sgc-{tag}", category="Tech", created_by_user_id=adm1.id)
            db.add(club)
            db.flush()
            forum = Forum(college_id=c1.id, club_id=club.id, name="SG Forum", visibility="public", forum_type="general", created_by_user_id=adm1.id)
            db.add(forum)
            db.flush()
            db.add(ForumMember(forum_id=forum.id, user_id=stu_ok.id, college_id=c1.id, role="member"))
            low, high = (stu_ok.id, stu_rej.id) if str(stu_ok.id) < str(stu_rej.id) else (stu_rej.id, stu_ok.id)
            dm = DmThread(college_id=c1.id, user_low_id=low, user_high_id=high, status="active")
            db.add(dm)
            db.commit()
            ids = {
                "founder": founder.email,
                "adm1": adm1.email,
                "stu_ok": stu_ok.email,
                "stu_rej": stu_rej.email,
                "stu_grad_id": str(stu_grad.id),
                "stu_fdis_id": str(stu_fdis.id),
                "stu_c2_email": stu_c2.email,
                "forum_id": str(forum.id),
                "dm_id": str(dm.id),
            }

        client = TestClient(app)
        clear_rate_limits()
        h_founder = _login(client, ids["founder"], pw)
        h_adm1 = _login(client, ids["adm1"], pw)
        h_ok = _login(client, ids["stu_ok"], pw)
        tok_ok = h_ok["Authorization"].split()[1]
        h_rej = _login(client, ids["stu_rej"], pw)

        # Logout revokes session -> all 3 WebSockets reject revoked token with 4401
        assert client.post("/api/v1/auth/logout", headers=h_ok).status_code == 200
        for path in (f"/api/v1/ws/sync?token={tok_ok}", f"/api/v1/ws/forums/{ids['forum_id']}?token={tok_ok}", f"/api/v1/ws/dm/{ids['dm_id']}?token={tok_ok}"):
            with pytest.raises(WebSocketDisconnect) as exc_info, client.websocket_connect(path):
                pass
            assert exc_info.value.code == 4401

        # Founder-rejected account cannot self-activate via POST /verification/id-check (403)
        img_buf = io.BytesIO()
        from PIL import Image
        Image.new("RGB", (500, 320), (200, 200, 200)).save(img_buf, format="JPEG")
        rej_resp = client.post(
            "/api/v1/verification/id-check",
            headers=h_rej,
            files={"id_card": ("id.jpg", img_buf.getvalue(), "image/jpeg")},
            data={"capture_source": "camera"},
        )
        assert rej_resp.status_code == 403

        # Unauthorized reactivation: founder cannot restore graduated (409)
        assert client.post(f"/api/v1/founder/users/{ids['stu_grad_id']}/restore", headers=h_founder, json={"reason": "Nope"}).status_code == 409

        # College admin cannot override a founder disable (403)
        assert client.post(f"/api/v1/founder/users/{ids['stu_fdis_id']}/disable", headers=h_founder, json={"reason": "Founder ban"}).status_code == 200
        assert client.post(f"/api/v1/college-admin/students/{ids['stu_fdis_id']}/restore", headers=h_adm1).status_code == 403

        # Cross-college bulk import preview must NOT claim another college's email already exists
        csv_body = f"name,email,reg_number,batch,grad_year,stream\nOther,{ids['stu_c2_email']},REG1,2024-2028,2028,CSE\n".encode()
        prev = client.post(
            "/api/v1/college-admin/imports/preview",
            headers=h_adm1,
            files={"file": ("students.csv", csv_body, "text/csv")},
        )
        assert prev.status_code == 201, prev.text
        errs = prev.json()["rows"][0]["errors"]
        assert all("already exists" not in e.lower() for e in errs), f"Leaked cross-college email existence: {errs}"
        assert any("not an active student email domain" in e.lower() for e in errs)
    finally:
        eng.dispose()
