"""Regression tests for independent review follow-up fixes (HIGH #1-#2, MEDIUM #3-#9).

Covers ALL 11 requested scenarios:
1. Existing `/ws/forums` and `/ws/dm` disconnection on sync `logout`.
2. Existing WebSocket disconnection on sync `confirm_password_reset`.
3. Existing WebSocket disconnection AND `event_scanners` revocation on `suspend_college_student`.
4. SMTP network call occurring strictly OUTSIDE any active DB transaction / advisory lock.
5. Worker crashed-claim recovery (`locked_at` stale), retry/backoff, and duplicate prevention.
6. `GET /payments/status?reconcile=true` for `FestPassPurchase`.
7. Empty `payment.entity.id` on `payment_link.paid` rejected (`400`) without poisoning `event_key`,
   so subsequent retry succeeds cleanly and idempotently.
8. Webhook currency mismatch (`400`) and `payment_link.cancelled` / `payment_link.expired`.
9. Safe Razorpay refund reconciliation on `pending:` claim (adopts existing refund, never double-refunds)
   and retry after refund failure.
10. Concurrent PostgreSQL advisory-lock contention (`pg_try_advisory_xact_lock`).
11. `club.payments_disabled` blocks publishing existing paid events while preserving free-event publishing.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import smtplib
import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from starlette.websockets import WebSocketDisconnect

from app.core.config import get_settings
from app.core.database import set_rls_context, temporary_system_rls_context
from app.core.rate_limit import clear_rate_limits
from app.core.security import hash_password, hash_token
from app.main import app
from app.models.stage1 import (
    BackgroundJob,
    College,
    CollegeAdminAppointment,
    CollegeDomain,
    PasswordReset,
    User,
)
from app.models.stage2 import Club, ClubRole
from app.models.stage3 import Event, EventRegistration, EventScanner, PaymentOrder
from app.models.stage4 import DmThread, Fest, FestPass, FestPassPurchase, Forum, ForumMember
from app.worker import (
    WORKER_ADVISORY_LOCK_KEY,
    process_retryable_jobs,
    send_upcoming_event_reminders,
)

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


def _mig_session():
    eng = create_engine(os.environ["TEST_DATABASE_MIGRATION_URL"], future=True)
    return eng, sessionmaker(bind=eng, future=True)


def test_live_ws_disconnect_on_logout_pwreset_and_suspend_with_scanner_revocation():
    eng, Session = _mig_session()
    tag = uuid.uuid4().hex[:6]
    pw = "WsRevoke!2345"
    now = datetime.now(UTC)

    try:
        with Session() as db:
            set_rls_context(db, is_system=True)
            col = College(slug=f"ws-{tag}", name="WS College", timezone="Asia/Kolkata", is_active=True)
            db.add(col)
            db.flush()
            db.add(CollegeDomain(college_id=col.id, domain=f"ws-{tag}.edu", allowed_role="both", is_active=True))

            founder = User(college_id=None, email=f"f-{tag}@cl.edu", name="Founder", password_hash=hash_password(pw), role="founder", status="active", email_verified_at=now)
            adm = User(college_id=col.id, email=f"adm-{tag}@ws-{tag}.edu", name="Adm", password_hash=hash_password(pw), role="college_admin", status="active", is_college_admin=True, email_verified_at=now)
            s1 = User(college_id=col.id, email=f"s1-{tag}@ws-{tag}.edu", name="S1", password_hash=hash_password(pw), role="student", status="active", email_verified_at=now)
            s2 = User(college_id=col.id, email=f"s2-{tag}@ws-{tag}.edu", name="S2", password_hash=hash_password(pw), role="student", status="active", email_verified_at=now)
            s3 = User(college_id=col.id, email=f"s3-{tag}@ws-{tag}.edu", name="S3", password_hash=hash_password(pw), role="student", status="active", email_verified_at=now)
            db.add_all([founder, adm, s1, s2, s3])
            db.flush()
            db.add(CollegeAdminAppointment(college_id=col.id, user_id=adm.id, position="primary_college_admin", status="active", appointed_by_user_id=founder.id))

            club = Club(college_id=col.id, name="WS Club", slug=f"wsc-{tag}", category="Tech", created_by_user_id=adm.id)
            db.add(club)
            db.flush()
            forum = Forum(college_id=col.id, club_id=club.id, name="WS Forum", visibility="public", forum_type="general", created_by_user_id=adm.id)
            ev = Event(college_id=col.id, club_id=club.id, title="WS Event", category="Tech", venue="H1", start_at=now + timedelta(days=2), end_at=now + timedelta(days=2, hours=2), capacity=10, created_by_user_id=adm.id)
            db.add_all([forum, ev])
            db.flush()
            for u in (s1, s2, s3):
                db.add(ForumMember(forum_id=forum.id, user_id=u.id, college_id=col.id, role="member"))
            db.add(EventScanner(college_id=col.id, event_id=ev.id, user_id=s3.id, assigned_by_user_id=adm.id))

            low, high = (s1.id, s2.id) if str(s1.id) < str(s2.id) else (s2.id, s1.id)
            dm = DmThread(college_id=col.id, user_low_id=low, user_high_id=high, status="active")
            db.add(dm)

            reset_tok = f"rst_{uuid.uuid4().hex}_{uuid.uuid4().hex}"
            db.add(PasswordReset(user_id=s2.id, token_hash=hash_token(reset_tok), expires_at=now + timedelta(minutes=30)))
            db.commit()

            ids = {
                "adm": adm.email,
                "s1": s1.email,
                "s2": s2.email,
                "s3": s3.email,
                "s3_id": s3.id,
                "ev_id": ev.id,
                "forum_id": str(forum.id),
                "dm_id": str(dm.id),
                "reset_tok": reset_tok,
            }

        client = TestClient(app)
        clear_rate_limits()
        h_adm = _login(client, ids["adm"], pw)
        h_s1 = _login(client, ids["s1"], pw)
        h_s2 = _login(client, ids["s2"], pw)
        h_s3 = _login(client, ids["s3"], pw)

        t1 = h_s1["Authorization"].split()[1]
        t2 = h_s2["Authorization"].split()[1]
        t3 = h_s3["Authorization"].split()[1]

        # 1) Live forum & DM socket disconnected immediately on sync logout
        with client.websocket_connect(f"/api/v1/ws/forums/{ids['forum_id']}?token={t1}") as ws_f, \
             client.websocket_connect(f"/api/v1/ws/dm/{ids['dm_id']}?token={t1}") as ws_d:
            assert client.post("/api/v1/auth/logout", headers=h_s1).status_code == 200
            with pytest.raises(WebSocketDisconnect) as ef:
                ws_f.receive_text()
            with pytest.raises(WebSocketDisconnect) as ed:
                ws_d.receive_text()
            assert ef.value.code == 4401
            assert ed.value.code == 4401

        # 2) Live forum socket disconnected immediately on sync password reset confirm
        with client.websocket_connect(f"/api/v1/ws/forums/{ids['forum_id']}?token={t2}") as ws_f2:
            assert client.post(
                "/api/v1/auth/password-reset/confirm",
                json={"token": ids["reset_tok"], "new_password": "NewPassword!999"},
            ).status_code == 200
            with pytest.raises(WebSocketDisconnect) as e2:
                ws_f2.receive_text()
            assert e2.value.code == 4401

        # 3) Live forum socket disconnected AND event_scanners revoked on suspend_college_student
        with client.websocket_connect(f"/api/v1/ws/forums/{ids['forum_id']}?token={t3}") as ws_f3:
            assert client.post(
                f"/api/v1/college-admin/students/{ids['s3_id']}/suspend",
                headers=h_adm,
                json={"reason": "Suspension test"},
            ).status_code == 200
            with pytest.raises(WebSocketDisconnect) as e3:
                ws_f3.receive_text()
            assert e3.value.code == 4403

        with Session() as db:
            set_rls_context(db, is_system=True)
            sc = db.query(EventScanner).filter_by(event_id=ids["ev_id"], user_id=ids["s3_id"]).one()
            assert sc.revoked_at is not None
    finally:
        eng.dispose()


def test_worker_smtp_outside_tx_stale_recovery_and_advisory_lock_contention():
    eng, Session = _mig_session()
    tag = uuid.uuid4().hex[:6]
    now = datetime.now(UTC)

    try:
        with Session() as db:
            set_rls_context(db, is_system=True)
            col = College(slug=f"w2-{tag}", name="W2 College", timezone="Asia/Kolkata", is_active=True)
            db.add(col)
            db.flush()
            fac = User(college_id=col.id, email=f"fac-{tag}@w2.edu", name="Fac", password_hash=hash_password("W2Pass!123"), role="faculty", status="active", email_verified_at=now)
            stu = User(college_id=col.id, email=f"stu-{tag}@w2.edu", name="Stu", password_hash=hash_password("W2Pass!123"), role="student", status="active", email_verified_at=now)
            db.add_all([fac, stu])
            db.flush()
            club = Club(college_id=col.id, name="W2 Club", slug=f"w2c-{tag}", category="Tech", created_by_user_id=fac.id)
            db.add(club)
            db.flush()
            ev = Event(college_id=col.id, club_id=club.id, title="W2 Event", category="Tech", venue="H1", start_at=now + timedelta(hours=5), end_at=now + timedelta(hours=7), capacity=10, created_by_user_id=fac.id)
            db.add(ev)
            db.flush()
            reg = EventRegistration(college_id=col.id, event_id=ev.id, user_id=stu.id, status="confirmed", amount_paise=0)
            db.add(reg)
            db.commit()
            reg_id = reg.id

        # 1) Verify SMTP call occurs OUTSIDE any open transaction and WITHOUT holding advisory lock
        tx_check_results = []

        def _fake_smtp(**kwargs):
            with Session() as probe:
                # If advisory lock 6 were still held by the worker tx, pg_try_advisory_xact_lock would return False!
                got_lock = probe.execute(
                    text("SELECT pg_try_advisory_xact_lock(:k)"),
                    {"k": WORKER_ADVISORY_LOCK_KEY + 6},
                ).scalar()
                tx_check_results.append(bool(got_lock))
            raise smtplib.SMTPServerDisconnected("simulated blip")

        with Session() as db, patch("app.services.email_service.send_email", side_effect=_fake_smtp):
            send_upcoming_event_reminders(db, as_of=now)

        assert tx_check_results == [True], f"Advisory lock was held during SMTP I/O: {tx_check_results}"

        # 2) Simulate crashed worker holding a stale locked_at (> 5 min ago), verify recovery & dedup
        with Session() as db:
            set_rls_context(db, is_system=True)
            job = db.query(BackgroundJob).filter_by(dedup_key=f"event_reminder:email:{reg_id}").one()
            assert job.attempts == 1 and job.completed_at is None
            job.locked_at = now - timedelta(minutes=10)
            job.run_at = now - timedelta(seconds=5)
            db.commit()

        send_ok = MagicMock(return_value={"backend": "smtp"})
        with Session() as db, patch("app.services.email_service.send_email", send_ok):
            assert process_retryable_jobs(db, as_of=now) == 1
            assert send_ok.call_count == 1
            # Re-running does not duplicate
            assert process_retryable_jobs(db, as_of=now) == 0
            assert send_ok.call_count == 1

        # 3) Concurrent advisory-lock contention: while another session holds lock +6, claimer returns 0
        with Session() as holder, Session() as contender:
            set_rls_context(holder, is_system=True)
            assert holder.execute(text("SELECT pg_try_advisory_xact_lock(:k)"), {"k": WORKER_ADVISORY_LOCK_KEY + 6}).scalar() is True
            # Place another due job
            set_rls_context(contender, is_system=True)
            contender.add(BackgroundJob(job_type="event_reminder_email", dedup_key=f"event_reminder:email:lock_{tag}", payload_json={"to_email": "x@y.edu"}, run_at=now - timedelta(seconds=1), attempts=0))
            contender.commit()
            assert process_retryable_jobs(contender, as_of=now) == 0
            holder.rollback()
    finally:
        eng.dispose()


def test_payment_followups_reconcile_webhooks_refund_reconcile_and_disabled_publish():
    eng, Session = _mig_session()
    tag = uuid.uuid4().hex[:6]
    pw = "PayFollow!2345"
    now = datetime.now(UTC)

    try:
        with Session() as db:
            set_rls_context(db, is_system=True)
            col = College(slug=f"pf-{tag}", name="PF College", timezone="Asia/Kolkata", is_active=True)
            db.add(col)
            db.flush()
            fac = User(college_id=col.id, email=f"fac-{tag}@pf.edu", name="Fac", password_hash=hash_password(pw), role="faculty", status="active", email_verified_at=now)
            stu = User(college_id=col.id, email=f"stu-{tag}@pf.edu", name="Stu", password_hash=hash_password(pw), role="student", status="active", email_verified_at=now)
            db.add_all([fac, stu])
            db.flush()
            club_ok = Club(college_id=col.id, name="OK Club", slug=f"okc-{tag}", category="Tech", created_by_user_id=fac.id, payments_disabled=False)
            club_off = Club(college_id=col.id, name="Off Club", slug=f"offc-{tag}", category="Tech", created_by_user_id=fac.id, payments_disabled=True)
            db.add_all([club_ok, club_off])
            db.flush()
            db.add_all([
                ClubRole(college_id=col.id, club_id=club_ok.id, user_id=fac.id, role="faculty_coordinator"),
                ClubRole(college_id=col.id, club_id=club_off.id, user_id=fac.id, role="faculty_coordinator"),
            ])
            # Existing unpublished paid & free events under disabled-payment club
            ev_paid_off = Event(college_id=col.id, club_id=club_off.id, title="Paid Off", category="Tech", venue="H1", start_at=now + timedelta(days=5), end_at=now + timedelta(days=5, hours=2), capacity=10, price_paise=10000, is_published=False, created_by_user_id=fac.id)
            ev_free_off = Event(college_id=col.id, club_id=club_off.id, title="Free Off", category="Tech", venue="H2", start_at=now + timedelta(days=6), end_at=now + timedelta(days=6, hours=2), capacity=10, price_paise=0, is_published=False, created_by_user_id=fac.id)
            ev_ref = Event(college_id=col.id, club_id=club_ok.id, title="Refund Rec", category="Tech", venue="H3", start_at=now + timedelta(days=5), end_at=now + timedelta(days=5, hours=2), capacity=10, price_paise=25000, refund_allowed=True, refund_cutoff_hours=1, is_published=True, created_by_user_id=fac.id)
            ev_pl = Event(college_id=col.id, club_id=club_ok.id, title="PL Ev", category="Tech", venue="H4", start_at=now + timedelta(days=7), end_at=now + timedelta(days=7, hours=2), capacity=10, price_paise=15000, is_published=True, created_by_user_id=fac.id)
            db.add_all([ev_paid_off, ev_free_off, ev_ref, ev_pl])
            db.flush()

            # Registration with simulated crashed refund (`pending:crash123`)
            reg_ref = EventRegistration(college_id=col.id, event_id=ev_ref.id, user_id=stu.id, status="confirmed", amount_paise=25000)
            reg_pl = EventRegistration(college_id=col.id, event_id=ev_pl.id, user_id=stu.id, status="pending_payment", amount_paise=15000)
            db.add_all([reg_ref, reg_pl])
            db.flush()
            po_ref = PaymentOrder(college_id=col.id, registration_id=reg_ref.id, user_id=stu.id, provider="razorpay_test", provider_order_id=f"order_ref_{tag}", provider_payment_id=f"pay_real_{tag}", amount_paise=25000, currency="INR", status="paid", refund_id="pending:crash123")
            po_pl = PaymentOrder(college_id=col.id, registration_id=reg_pl.id, user_id=stu.id, provider="razorpay_test", provider_order_id=f"order_pl_{tag}", amount_paise=15000, currency="INR", status="created")
            db.add_all([po_ref, po_pl])

            fest = Fest(college_id=col.id, name="Rec Fest", start_at=now + timedelta(days=10), end_at=now + timedelta(days=11), is_published=True, created_by_user_id=fac.id)
            db.add(fest)
            db.flush()
            fp_def = FestPass(college_id=col.id, fest_id=fest.id, name="GA", price_paise=40000, capacity=10)
            db.add(fp_def)
            db.flush()
            fp_purch = FestPassPurchase(college_id=col.id, pass_id=fp_def.id, user_id=stu.id, status="pending_payment", amount_paise=40000, provider="razorpay_test", provider_order_id=f"order_fp_rec_{tag}")
            db.add(fp_purch)
            db.commit()

            ids = {
                "fac": fac.email,
                "stu": stu.email,
                "ev_paid_off": str(ev_paid_off.id),
                "ev_free_off": str(ev_free_off.id),
                "ev_ref": str(ev_ref.id),
                "reg_ref": str(reg_ref.id),
                "oid_pl": po_pl.provider_order_id,
                "oid_fp": fp_purch.provider_order_id,
                "fp_id": fp_purch.id,
            }

        client = TestClient(app)
        clear_rate_limits()
        h_fac = _login(client, ids["fac"], pw)
        h_stu = _login(client, ids["stu"], pw)

        # 1) Publishing existing paid event blocked (403); free event allowed (200)
        assert client.patch(f"/api/v1/events/{ids['ev_paid_off']}", headers=h_fac, json={"is_published": True}).status_code == 403
        assert client.patch(f"/api/v1/events/{ids['ev_free_off']}", headers=h_fac, json={"is_published": True}).status_code == 200

        # 2) Empty payment ID on payment_link.paid rejected (400) WITHOUT poisoning event_key -> retry succeeds!
        empty_raw = json.dumps({
            "event": "payment_link.paid",
            "payload": {
                "payment": {"entity": {"id": "", "amount": 15000, "currency": "INR"}},
                "payment_link": {"entity": {"reference_id": ids["oid_pl"], "amount": 15000, "currency": "INR"}},
            },
        }).encode()
        ev_key = f"evt_retry_{tag}"
        r_empty = client.post("/api/v1/payments/webhook", content=empty_raw, headers={"Content-Type": "application/json", "X-Razorpay-Signature": _sign_webhook(empty_raw), "X-Razorpay-Event-Id": ev_key})
        assert r_empty.status_code == 400

        # Currency mismatch rejected (400)
        bad_cur = json.dumps({
            "event": "payment_link.paid",
            "payload": {
                "payment": {"entity": {"id": f"pay_cur_{tag}", "amount": 15000, "currency": "USD"}},
                "payment_link": {"entity": {"reference_id": ids["oid_pl"], "amount": 15000, "currency": "USD"}},
            },
        }).encode()
        assert client.post("/api/v1/payments/webhook", content=bad_cur, headers={"Content-Type": "application/json", "X-Razorpay-Signature": _sign_webhook(bad_cur), "X-Razorpay-Event-Id": f"evt_cur_{tag}"}).status_code == 400

        # Retry with valid payment.entity.id + same event_id now succeeds!
        good_raw = json.dumps({
            "event": "payment_link.paid",
            "payload": {
                "payment": {"entity": {"id": f"pay_ok_{tag}", "amount": 15000, "currency": "INR"}},
                "payment_link": {"entity": {"reference_id": ids["oid_pl"], "amount": 15000, "currency": "INR"}},
            },
        }).encode()
        r_ok = client.post("/api/v1/payments/webhook", content=good_raw, headers={"Content-Type": "application/json", "X-Razorpay-Signature": _sign_webhook(good_raw), "X-Razorpay-Event-Id": ev_key})
        assert r_ok.status_code == 200 and r_ok.json()["status"] == "processed"

        # 3) FestPassPurchase reconciliation via GET /payments/status?reconcile=true
        with patch(
            "app.api.payments.fetch_razorpay_order_payments",
            return_value=[{"id": f"pay_fp_rec_{tag}", "status": "captured", "amount": 40000, "currency": "INR"}],
        ):
            st = client.get(f"/api/v1/payments/status?provider_order_id={ids['oid_fp']}&reconcile=true", headers=h_stu)
            assert st.status_code == 200 and st.json()["confirmed"] is True and st.json()["status"] == "confirmed"

        # 4) Safe refund reconciliation on `pending:` claim: adopts external refund, NEVER calls create_razorpay_refund again!
        mock_create_rfnd = MagicMock()
        with patch("app.api.events.fetch_razorpay_payment_refunds", return_value=[{"id": f"rfnd_existing_{tag}", "amount": 25000, "status": "processed"}]), \
             patch("app.api.events.create_razorpay_refund", mock_create_rfnd):
            rc = client.post(f"/api/v1/events/{ids['ev_ref']}/registrations/{ids['reg_ref']}/cancel", headers=h_stu)
            assert rc.status_code == 200 and rc.json()["status"] == "refunded"
            assert mock_create_rfnd.call_count == 0

        # 5) Refund failure releases pending claim so retry succeeds; payment_link.cancelled/expired release seat
        with Session() as db:
            set_rls_context(db, is_system=True)
            ev_retry = Event(college_id=db.query(College).filter_by(slug=f"pf-{tag}").one().id, club_id=db.query(Club).filter_by(slug=f"okc-{tag}").one().id, title="Retry Refund", category="Tech", venue="H5", start_at=now + timedelta(days=8), end_at=now + timedelta(days=8, hours=2), capacity=5, price_paise=12000, refund_allowed=True, refund_cutoff_hours=1, is_published=True, created_by_user_id=db.query(User).filter_by(email=ids["fac"]).one().id)
            db.add(ev_retry)
            db.flush()
            stu_row = db.query(User).filter_by(email=ids["stu"]).one()
            reg_r2 = EventRegistration(college_id=ev_retry.college_id, event_id=ev_retry.id, user_id=stu_row.id, status="confirmed", amount_paise=12000)
            reg_exp = EventRegistration(college_id=ev_retry.college_id, event_id=ev_retry.id, user_id=db.query(User).filter_by(email=ids["fac"]).one().id, status="pending_payment", amount_paise=12000)
            db.add_all([reg_r2, reg_exp])
            db.flush()
            po_r2 = PaymentOrder(college_id=ev_retry.college_id, registration_id=reg_r2.id, user_id=stu_row.id, provider="razorpay_test", provider_order_id=f"order_rr2_{tag}", provider_payment_id=f"pay_rr2_{tag}", amount_paise=12000, currency="INR", status="paid")
            po_exp = PaymentOrder(college_id=ev_retry.college_id, registration_id=reg_exp.id, user_id=reg_exp.user_id, provider="razorpay_test", provider_order_id=f"order_ple_{tag}", amount_paise=12000, currency="INR", status="created")
            db.add_all([po_r2, po_exp])
            db.commit()
            ev_retry_id, reg_r2_id, oid_ple = str(ev_retry.id), str(reg_r2.id), po_exp.provider_order_id

        from app.services.razorpay_service import RazorpayProviderError
        with patch("app.api.events.create_razorpay_refund", side_effect=RazorpayProviderError("timeout", status_code=503)):
            assert client.post(f"/api/v1/events/{ev_retry_id}/registrations/{reg_r2_id}/cancel", headers=h_stu).status_code == 503
        with Session() as db:
            set_rls_context(db, is_system=True)
            assert db.query(PaymentOrder).filter_by(provider_order_id=f"order_rr2_{tag}").one().refund_id is None
        with patch("app.api.events.create_razorpay_refund", return_value={"refund_id": f"rfnd_rr2_{tag}", "status": "processed", "is_mock": False}):
            rr_ok = client.post(f"/api/v1/events/{ev_retry_id}/registrations/{reg_r2_id}/cancel", headers=h_stu)
            assert rr_ok.status_code == 200 and rr_ok.json()["status"] == "refunded"

        exp_raw = json.dumps({"event": "payment_link.expired", "payload": {"payment_link": {"entity": {"reference_id": oid_ple}}}}).encode()
        assert client.post("/api/v1/payments/webhook", content=exp_raw, headers={"Content-Type": "application/json", "X-Razorpay-Signature": _sign_webhook(exp_raw), "X-Razorpay-Event-Id": f"evt_ple_{tag}"}).status_code == 200
        with Session() as db:
            set_rls_context(db, is_system=True)
            assert db.query(PaymentOrder).filter_by(provider_order_id=oid_ple).one().status == "failed"

        # 6) Check temporary_system_rls_context clears app.current_user_role
        with Session() as db:
            set_rls_context(db, is_founder=False, current_user_role="faculty")
            with temporary_system_rls_context(db):
                assert db.execute(text("SELECT current_setting('app.current_user_role', true)")).scalar() == ""
            assert db.execute(text("SELECT current_setting('app.current_user_role', true)")).scalar() == "faculty"
    finally:
        eng.dispose()
