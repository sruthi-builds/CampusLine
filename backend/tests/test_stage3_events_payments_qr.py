"""Stage 3 tests: seat locking concurrency, webhooks, waitlist expiry, QR duplicates, sheet restore, isolation."""

from __future__ import annotations

import json
import os
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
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
from app.models.stage3 import Event, EventRegistration, PaymentOrder, QrTicket
from app.services.razorpay_service import compute_payment_signature, verify_webhook_signature
from app.worker import release_expired_reservations_and_waitlist

PG_MIG_URL = os.getenv("TEST_STAGE3_MIGRATION_URL") or os.getenv("TEST_STAGE2B_MIGRATION_URL")
PG_APP_URL = os.getenv("TEST_STAGE3_APP_URL") or os.getenv("TEST_STAGE2B_APP_URL")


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


def _sign_webhook(raw_body: bytes) -> str:
    import hashlib
    import hmac

    from app.core.config import get_settings

    sec = (get_settings().razorpay_webhook_secret or "rzp_webhook_dev_secret_campusline").encode("utf-8")
    return hmac.new(sec, raw_body, hashlib.sha256).hexdigest()


@pytest.fixture()
def s3_env():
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
        c1 = College(name="Alpha", slug="alpha", timezone="Asia/Kolkata")
        c2 = College(name="Beta", slug="beta", timezone="Asia/Kolkata")
        db.add_all([c1, c2])
        db.flush()
        pw = hash_password("TestPass#123")
        now = datetime.now(UTC)

        def mk(cid, email, role):
            u = User(college_id=cid, email=email, password_hash=pw, role=role, status="active", name=email.split("@")[0], email_verified_at=now)
            db.add(u)
            db.flush()
            return u

        fac1 = mk(c1.id, "f1@a.edu", "faculty")
        fac2 = mk(c2.id, "f2@b.edu", "faculty")
        s1 = mk(c1.id, "s1@a.edu", "student")
        s2 = mk(c1.id, "s2@a.edu", "student")
        s3 = mk(c1.id, "s3@a.edu", "student")
        sb = mk(c2.id, "sb@b.edu", "student")

        club1 = Club(college_id=c1.id, name="Tech Club", slug="tech-club", category="Tech", created_by_user_id=fac1.id)
        club2 = Club(college_id=c1.id, name="Art Club", slug="art-club", category="Arts", created_by_user_id=fac1.id)
        club_b = Club(college_id=c2.id, name="Beta Club", slug="beta-club", category="Tech", created_by_user_id=fac2.id)
        db.add_all([club1, club2, club_b])
        db.flush()
        db.add_all([
            ClubRole(college_id=c1.id, club_id=club1.id, user_id=fac1.id, role="faculty_coordinator"),
            ClubRole(college_id=c1.id, club_id=club2.id, user_id=fac2.id if False else fac1.id, role="faculty_advisor"),
            ClubRole(college_id=c2.id, club_id=club_b.id, user_id=fac2.id, role="faculty_coordinator"),
        ])
        headers = {
            "fac1": _auth(db, fac1),
            "fac2": _auth(db, fac2),
            "s1": _auth(db, s1),
            "s2": _auth(db, s2),
            "s3": _auth(db, s3),
            "sb": _auth(db, sb),
        }
        db.commit()
        ids = {"c1": c1.id, "club1": club1.id, "club2": club2.id, "club_b": club_b.id, "s1": s1.id, "s2": s2.id, "s3": s3.id}
    with TestClient(app) as client:
        yield client, SessionLocal, headers, ids
    app.dependency_overrides.pop(get_db, None)
    engine.dispose()


def test_events_payments_webhooks_waitlist_qr_and_sheet_restore(s3_env):
    client, SessionLocal, headers, ids = s3_env
    now = datetime.now(UTC)

    # Create paid single-seat event with waitlist + OD.
    ev_resp = client.post(
        "/api/v1/events",
        headers=headers["fac1"],
        json={
            "club_id": str(ids["club1"]),
            "title": "Hack Night",
            "category": "Tech",
            "venue": "Auditorium",
            "start_at": (now + timedelta(days=3)).isoformat(),
            "end_at": (now + timedelta(days=3, hours=4)).isoformat(),
            "capacity": 1,
            "price_paise": 25000,
            "waitlist_enabled": True,
            "od_eligible": True,
            "refund_allowed": True,
            "refund_cutoff_hours": 1,
        },
    )
    assert ev_resp.status_code == 201
    ev_id = ev_resp.json()["id"]

    # Cross-college student gets 404; advisor cannot create event on club2 (403).
    assert client.get(f"/api/v1/events/{ev_id}", headers=headers["sb"]).status_code == 404
    assert client.post(
        "/api/v1/events",
        headers=headers["fac1"],
        json={
            "club_id": str(ids["club2"]),
            "title": "Denied",
            "start_at": (now + timedelta(days=1)).isoformat(),
            "end_at": (now + timedelta(days=1, hours=2)).isoformat(),
            "capacity": 10,
        },
    ).status_code == 403

    # s1 reserves last seat (pending_payment), s2 & s3 go to waitlist.
    r1 = client.post(f"/api/v1/events/{ev_id}/register", headers=headers["s1"], json={})
    assert r1.status_code == 201 and r1.json()["status"] == "pending_payment"
    assert r1.json()["qr_payload"] is None  # NO ticket before server payment confirmation!
    order_id = r1.json()["payment_order"]["provider_order_id"]

    r2 = client.post(f"/api/v1/events/{ev_id}/register", headers=headers["s2"], json={})
    assert r2.status_code == 201 and r2.json()["status"] == "waitlisted"
    r3 = client.post(f"/api/v1/events/{ev_id}/register", headers=headers["s3"], json={})
    assert r3.status_code == 201 and r3.json()["status"] == "waitlisted"

    # Bad signature rejected (400) -> still pending_payment, no QR ticket.
    assert client.post(
        "/api/v1/payments/confirm",
        headers=headers["s1"],
        json={"provider_order_id": order_id, "provider_payment_id": "pay_bad", "razorpay_signature": "deadbeef"},
    ).status_code == 400

    # Valid signature confirms payment -> issues QR ticket.
    good_pay_id = f"pay_test_{uuid.uuid4().hex[:10]}"
    sig = compute_payment_signature(order_id, good_pay_id)
    conf = client.post(
        "/api/v1/payments/confirm",
        headers=headers["s1"],
        json={"provider_order_id": order_id, "provider_payment_id": good_pay_id, "razorpay_signature": sig},
    )
    assert conf.status_code == 200 and conf.json()["status"] == "confirmed"
    qr_payload = conf.json()["qr_payload"]

    # Duplicate Razorpay webhook is safely ignored (idempotent).
    wh_body = json.dumps({"event": "payment.captured", "payload": {"payment": {"entity": {"order_id": order_id, "id": good_pay_id, "amount": 25000, "currency": "INR"}}}}).encode()
    wh_sig = _sign_webhook(wh_body)
    assert verify_webhook_signature(wh_body, wh_sig) is True
    w1 = client.post("/api/v1/payments/webhook", content=wh_body, headers={"X-Razorpay-Signature": wh_sig, "X-Razorpay-Event-Id": "evt_dup_1", "Content-Type": "application/json"})
    w2 = client.post("/api/v1/payments/webhook", content=wh_body, headers={"X-Razorpay-Signature": wh_sig, "X-Razorpay-Event-Id": "evt_dup_1", "Content-Type": "application/json"})
    assert w1.status_code == 200 and w1.json()["status"] == "processed"
    assert w2.status_code == 200 and w2.json()["status"] == "duplicate_ignored"

    # Faculty coordinator CANNOT scan by default; must be explicitly assigned to the event.
    assert client.post(f"/api/v1/events/{ev_id}/attendance/sessions", headers=headers["fac1"], json={"name": "Default Blocked"}).status_code == 403
    fac1_uid = client.get("/api/v1/auth/me", headers=headers["fac1"]).json()["id"]
    assert client.post(f"/api/v1/events/{ev_id}/scanners", headers=headers["fac1"], json={"user_id": fac1_uid}).status_code == 201
    # QR attendance scan: valid -> 201 + OD marked; duplicate -> 409; tampered -> 400.
    sess = client.post(f"/api/v1/events/{ev_id}/attendance/sessions", headers=headers["fac1"], json={"name": "Day 1 Check-in"})
    assert sess.status_code == 201
    sess_id = sess.json()["id"]
    scan1 = client.post(f"/api/v1/events/{ev_id}/attendance/scan", headers=headers["fac1"], json={"session_id": sess_id, "qr_payload": qr_payload})
    assert scan1.status_code == 201
    scan_dup = client.post(f"/api/v1/events/{ev_id}/attendance/scan", headers=headers["fac1"], json={"session_id": sess_id, "qr_payload": qr_payload})
    assert scan_dup.status_code == 409
    assert client.post(f"/api/v1/events/{ev_id}/attendance/scan", headers=headers["fac1"], json={"session_id": sess_id, "qr_payload": qr_payload + "x"}).status_code == 400

    # Wallet shows confirmed ticket with attended=True & od_marked=True.
    wallet = client.get("/api/v1/wallet/tickets", headers=headers["s1"]).json()
    assert len(wallet) == 1 and wallet[0]["attended"] is True and wallet[0]["od_marked"] is True

    # Sheet snapshot & restore MUST preserve payment status & order intact.
    reg1_id = r1.json()["id"]
    client.patch(f"/api/v1/events/{ev_id}/registrations/{reg1_id}", headers=headers["fac1"], json={"sheet_notes": "VIP table"})
    snap = client.post(f"/api/v1/events/{ev_id}/sheet/snapshot?note=v1", headers=headers["fac1"])
    assert snap.status_code == 201
    ver_id = snap.json()["id"]
    client.patch(f"/api/v1/events/{ev_id}/registrations/{reg1_id}", headers=headers["fac1"], json={"sheet_notes": "Overwritten"})
    rest = client.post(f"/api/v1/events/{ev_id}/sheet/versions/{ver_id}/restore", headers=headers["fac1"])
    assert rest.status_code == 200

    with SessionLocal() as db:
        reg_row = db.query(EventRegistration).filter(EventRegistration.id == uuid.UUID(reg1_id)).one()
        ord_row = db.query(PaymentOrder).filter(PaymentOrder.registration_id == reg_row.id).one()
        assert reg_row.sheet_notes == "VIP table"
        assert reg_row.status == "confirmed"
        assert ord_row.status == "paid"

    # CSV exports work.
    csv_reg = client.get(f"/api/v1/events/{ev_id}/registrations/export", headers=headers["fac1"])
    assert csv_reg.status_code == 200 and "text/csv" in csv_reg.headers["content-type"]
    csv_od = client.get(f"/api/v1/events/{ev_id}/od/export", headers=headers["fac1"])
    assert csv_od.status_code == 200 and "s1@a.edu" in csv_od.text

    # s1 cancels within refund window -> refunded, QR revoked, s2 gets waitlist offer!
    can = client.post(f"/api/v1/events/{ev_id}/registrations/{reg1_id}/cancel", headers=headers["s1"])
    assert can.status_code == 200 and can.json()["status"] == "refunded"
    assert client.post(f"/api/v1/events/{ev_id}/attendance/scan", headers=headers["fac1"], json={"session_id": sess_id, "qr_payload": qr_payload}).status_code == 409

    with SessionLocal() as db:
        r2_row = db.query(EventRegistration).filter(EventRegistration.id == uuid.UUID(r2.json()["id"])).one()
        assert r2_row.status == "waitlist_offered"
        # Expire s2's waitlist offer -> worker promotes s3!
        r2_row.reservation_expires_at = datetime.now(UTC) - timedelta(minutes=5)
        db.commit()
        released = release_expired_reservations_and_waitlist(db)
        assert released == 1
        r3_row = db.query(EventRegistration).filter(EventRegistration.id == uuid.UUID(r3.json()["id"])).one()
        assert r3_row.status == "waitlist_offered"

    # Waitlist accept creates pending_payment order for s3, then payment failure releases seat.
    acc = client.post(f"/api/v1/events/{ev_id}/waitlist/accept", headers=headers["s3"])
    assert acc.status_code == 200 and acc.json()["status"] == "pending_payment"
    s3_order_id = acc.json()["payment_order"]["provider_order_id"]
    fail = client.post("/api/v1/payments/fail", headers=headers["s3"], json={"provider_order_id": s3_order_id, "reason": "abandoned"})
    assert fail.status_code == 200 and fail.json()["seat_released"] is True


def test_team_creation_and_duplicate_join_rules(s3_env):
    client, _, headers, ids = s3_env
    now = datetime.now(UTC)
    ev = client.post(
        "/api/v1/events",
        headers=headers["fac1"],
        json={
            "club_id": str(ids["club1"]),
            "title": "Buildathon",
            "start_at": (now + timedelta(days=5)).isoformat(),
            "end_at": (now + timedelta(days=5, hours=6)).isoformat(),
            "capacity": 10,
            "is_team_event": True,
            "team_min_size": 2,
            "team_max_size": 2,
        },
    ).json()
    t = client.post(f"/api/v1/events/{ev['id']}/teams", headers=headers["s1"], json={"name": "Alpha Squad"})
    assert t.status_code == 201
    code = t.json()["invite_code"]
    j2 = client.post(f"/api/v1/events/{ev['id']}/teams/join", headers=headers["s2"], json={"invite_code": code})
    assert j2.status_code == 200 and len(j2.json()["member_ids"]) == 2
    # Team full -> s3 rejected (409).
    j3 = client.post(f"/api/v1/events/{ev['id']}/teams/join", headers=headers["s3"], json={"invite_code": code})
    assert j3.status_code == 409


@pytest.mark.skipif(
    not (PG_MIG_URL and PG_APP_URL),
    reason="Set TEST_STAGE3_MIGRATION_URL and TEST_STAGE3_APP_URL for isolated PG concurrency tests.",
)
def test_two_users_competing_for_last_seat_postgres_rls():
    admin_eng = create_engine(PG_MIG_URL, future=True)
    app_eng = create_engine(PG_APP_URL, future=True, pool_size=6, max_overflow=4)
    AdminSession = sessionmaker(bind=admin_eng, future=True)
    AppSession = sessionmaker(bind=app_eng, future=True)

    def override_get_db():
        db = AppSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    tag = uuid.uuid4().hex[:8]
    try:
        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            c = College(name=f"S3C {tag}", slug=f"s3c-{tag}", timezone="Asia/Kolkata")
            db.add(c)
            db.flush()
            pw = hash_password("TestPass#123")
            now = datetime.now(UTC)
            fac = User(college_id=c.id, email=f"f.{tag}@s3.edu", password_hash=pw, role="faculty", status="active", name="F", email_verified_at=now)
            s1 = User(college_id=c.id, email=f"s1.{tag}@s3.edu", password_hash=pw, role="student", status="active", name="S1", email_verified_at=now)
            s2 = User(college_id=c.id, email=f"s2.{tag}@s3.edu", password_hash=pw, role="student", status="active", name="S2", email_verified_at=now)
            db.add_all([fac, s1, s2])
            db.flush()
            club = Club(college_id=c.id, name=f"Club {tag}", slug=f"c-{tag}", category="Tech", created_by_user_id=fac.id)
            db.add(club)
            db.flush()
            ev = Event(
                college_id=c.id,
                club_id=club.id,
                title=f"LastSeat {tag}",
                start_at=now + timedelta(days=2),
                end_at=now + timedelta(days=2, hours=2),
                capacity=1,
                price_paise=0,
                waitlist_enabled=False,
                created_by_user_id=fac.id,
            )
            db.add(ev)
            db.flush()
            h1 = _auth(db, s1)
            h2 = _auth(db, s2)
            db.commit()
            ev_id = ev.id

        barrier = threading.Barrier(2)

        def compete(hdr):
            with TestClient(app) as local_client:
                barrier.wait()
                return local_client.post(f"/api/v1/events/{ev_id}/register", headers=hdr, json={}).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = sorted(pool.map(compete, [h1, h2]))
        assert statuses == [201, 409], f"Expected [201, 409], got {statuses}"

        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            assert db.query(EventRegistration).filter(EventRegistration.event_id == ev_id, EventRegistration.status == "confirmed").count() == 1
            assert db.query(QrTicket).filter(QrTicket.event_id == ev_id).count() == 1
            assert db.execute(text("SELECT rolbypassrls FROM pg_roles WHERE rolname = 'campusline_app'")).scalar() is False
    finally:
        app.dependency_overrides.pop(get_db, None)
        admin_eng.dispose()
        app_eng.dispose()
