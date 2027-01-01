"""Regression tests for Razorpay fest pass payments, idempotency, pass detail, and QR attendance."""

from __future__ import annotations

import hashlib
import hmac
import json
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import Settings, get_settings
from app.core.database import Base, get_db
from app.core.rate_limit import clear_rate_limits
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import College, CollegeDomain, User
from app.models.stage4 import Fest, FestCoordinator, FestPass, FestPassPurchase
from app.services.razorpay_service import (
    compute_payment_signature,
    validate_razorpay_credentials_pairing,
)


@pytest.fixture()
def env(monkeypatch):
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("JWT_SECRET", "test-secret-key-at-least-32-bytes-long-ok")
    monkeypatch.setenv("QR_SIGNING_SECRET", "test-qr-signing-secret-at-least-32-bytes")
    monkeypatch.setenv("RAZORPAY_MODE", "test")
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
        db.add(CollegeDomain(college_id=col.id, domain="snuchennai.edu.in"))

        admin = User(
            college_id=col.id,
            email="admin@snuchennai.edu.in",
            name="Admin One",
            role="college_admin",
            status="active",
            is_college_admin=True,
            password_hash=pw,
            email_verified_at=now,
        )
        coord = User(
            college_id=col.id,
            email="coord@snuchennai.edu.in",
            name="Staff Coordinator",
            role="faculty",
            status="active",
            password_hash=pw,
            email_verified_at=now,
        )
        stu1 = User(
            college_id=col.id,
            email="stu1@snuchennai.edu.in",
            name="Student One",
            role="student",
            status="active",
            password_hash=pw,
            email_verified_at=now,
        )
        stu2 = User(
            college_id=col.id,
            email="stu2@snuchennai.edu.in",
            name="Student Two",
            role="student",
            status="active",
            password_hash=pw,
            email_verified_at=now,
        )
        db.add_all([admin, coord, stu1, stu2])
        db.flush()

        # Ongoing fest (open for check-in right now)
        fest_now = Fest(
            college_id=col.id,
            name="SNUC Live Fest",
            description="Live fest",
            start_at=now - timedelta(minutes=30),
            end_at=now + timedelta(hours=6),
            is_paid=True,
            pass_price_paise=49900,
            pass_capacity=100,
            is_published=True,
            created_by_user_id=admin.id,
        )
        # Future fest (like TechNova Jan 2027)
        fest_future = Fest(
            college_id=col.id,
            name="SNUC TechNova 2027",
            description="Annual Tech Fest",
            start_at=now + timedelta(days=10),
            end_at=now + timedelta(days=12),
            is_paid=True,
            pass_price_paise=49900,
            pass_capacity=200,
            is_published=True,
            created_by_user_id=admin.id,
        )
        db.add_all([fest_now, fest_future])
        db.flush()

        db.add(
            FestCoordinator(
                college_id=col.id,
                fest_id=fest_now.id,
                user_id=coord.id,
                appointed_by_user_id=admin.id,
            )
        )

        pass_now = FestPass(
            college_id=col.id,
            fest_id=fest_now.id,
            name="General Admission Pass",
            pass_type="common",
            price_paise=49900,
            capacity=100,
        )
        pass_future = FestPass(
            college_id=col.id,
            fest_id=fest_future.id,
            name="General Admission Pass",
            pass_type="common",
            price_paise=49900,
            capacity=200,
        )
        db.add_all([pass_now, pass_future])
        db.commit()

        ids = {
            "college_id": str(col.id),
            "fest_now_id": str(fest_now.id),
            "fest_future_id": str(fest_future.id),
            "pass_now_id": str(pass_now.id),
            "pass_future_id": str(pass_future.id),
        }

    client = TestClient(app)

    def login(email: str) -> dict[str, str]:
        r = client.post("/api/v1/auth/login", json={"email": email, "password": "Pass#12345"})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    headers = {
        "admin": login("admin@snuchennai.edu.in"),
        "coord": login("coord@snuchennai.edu.in"),
        "stu1": login("stu1@snuchennai.edu.in"),
        "stu2": login("stu2@snuchennai.edu.in"),
    }

    yield client, SL, ids, headers

    clear_rate_limits()
    app.dependency_overrides.clear()
    engine.dispose()
    get_settings.cache_clear()


def _webhook_headers(raw_body: bytes, event_id: str) -> dict[str, str]:
    sig = hmac.new(b"rzp_webhook_dev_secret_campusline", raw_body, hashlib.sha256).hexdigest()
    return {
        "X-Razorpay-Signature": sig,
        "X-Razorpay-Event-Id": event_id,
        "Content-Type": "application/json",
    }


def test_razorpay_mode_and_key_pairing_validation(monkeypatch):
    with pytest.raises(ValueError, match="RAZORPAY_MODE=test requires"):
        Settings(
            app_env="production",
            jwt_secret="x" * 32,
            file_encryption_key="y" * 32,
            email_payload_encryption_key="z" * 32,
            qr_signing_secret="q" * 32,
            razorpay_mode="test",
            razorpay_key_id="rzp_live_123",
            razorpay_key_secret="secret123",
        )
    monkeypatch.setenv("RAZORPAY_MODE", "test")
    monkeypatch.setenv("RAZORPAY_KEY_ID", "rzp_test_123")
    monkeypatch.setenv("RAZORPAY_KEY_SECRET", "")
    get_settings.cache_clear()
    ok, reason = validate_razorpay_credentials_pairing()
    assert ok is False
    assert reason == "Razorpay key ID and key secret must both be configured."
    get_settings.cache_clear()


def test_idempotent_purchase_fail_retry_and_no_duplicate_pass(env):
    client, _SL, ids, headers = env
    pass_id = ids["pass_future_id"]

    # 1. Repeated clicks with same idempotency_key reuse the exact same pending order
    r1 = client.post(
        f"/api/v1/fests/passes/{pass_id}/purchase",
        headers=headers["stu1"],
        json={"selected_event_ids": [], "idempotency_key": "idem-click-1"},
    )
    assert r1.status_code == 201, r1.text
    d1 = r1.json()
    assert d1["status"] == "pending_payment"
    order_id = d1["payment_order"]["provider_order_id"]

    r2 = client.post(
        f"/api/v1/fests/passes/{pass_id}/purchase",
        headers=headers["stu1"],
        json={"selected_event_ids": [], "idempotency_key": "idem-click-1"},
    )
    assert r2.status_code == 201, r2.text
    assert r2.json()["id"] == d1["id"]
    assert r2.json()["payment_order"]["provider_order_id"] == order_id
    assert r2.json()["resumed"] is True

    # 2. Failed/cancelled payment marks attempt as payment_failed (NOT blocking retry)
    rf = client.post(
        "/api/v1/payments/fest-fail",
        headers=headers["stu1"],
        json={"provider_order_id": order_id, "reason": "cancelled_by_student"},
    )
    assert rf.status_code == 200, rf.text
    assert rf.json()["status"] == "payment_failed"

    # 3. Retry purchase creates a fresh order and confirms with HMAC signature
    r3 = client.post(
        f"/api/v1/fests/passes/{pass_id}/purchase",
        headers=headers["stu1"],
        json={"selected_event_ids": [], "idempotency_key": "idem-click-2"},
    )
    assert r3.status_code == 201, r3.text
    order_id_2 = r3.json()["payment_order"]["provider_order_id"]
    assert order_id_2 != order_id

    pay_id = "pay_test_confirm_001"
    sig = compute_payment_signature(order_id_2, pay_id)
    rc = client.post(
        "/api/v1/payments/fest-confirm",
        headers=headers["stu1"],
        json={
            "provider_order_id": order_id_2,
            "provider_payment_id": pay_id,
            "razorpay_signature": sig,
        },
    )
    assert rc.status_code == 200, rc.text
    assert rc.json()["status"] == "confirmed"
    assert rc.json()["qr_payload"].startswith("clfp1.")

    # 4. Duplicate purchase after confirmation is blocked (409)
    r_dup = client.post(
        f"/api/v1/fests/passes/{pass_id}/purchase",
        headers=headers["stu1"],
        json={"selected_event_ids": []},
    )
    assert r_dup.status_code == 409

    # 5. Future event pass (TechNova 2027) is marked 'valid', NOT 'expired', and detail endpoint works
    my_passes = client.get("/api/v1/fests/my-passes", headers=headers["stu1"]).json()
    confirmed_list = [p for p in my_passes if p["status"] == "confirmed"]
    assert len(confirmed_list) == 1
    p_item = confirmed_list[0]
    assert p_item["pass_state"] == "valid"
    assert p_item["fest_name"] == "SNUC TechNova 2027"
    assert p_item["holder_email"] == "stu1@snuchennai.edu.in"
    assert p_item["qr_payload"].startswith("clfp1.")

    detail = client.get(f"/api/v1/fests/my-passes/{p_item['id']}", headers=headers["stu1"])
    assert detail.status_code == 200, detail.text
    assert detail.json()["pass_state"] == "valid"


def test_delayed_and_duplicate_webhooks(env):
    client, _SL, ids, headers = env
    pass_id = ids["pass_now_id"]

    r1 = client.post(
        f"/api/v1/fests/passes/{pass_id}/purchase",
        headers=headers["stu2"],
        json={"selected_event_ids": []},
    )
    assert r1.status_code == 201
    purch_id = r1.json()["id"]
    order_id = r1.json()["payment_order"]["provider_order_id"]

    # Simulate hold expiring before delayed capture webhook arrives
    with _SL() as db:
        row = db.query(FestPassPurchase).filter(FestPassPurchase.id == UUID(purch_id)).one()
        row.status = "expired"
        row.reservation_expires_at = None
        db.commit()

    payload = json.dumps(
        {
            "event": "payment.captured",
            "payload": {
                "payment": {
                    "entity": {
                        "id": "pay_delayed_001",
                        "order_id": order_id,
                        "amount": 49900,
                        "currency": "INR",
                    }
                }
            },
        }
    ).encode()
    wh1 = client.post("/api/v1/payments/webhook", content=payload, headers=_webhook_headers(payload, "evt_delay_1"))
    assert wh1.status_code == 200, wh1.text
    assert wh1.json()["status"] == "processed"

    # Duplicate webhook is ignored idempotently
    wh2 = client.post("/api/v1/payments/webhook", content=payload, headers=_webhook_headers(payload, "evt_delay_1"))
    assert wh2.status_code == 200, wh2.text
    assert wh2.json()["status"] == "duplicate_ignored"

    passes = client.get("/api/v1/fests/my-passes", headers=headers["stu2"]).json()
    assert len(passes) == 1
    assert passes[0]["status"] == "confirmed"
    assert passes[0]["pass_state"] == "valid"
    assert passes[0]["qr_payload"].startswith("clfp1.")


def test_qr_attendance_scanning_security_and_repeat_rejection(env):
    client, _SL, ids, headers = env
    pass_now = ids["pass_now_id"]
    fest_now = ids["fest_now_id"]
    fest_future = ids["fest_future_id"]

    # Purchase & confirm pass for stu1 on live fest
    r1 = client.post(
        f"/api/v1/fests/passes/{pass_now}/purchase",
        headers=headers["stu1"],
        json={"selected_event_ids": []},
    )
    order_id = r1.json()["payment_order"]["provider_order_id"]
    pay_id = "pay_qr_scan_001"
    sig = compute_payment_signature(order_id, pay_id)
    rc = client.post(
        "/api/v1/payments/fest-confirm",
        headers=headers["stu1"],
        json={
            "provider_order_id": order_id,
            "provider_payment_id": pay_id,
            "razorpay_signature": sig,
        },
    )
    assert rc.status_code == 200
    qr_token = rc.json()["qr_payload"]

    # 1. Student cannot access fest scanner (403)
    unauth = client.post(
        f"/api/v1/fests/{fest_now}/attendance/scan",
        headers=headers["stu1"],
        json={"qr_payload": qr_token},
    )
    assert unauth.status_code == 403

    # 2. Tampered QR rejected (400)
    bad_qr = client.post(
        f"/api/v1/fests/{fest_now}/attendance/scan",
        headers=headers["coord"],
        json={"qr_payload": qr_token[:-4] + "0000"},
    )
    assert bad_qr.status_code == 400

    # 3. Wrong fest rejected (400)
    wrong_fest = client.post(
        f"/api/v1/fests/{fest_future}/attendance/scan",
        headers=headers["admin"],
        json={"qr_payload": qr_token},
    )
    assert wrong_fest.status_code == 400

    # 4. Authorized coordinator scans valid QR -> checked_in
    ok_scan = client.post(
        f"/api/v1/fests/{fest_now}/attendance/scan",
        headers=headers["coord"],
        json={"qr_payload": qr_token},
    )
    assert ok_scan.status_code == 200, ok_scan.text
    body = ok_scan.json()
    assert body["status"] == "checked_in"
    assert body["holder_email"] == "stu1@snuchennai.edu.in"
    assert body["checked_in_by"] == "Staff Coordinator"
    assert body["checked_in_at"]

    # 5. Repeated scan rejected (409)
    repeat_scan = client.post(
        f"/api/v1/fests/{fest_now}/attendance/scan",
        headers=headers["admin"],
        json={"qr_payload": qr_token},
    )
    assert repeat_scan.status_code == 409

    # 6. Student pass now reflects checked_in state
    my_passes = client.get("/api/v1/fests/my-passes", headers=headers["stu1"]).json()
    assert my_passes[0]["pass_state"] == "checked_in"
    assert my_passes[0]["checked_in_at"] is not None
