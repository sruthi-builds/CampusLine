"""Stage 5 completeness tests: Razorpay order/refund/link, paid fest passes & webhooks,
media upload sanitization, unread read cursors, push tokens, DM report snapshot,
event registration window/form validation, attendance rejections, fest coordinators,
and auth rate limiter.
"""

from __future__ import annotations

import hashlib
import hmac
import io
import json
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db
from app.core.rate_limit import clear_rate_limits, enforce_rate_limit
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import College, CollegeDomain, StudentProfile, User
from app.models.stage2 import Club, ClubRole
from app.models.stage3 import AttendanceRejection
from app.services.file_storage import sanitize_and_reencode_image
from app.services.razorpay_service import (
    create_razorpay_order,
    create_razorpay_payment_link,
    create_razorpay_refund,
)


def _make_png_bytes(color: tuple[int, int, int] = (40, 120, 200), size: tuple[int, int] = (64, 64)) -> bytes:
    img = Image.new("RGB", size, color=color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _sign_payment(order_id: str, payment_id: str, secret: str) -> str:
    msg = f"{order_id}|{payment_id}".encode()
    return hmac.new(secret.encode(), msg, hashlib.sha256).hexdigest()


def _sign_webhook(raw_body: bytes, secret: str) -> str:
    return hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()


@pytest.fixture()
def s5_env(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LOCAL_STORAGE_DIR", str(tmp_path / "files"))
    monkeypatch.setenv("MAIL_OUTBOX_DIR", str(tmp_path / "mail"))
    monkeypatch.setenv("QR_SIGNING_SECRET", "test-qr-secret-key-32-bytes-minimum!!")
    monkeypatch.setenv("RAZORPAY_KEY_SECRET", "test-rzp-key-secret-32-bytes-min!!")
    monkeypatch.setenv("RAZORPAY_WEBHOOK_SECRET", "test-rzp-wh-secret-32-bytes-min!!")
    monkeypatch.setenv("FILE_ENCRYPTION_KEY", "A" * 43 + "=")

    from app.core.config import get_settings

    get_settings.cache_clear()
    eng = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(eng)
    Local = sessionmaker(bind=eng, future=True)

    def override_db():
        with Local() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    with Local() as db:
        c = College(name="S5 College", slug="s5c", timezone="Asia/Kolkata")
        c2 = College(name="Other College", slug="otherc", timezone="Asia/Kolkata")
        db.add_all([c, c2])
        db.flush()
        db.add(CollegeDomain(college_id=c.id, domain="s5c.edu.in", is_active=True))
        pwd = hash_password("TestPass#2026")
        fac = User(college_id=c.id, email="fac@s5c.edu.in", password_hash=pwd, role="college_admin", status="active", name="Dr. Fac")
        coord = User(college_id=c.id, email="coord@s5c.edu.in", password_hash=pwd, role="faculty", status="active", name="Prof. Coord")
        s1 = User(college_id=c.id, email="s1@s5c.edu.in", password_hash=pwd, role="student", status="active", name="Student One")
        s2 = User(college_id=c.id, email="s2@s5c.edu.in", password_hash=pwd, role="student", status="active", name="Student Two")
        other_s = User(college_id=c2.id, email="o@otherc.edu.in", password_hash=pwd, role="student", status="active", name="Other Student")
        founder = User(college_id=None, email="founder@campusline.app", password_hash=pwd, role="founder", status="active", name="Founder")
        db.add_all([fac, coord, s1, s2, other_s, founder])
        db.flush()
        db.add(StudentProfile(user_id=s1.id, college_id=c.id, reg_number="S1", batch="2024-2028", grad_year=2028, stream="CSE"))
        db.add(StudentProfile(user_id=s2.id, college_id=c.id, reg_number="S2", batch="2024-2028", grad_year=2028, stream="ECE"))
        club = Club(college_id=c.id, name="Robotics Club", slug="robotics", category="Tech", created_by_user_id=fac.id)
        db.add(club)
        db.flush()
        db.add(ClubRole(college_id=c.id, club_id=club.id, user_id=fac.id, role="faculty_coordinator", permissions_json={}))
        db.add(ClubRole(college_id=c.id, club_id=club.id, user_id=coord.id, role="faculty_coordinator", permissions_json={}))
        db.commit()
        ids = {
            "college_id": str(c.id),
            "club_id": str(club.id),
            "fac_id": str(fac.id),
            "s1_id": str(s1.id),
            "s2_id": str(s2.id),
            "other_id": str(other_s.id),
        }

    client = TestClient(app)

    def login(email: str) -> dict[str, str]:
        r = client.post("/api/v1/auth/login", json={"email": email, "password": "TestPass#2026"})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    try:
        yield client, Local, login, ids
    finally:
        app.dependency_overrides.clear()
        get_settings.cache_clear()


def test_razorpay_service_dev_mock_behavior(s5_env):
    order = create_razorpay_order(amount_paise=15000, currency="INR", receipt="rcpt_1")
    assert order["is_mock"] is True
    assert order["provider"] == "razorpay_mock_dev"
    assert order["provider_order_id"].startswith("order_test_")

    refund = create_razorpay_refund(payment_id="pay_mock_123", amount_paise=15000)
    assert refund["is_mock"] is True
    assert refund["refund_id"].startswith("rfnd_mock_")

    with pytest.raises(RuntimeError, match="RAZORPAY_KEY_ID"):
        create_razorpay_payment_link(
            amount_paise=15000,
            currency="INR",
            description="Test",
            reference_id="ref_1",
            callback_url="campusline://payment-return",
            customer_name="Student One",
            customer_email="s1@s5c.edu.in",
        )


def test_paid_fest_pass_flow_and_webhook_idempotency(s5_env):
    client, _Local, login, ids = s5_env
    fac_h = login("fac@s5c.edu.in")
    s1_h = login("s1@s5c.edu.in")
    s2_h = login("s2@s5c.edu.in")
    now = datetime.now(UTC)

    fest = client.post(
        "/api/v1/fests",
        headers=fac_h,
        json={
            "name": "TechFest 2026",
            "description": "Annual fest",
            "start_at": (now + timedelta(days=10)).isoformat(),
            "end_at": (now + timedelta(days=12)).isoformat(),
            "od_per_day": True,
            "max_sub_events_per_club": 1,
            "is_paid": True,
            "pass_price_paise": 50000,
            "pass_capacity": 50,
        },
    )
    assert fest.status_code == 201, fest.text
    fest_data = fest.json()
    fest_id = fest_data["id"]

    # Assign student coordinator to fest & test max_sub_events_per_club enforcement
    assign = client.post(f"/api/v1/fests/{fest_id}/coordinators", headers=fac_h, json={"user_id": ids["s1_id"]})
    assert assign.status_code == 201, assign.text

    ev1 = client.post(
        "/api/v1/events",
        headers=fac_h,
        json={
            "club_id": ids["club_id"],
            "title": "Bot Race",
            "venue": "Arena",
            "start_at": (now + timedelta(days=10, hours=1)).isoformat(),
            "end_at": (now + timedelta(days=10, hours=3)).isoformat(),
            "capacity": 30,
            "price_paise": 0,
            "is_published": True,
        },
    ).json()
    ev2 = client.post(
        "/api/v1/events",
        headers=fac_h,
        json={
            "club_id": ids["club_id"],
            "title": "Drone Duel",
            "venue": "Ground",
            "start_at": (now + timedelta(days=11, hours=1)).isoformat(),
            "end_at": (now + timedelta(days=11, hours=3)).isoformat(),
            "capacity": 30,
            "price_paise": 0,
            "is_published": True,
        },
    ).json()

    assert client.post(f"/api/v1/fests/{fest_id}/sub-events/{ev1['id']}", headers=s1_h).status_code == 200
    over_limit = client.post(f"/api/v1/fests/{fest_id}/sub-events/{ev2['id']}", headers=s1_h)
    assert over_limit.status_code == 409, over_limit.text

    # Remove fest coordinator and confirm access revoked
    assert client.delete(f"/api/v1/fests/{fest_id}/coordinators/{ids['s1_id']}", headers=fac_h).status_code == 200
    assert client.post(f"/api/v1/fests/{fest_id}/sub-events/{ev2['id']}", headers=s1_h).status_code == 403

    # Export fest OD CSV
    od_csv = client.get(f"/api/v1/fests/{fest_id}/od/export", headers=fac_h)
    assert od_csv.status_code == 200
    assert "text/csv" in od_csv.headers["content-type"]

    # Single-pass paid fest MUST start pending_payment (no free bypass!)
    pass_id = fest_data["pass_id"]
    assert pass_id is not None
    # Creating a second pass tier on the same fest is rejected under the single-pass model
    dup_fp = client.post(
        f"/api/v1/fests/{fest_id}/passes",
        headers=fac_h,
        json={"name": "Gold Pass", "pass_type": "common", "price_paise": 50000, "capacity": 50},
    )
    assert dup_fp.status_code == 409, dup_fp.text

    buy1 = client.post(f"/api/v1/fests/passes/{pass_id}/purchase", headers=s1_h, json={"selected_event_ids": []})
    assert buy1.status_code == 201, buy1.text
    b1 = buy1.json()
    assert b1["status"] == "pending_payment"
    assert b1["payment_order"]["provider_order_id"].startswith("order_test_")
    oid1 = b1["payment_order"]["provider_order_id"]

    # Bad signature rejected
    bad_conf = client.post(
        "/api/v1/payments/fest-confirm",
        headers=s1_h,
        json={"provider_order_id": oid1, "provider_payment_id": "pay_1", "razorpay_signature": "bad"},
    )
    assert bad_conf.status_code == 400

    # Valid signature confirms pass
    good_sig = _sign_payment(oid1, "pay_fest_1", "test-rzp-key-secret-32-bytes-min!!")
    good_conf = client.post(
        "/api/v1/payments/fest-confirm",
        headers=s1_h,
        json={"provider_order_id": oid1, "provider_payment_id": "pay_fest_1", "razorpay_signature": good_sig},
    )
    assert good_conf.status_code == 200, good_conf.text
    assert good_conf.json()["status"] == "confirmed"

    # Cancel confirmed paid pass triggers mock refund & frees seat count
    cancel = client.post(f"/api/v1/fests/passes/purchases/{b1['id']}/cancel", headers=s1_h)
    assert cancel.status_code == 200, cancel.text
    assert cancel.json()["status"] == "refunded"
    assert cancel.json()["refund_id"].startswith("rfnd_mock_")

    fests_after = client.get("/api/v1/fests", headers=s1_h).json()
    assert fests_after[0]["passes"][0]["sold_count"] == 0

    # Webhook confirms second student's paid fest pass idempotently
    buy2 = client.post(f"/api/v1/fests/passes/{pass_id}/purchase", headers=s2_h, json={"selected_event_ids": []}).json()
    oid2 = buy2["payment_order"]["provider_order_id"]
    payload = json.dumps(
        {"event": "payment.captured", "payload": {"payment": {"entity": {"order_id": oid2, "id": "pay_wh_2", "amount": buy2["amount_paise"], "currency": "INR"}}}}
    ).encode()
    wh_sig = _sign_webhook(payload, "test-rzp-wh-secret-32-bytes-min!!")
    r1 = client.post(
        "/api/v1/payments/webhook",
        content=payload,
        headers={"Content-Type": "application/json", "X-Razorpay-Signature": wh_sig, "X-Razorpay-Event-Id": "evt_fest_1"},
    )
    assert r1.status_code == 200 and r1.json()["status"] == "processed"
    r2 = client.post(
        "/api/v1/payments/webhook",
        content=payload,
        headers={"Content-Type": "application/json", "X-Razorpay-Signature": wh_sig, "X-Razorpay-Event-Id": "evt_fest_1"},
    )
    assert r2.status_code == 200 and r2.json()["status"] == "duplicate_ignored"
    s2_passes = client.get("/api/v1/fests/my-passes", headers=s2_h).json()
    assert s2_passes[0]["status"] == "confirmed"


def test_event_windows_required_form_and_attendance_rejections(s5_env):
    client, Local, login, ids = s5_env
    fac_h = login("fac@s5c.edu.in")
    s1_h = login("s1@s5c.edu.in")
    now = datetime.now(UTC)

    # Event not open yet -> 409
    future_ev = client.post(
        "/api/v1/events",
        headers=fac_h,
        json={
            "club_id": ids["club_id"],
            "title": "Future Reg",
            "venue": "Hall",
            "start_at": (now + timedelta(days=5)).isoformat(),
            "end_at": (now + timedelta(days=5, hours=2)).isoformat(),
            "reg_open_at": (now + timedelta(days=1)).isoformat(),
            "capacity": 20,
            "is_published": True,
        },
    ).json()
    assert client.post(f"/api/v1/events/{future_ev['id']}/register", headers=s1_h, json={"answers_json": {}}).status_code == 409

    # Event with required field -> missing rejected, valid accepted
    form_ev = client.post(
        "/api/v1/events",
        headers=fac_h,
        json={
            "club_id": ids["club_id"],
            "title": "Form Event",
            "venue": "Lab",
            "start_at": (now + timedelta(days=3)).isoformat(),
            "end_at": (now + timedelta(days=3, hours=2)).isoformat(),
            "capacity": 20,
            "is_published": True,
            "tags": ["ai", "workshop"],
            "external_reg_url": "https://example.edu/extra",
            "form_schema_json": [{"id": "tshirt", "label": "T-Shirt Size", "required": True}],
        },
    )
    assert form_ev.status_code == 201, form_ev.text
    fe = form_ev.json()
    assert fe["tags"] == ["ai", "workshop"]
    assert client.post(f"/api/v1/events/{fe['id']}/register", headers=s1_h, json={"answers_json": {}}).status_code == 422
    ok_reg = client.post(f"/api/v1/events/{fe['id']}/register", headers=s1_h, json={"answers_json": {"tshirt": "M"}})
    assert ok_reg.status_code == 201, ok_reg.text

    # Attendance session + invalid QR logs AttendanceRejection (college_admin & unassigned coordinator blocked; explicit scanner allowed)
    coord_h = login("coord@s5c.edu.in")
    assert client.post(f"/api/v1/events/{fe['id']}/attendance/sessions", headers=fac_h, json={"name": "Blocked"}).status_code == 403
    assert client.post(f"/api/v1/events/{fe['id']}/attendance/sessions", headers=coord_h, json={"name": "Default Blocked"}).status_code == 403
    coord_uid = client.get("/api/v1/auth/me", headers=coord_h).json()["id"]
    assert client.post(f"/api/v1/events/{fe['id']}/scanners", headers=coord_h, json={"user_id": coord_uid}).status_code == 201
    sess_resp = client.post(f"/api/v1/events/{fe['id']}/attendance/sessions", headers=coord_h, json={"name": "Door 1"})
    assert sess_resp.status_code == 201, sess_resp.text
    sess = sess_resp.json()
    bad_scan = client.post(
        f"/api/v1/events/{fe['id']}/attendance/scan",
        headers=coord_h,
        json={"session_id": sess["id"], "qr_payload": "bogus.invalid.payload"},
    )
    assert bad_scan.status_code in (400, 404, 422)
    with Local() as db:
        rejs = db.query(AttendanceRejection).all()
        assert len(rejs) >= 1


def test_media_upload_sanitization_and_college_isolation(s5_env):
    client, _Local, login, ids = s5_env
    fac_h = login("fac@s5c.edu.in")
    s1_h = login("s1@s5c.edu.in")
    other_h = login("o@otherc.edu.in")

    png = _make_png_bytes((20, 80, 160), (2000, 1000))
    clean, ct = sanitize_and_reencode_image(png, "image/png")
    assert ct == "image/png"
    with Image.open(io.BytesIO(clean)) as im:
        assert max(im.size) <= 1600

    # Student uploads avatar, same college can view, other college cannot
    up = client.post("/api/v1/profile/avatar", headers=s1_h, files={"file": ("a.png", png, "image/png")})
    assert up.status_code == 201, up.text
    assert client.get(f"/api/v1/profile/avatar/{ids['s1_id']}", headers=fac_h).status_code == 200
    assert client.get(f"/api/v1/profile/avatar/{ids['s1_id']}", headers=other_h).status_code == 404

    # Club logo & event poster
    assert client.post(f"/api/v1/clubs/{ids['club_id']}/logo", headers=fac_h, files={"file": ("c.png", png, "image/png")}).status_code == 201
    assert client.get(f"/api/v1/clubs/{ids['club_id']}/logo", headers=s1_h).status_code == 200
    assert client.post(f"/api/v1/clubs/{ids['club_id']}/logo", headers=s1_h, files={"file": ("c.png", png, "image/png")}).status_code == 403

    now = datetime.now(UTC)
    ev = client.post(
        "/api/v1/events",
        headers=fac_h,
        json={
            "club_id": ids["club_id"],
            "title": "Poster Event",
            "venue": "Main",
            "start_at": (now + timedelta(days=2)).isoformat(),
            "end_at": (now + timedelta(days=2, hours=2)).isoformat(),
            "capacity": 20,
            "is_published": True,
        },
    ).json()
    assert client.post(f"/api/v1/events/{ev['id']}/poster", headers=fac_h, files={"file": ("p.png", png, "image/png")}).status_code == 201
    assert client.get(f"/api/v1/events/{ev['id']}/poster", headers=s1_h).status_code == 200
    assert client.get(f"/api/v1/events/{ev['id']}", headers=s1_h).json()["has_poster"] is True


def test_unread_counts_read_cursors_push_tokens_and_profile_fields(s5_env):
    client, _Local, login, ids = s5_env
    fac_h = login("fac@s5c.edu.in")
    s1_h = login("s1@s5c.edu.in")
    s2_h = login("s2@s5c.edu.in")

    # Forum unread count & mark read
    forum = client.post(
        "/api/v1/forums",
        headers=fac_h,
        json={"club_id": ids["club_id"], "name": "General", "visibility": "public"},
    )
    assert forum.status_code == 201, forum.text
    fid = forum.json()["id"]
    client.post(f"/api/v1/forums/{fid}/join", headers=s1_h)
    client.post(f"/api/v1/forums/{fid}/join", headers=s2_h)
    client.post(f"/api/v1/forums/{fid}/messages", headers=s2_h, json={"body": "Welcome everyone!"})
    forums_s1 = client.get(f"/api/v1/forums?club_id={ids['club_id']}", headers=s1_h).json()
    assert forums_s1[0]["unread_count"] >= 1
    assert client.post(f"/api/v1/forums/{fid}/read", headers=s1_h).status_code == 200
    forums_s1_after = client.get(f"/api/v1/forums?club_id={ids['club_id']}", headers=s1_h).json()
    assert forums_s1_after[0]["unread_count"] == 0

    # Direct Messaging reintroduced via email-style discovery + request/accept workflow
    assert client.post("/api/v1/social/dm", headers=s1_h, json={"target_user_id": ids["s2_id"]}).status_code == 404
    assert client.get("/api/v1/dm/search?q=", headers=s1_h).status_code == 200
    assert client.get("/api/v1/dm/threads", headers=s2_h).status_code == 200
    msg = client.post(f"/api/v1/forums/{fid}/messages", headers=s1_h, json={"body": "Check this out"}).json()
    rep = client.post("/api/v1/reports/message", headers=s2_h, json={"message_id": msg["id"], "reason": "Inappropriate content test"})
    assert rep.status_code == 201, rep.text

    # Push token register & deactivate
    pt = client.post("/api/v1/notifications/push-token", headers=s1_h, json={"token": "ExponentPushToken[test123456]", "platform": "android"})
    assert pt.status_code == 201, pt.text
    dt = client.delete("/api/v1/notifications/push-token?token=ExponentPushToken[test123456]", headers=s1_h)
    assert dt.status_code == 200 and dt.json()["registered"] is False

    # Profile internships & teammate max_team_size
    assert client.put("/api/v1/profile/me", headers=s1_h, json={"headline": "Dev", "internships": ["Acme Intern 2026"]}).status_code == 200
    assert client.get("/api/v1/profile/me", headers=s1_h).json()["internships"] == ["Acme Intern 2026"]

    tm = client.post("/api/v1/teammates", headers=s1_h, json={"title": "Need ML dev", "looking_for": "Python", "max_team_size": 4})
    assert tm.status_code == 201
    assert client.get("/api/v1/teammates", headers=s2_h).json()[0]["max_team_size"] == 4


def test_rate_limiter_blocks_excess_requests(monkeypatch):
    from fastapi import HTTPException

    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("AUTH_RATE_LIMIT_PER_MIN", "2")
    monkeypatch.setenv("JWT_SECRET_KEY", "prod-test-jwt-secret-32-bytes-minimum!!")
    monkeypatch.setenv("QR_SIGNING_SECRET", "prod-test-qr-secret-32-bytes-minimum!!")
    monkeypatch.setenv("FILE_ENCRYPTION_KEY", "A" * 43 + "=")
    monkeypatch.setenv("EMAIL_PAYLOAD_ENCRYPTION_KEY", "B" * 43 + "=")
    monkeypatch.setenv("RAZORPAY_KEY_SECRET", "prod-test-rzp-key-secret-32-bytes!!")
    monkeypatch.setenv("RAZORPAY_WEBHOOK_SECRET", "prod-test-rzp-wh-secret-32-bytes!!")
    from app.core.config import get_settings

    get_settings.cache_clear()
    clear_rate_limits()

    class _Client:
        host = "10.0.0.9"

    class _Req:
        client = _Client()
        def __init__(self) -> None:
            self.headers: dict[str, str] = {}

    try:
        enforce_rate_limit(_Req(), "unit_test")  # type: ignore[arg-type]
        enforce_rate_limit(_Req(), "unit_test")  # type: ignore[arg-type]
        with pytest.raises(HTTPException) as exc:
            enforce_rate_limit(_Req(), "unit_test")  # type: ignore[arg-type]
        assert exc.value.status_code == 429
    finally:
        clear_rate_limits()
        get_settings.cache_clear()


def test_razorpay_empty_payment_id_guard(s5_env):
    client, Local, login, ids = s5_env
    fac_h = login("fac@s5c.edu.in")
    s1_h = login("s1@s5c.edu.in")
    now = datetime.now(UTC)

    # Unit guard: empty or whitespace payment_id MUST raise ValueError (never call URL or mock refund)
    with pytest.raises(ValueError, match="missing provider payment reference"):
        create_razorpay_refund(payment_id="", amount_paise=1000)
    with pytest.raises(ValueError, match="missing provider payment reference"):
        create_razorpay_refund(payment_id="   ", amount_paise=1000)

    # Paid event order marked paid without provider_payment_id -> cancel returns 409 safely
    from uuid import UUID

    from app.models.stage3 import PaymentOrder

    ev = client.post(
        "/api/v1/events",
        headers=fac_h,
        json={
            "club_id": ids["club_id"],
            "title": "Paid Refund Guard",
            "venue": "Hall",
            "start_at": (now + timedelta(days=6)).isoformat(),
            "end_at": (now + timedelta(days=6, hours=2)).isoformat(),
            "capacity": 20,
            "price_paise": 20000,
            "refund_allowed": True,
            "refund_cutoff_hours": 1,
            "is_published": True,
        },
    ).json()
    reg = client.post(f"/api/v1/events/{ev['id']}/register", headers=s1_h, json={"answers_json": {}}).json()
    with Local() as db:
        po = db.query(PaymentOrder).filter(PaymentOrder.registration_id == UUID(reg["id"])).one()
        po.status = "paid"
        po.provider_payment_id = None
        db.commit()
    cancel_ev = client.post(f"/api/v1/events/{ev['id']}/registrations/{reg['id']}/cancel", headers=s1_h)
    assert cancel_ev.status_code == 409, cancel_ev.text
    assert "missing payment reference" in cancel_ev.json()["detail"].lower()

    # Confirmed paid fest pass without provider_payment_id -> cancel returns 409 safely
    from app.models.stage4 import FestPassPurchase

    fest = client.post(
        "/api/v1/fests",
        headers=fac_h,
        json={
            "name": "Refund Guard Fest",
            "start_at": (now + timedelta(days=10)).isoformat(),
            "end_at": (now + timedelta(days=11)).isoformat(),
            "is_paid": True,
            "pass_price_paise": 30000,
            "pass_capacity": 10,
        },
    ).json()
    purch = client.post(
        f"/api/v1/fests/passes/{fest['pass_id']}/purchase",
        headers=s1_h,
        json={"selected_event_ids": []},
    ).json()
    with Local() as db:
        row = db.query(FestPassPurchase).filter(FestPassPurchase.id == UUID(purch["id"])).one()
        row.status = "confirmed"
        row.provider_payment_id = ""
        db.commit()
    cancel_fp = client.post(f"/api/v1/fests/passes/purchases/{purch['id']}/cancel", headers=s1_h)
    assert cancel_fp.status_code == 409, cancel_fp.text
    assert "missing payment reference" in cancel_fp.json()["detail"].lower()


def test_razorpay_httpx_errors_mapped_safely_without_leaks(s5_env, monkeypatch):
    from unittest.mock import patch

    import httpx

    from app.services import razorpay_service as rzp

    client, _Local, login, ids = s5_env
    fac_h = login("fac@s5c.edu.in")
    s1_h = login("s1@s5c.edu.in")
    now = datetime.now(UTC)

    monkeypatch.setenv("RAZORPAY_KEY_ID", "rzp_test_secret_key_id")
    monkeypatch.setenv("RAZORPAY_KEY_SECRET", "super_secret_should_never_leak")
    from app.core.config import get_settings

    get_settings.cache_clear()

    def _timeout_transport(_req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("raw_internal_timeout_secret_should_never_leak")

    def _bad_req_transport(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": {"description": "provider_internal_secret_xyz"}})

    def _server_err_transport(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(500, text="stacktrace_internal_secret_abc")

    real_client = httpx.Client

    # Direct helper checks: timeout -> 503, 400 -> 502, 500 -> 503 (zero leaks!)
    for transport, expected_status, forbidden in [
        (_timeout_transport, 503, "raw_internal_timeout_secret"),
        (_bad_req_transport, 502, "provider_internal_secret_xyz"),
        (_server_err_transport, 503, "stacktrace_internal_secret_abc"),
    ]:
        with patch.object(rzp.httpx, "Client", side_effect=lambda *a, _t=transport, **kw: real_client(*a, transport=httpx.MockTransport(_t), **kw)):
            with pytest.raises(rzp.RazorpayProviderError) as exc:
                rzp.create_razorpay_order(amount_paise=1000, receipt="r1")
            assert exc.value.status_code == expected_status
            assert forbidden not in str(exc.value)
            assert "super_secret_should_never_leak" not in str(exc.value)

    # End-to-end event register API returns 502 without leaking provider payload
    ev = client.post(
        "/api/v1/events",
        headers=fac_h,
        json={
            "club_id": ids["club_id"],
            "title": "Upstream 502 Test",
            "venue": "Hall",
            "start_at": (now + timedelta(days=3)).isoformat(),
            "end_at": (now + timedelta(days=3, hours=2)).isoformat(),
            "capacity": 20,
            "price_paise": 15000,
            "is_published": True,
        },
    ).json()
    with patch.object(rzp.httpx, "Client", side_effect=lambda *a, **kw: real_client(*a, transport=httpx.MockTransport(_bad_req_transport), **kw)):
        r = client.post(f"/api/v1/events/{ev['id']}/register", headers=s1_h, json={"answers_json": {}})
        assert r.status_code == 502, r.text
        assert "provider_internal_secret_xyz" not in r.text
        assert "super_secret_should_never_leak" not in r.text

    # Payment link timeout -> 503 without leaking internal exception
    with patch.object(rzp.httpx, "Client", side_effect=lambda *a, **kw: real_client(*a, transport=httpx.MockTransport(_bad_req_transport), **kw)):
        monkeypatch.setenv("RAZORPAY_KEY_ID", "")
        monkeypatch.setenv("RAZORPAY_KEY_SECRET", "")
        get_settings.cache_clear()
    reg = client.post(f"/api/v1/events/{ev['id']}/register", headers=s1_h, json={"answers_json": {}}).json()
    oid = reg["payment_order"]["provider_order_id"]
    monkeypatch.setenv("RAZORPAY_KEY_ID", "rzp_test_secret_key_id")
    monkeypatch.setenv("RAZORPAY_KEY_SECRET", "super_secret_should_never_leak")
    get_settings.cache_clear()
    with patch.object(rzp.httpx, "Client", side_effect=lambda *a, **kw: real_client(*a, transport=httpx.MockTransport(_timeout_transport), **kw)):
        lr = client.post("/api/v1/payments/link", headers=s1_h, json={"provider_order_id": oid, "reason": "test"})
        assert lr.status_code == 503, lr.text
        assert "raw_internal_timeout_secret" not in lr.text
        assert "super_secret_should_never_leak" not in lr.text


def test_payment_status_endpoint_is_server_authoritative_and_isolated(s5_env):
    client, _Local, login, ids = s5_env
    fac_h = login("fac@s5c.edu.in")
    s1_h = login("s1@s5c.edu.in")
    s2_h = login("s2@s5c.edu.in")
    now = datetime.now(UTC)

    # Event order starts unconfirmed even if client passes fake query param claiming paid
    ev = client.post(
        "/api/v1/events",
        headers=fac_h,
        json={
            "club_id": ids["club_id"],
            "title": "Status Truth Event",
            "venue": "Auditorium",
            "start_at": (now + timedelta(days=4)).isoformat(),
            "end_at": (now + timedelta(days=4, hours=2)).isoformat(),
            "capacity": 20,
            "price_paise": 25000,
            "is_published": True,
        },
    ).json()
    reg = client.post(f"/api/v1/events/{ev['id']}/register", headers=s1_h, json={"answers_json": {}}).json()
    oid = reg["payment_order"]["provider_order_id"]

    st_before = client.get(
        f"/api/v1/payments/status?provider_order_id={oid}&razorpay_payment_link_status=paid",
        headers=s1_h,
    )
    assert st_before.status_code == 200, st_before.text
    assert st_before.json()["confirmed"] is False
    assert st_before.json()["status"] == "created"
    assert st_before.json()["kind"] == "event"

    # Other student cannot inspect someone else's order
    assert client.get(f"/api/v1/payments/status?provider_order_id={oid}", headers=s2_h).status_code == 404

    # Only after verified HMAC signature confirmation does server return confirmed=True
    sig = _sign_payment(oid, "pay_verified_status_1", "test-rzp-key-secret-32-bytes-min!!")
    assert client.post(
        "/api/v1/payments/confirm",
        headers=s1_h,
        json={"provider_order_id": oid, "provider_payment_id": "pay_verified_status_1", "razorpay_signature": sig},
    ).status_code == 200

    st_after = client.get(f"/api/v1/payments/status?provider_order_id={oid}", headers=s1_h).json()
    assert st_after["confirmed"] is True
    assert st_after["status"] == "paid"
    assert st_after["registration_status"] == "confirmed"

    # Fest pass status also tracked server-side
    fest = client.post(
        "/api/v1/fests",
        headers=fac_h,
        json={
            "name": "Status Fest",
            "start_at": (now + timedelta(days=8)).isoformat(),
            "end_at": (now + timedelta(days=9)).isoformat(),
            "is_paid": True,
            "pass_price_paise": 10000,
            "pass_capacity": 10,
        },
    ).json()
    purch = client.post(
        f"/api/v1/fests/passes/{fest['pass_id']}/purchase",
        headers=s1_h,
        json={"selected_event_ids": []},
    ).json()
    foid = purch["payment_order"]["provider_order_id"]

    fst = client.get(f"/api/v1/payments/status?provider_order_id={foid}", headers=s1_h).json()
    assert fst["kind"] == "fest" and fst["confirmed"] is False and fst["status"] == "pending_payment"
