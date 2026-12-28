"""Tests for student ID-only verification, strict college-level verification gate,
domain deactivation gating, email resend/expiry handling, ID photo immutability,
private avatar protection, and authorized QR scanner retrieval of student ID images.
"""

from __future__ import annotations

import io
import json
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.config import get_settings
from app.core.database import Base, get_db
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import (
    College,
    CollegeDomain,
    EmailVerification,
    IDFileAccessLog,
    IDVerification,
    User,
)
from app.models.stage2 import Club, ClubRole


def _jpeg(w: int = 800, h: int = 500, seed: int = 7) -> bytes:
    rng = np.random.default_rng(seed)
    arr = rng.integers(30, 220, size=(h, w, 3), dtype=np.uint8)
    buf = io.BytesIO()
    Image.fromarray(arr, mode="RGB").save(buf, format="JPEG", quality=92)
    return buf.getvalue()


def _latest_token(outbox_dir: Path, to_email: str) -> str:
    files = sorted(outbox_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    for f in files:
        rec = json.loads(f.read_text(encoding="utf-8"))
        if rec["to"] == to_email:
            m = re.search(r"token=([A-Za-z0-9\-_]+)", rec["body_text"])
            assert m is not None, rec["body_text"]
            return m.group(1)
    raise AssertionError(f"No outbox email for {to_email}")


@pytest.fixture
def ctx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = tmp_path / "test_id_qr.db"
    storage_dir = tmp_path / "storage"
    outbox_dir = tmp_path / "outbox"
    storage_dir.mkdir()
    outbox_dir.mkdir()

    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{db_path}")
    monkeypatch.setenv("JWT_SECRET", "unit-test-jwt-secret-key-at-least-32-bytes!!")
    monkeypatch.setenv("FILE_ENCRYPTION_KEY", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
    monkeypatch.setenv("EMAIL_PAYLOAD_ENCRYPTION_KEY", "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=")
    monkeypatch.setenv("LOCAL_STORAGE_DIR", str(storage_dir))
    monkeypatch.setenv("MAIL_OUTBOX_DIR", str(outbox_dir))
    monkeypatch.setenv("EMAIL_BACKEND", "local_file")
    monkeypatch.setenv("QR_SIGNING_SECRET", "test-qr-signing-secret-32-bytes-minimum!")
    get_settings.cache_clear()

    engine = create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)

    with SessionLocal() as db:
        c1 = College(name="Alpha College", slug="alpha", is_active=True, verification_suspended=False)
        c2 = College(name="Beta College", slug="beta", is_active=True, verification_suspended=False)
        c_paused = College(name="Paused College", slug="paused", is_active=True, verification_suspended=True)
        db.add_all([c1, c2, c_paused])
        db.flush()
        db.add_all([
            CollegeDomain(college_id=c1.id, domain="alpha.edu", allowed_role="both", is_active=True),
            CollegeDomain(college_id=c2.id, domain="beta.edu", allowed_role="both", is_active=True),
            CollegeDomain(college_id=c_paused.id, domain="paused.edu", allowed_role="both", is_active=True),
        ])
        fac = User(
            college_id=c1.id,
            email="coord@alpha.edu",
            password_hash=hash_password("Pass12345!"),
            role="faculty",
            status="active",
            name="Faculty Coord",
            email_verified_at=datetime.now(UTC),
        )
        peer = User(
            college_id=c1.id,
            email="peer@alpha.edu",
            password_hash=hash_password("Pass12345!"),
            role="student",
            status="active",
            name="Peer Student",
            email_verified_at=datetime.now(UTC),
        )
        other_fac = User(
            college_id=c2.id,
            email="other@beta.edu",
            password_hash=hash_password("Pass12345!"),
            role="faculty",
            status="active",
            name="Other College Fac",
            email_verified_at=datetime.now(UTC),
        )
        db.add_all([fac, peer, other_fac])
        db.flush()
        club = Club(
            college_id=c1.id,
            name="Robotics Club",
            slug="robotics-club",
            category="tech",
            description="Bots",
            created_by_user_id=fac.id,
        )
        db.add(club)
        db.flush()
        db.add(
            ClubRole(
                college_id=c1.id,
                club_id=club.id,
                user_id=fac.id,
                role="faculty_coordinator",
                appointed_by_user_id=fac.id,
            )
        )
        db.commit()
        ids = {
            "c1_id": c1.id,
            "c2_id": c2.id,
            "c_paused_id": c_paused.id,
            "club_id": str(club.id),
            "fac_email": fac.email,
            "peer_email": peer.email,
            "other_fac_email": other_fac.email,
        }

    def _override_db():
        db = SessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override_db
    with TestClient(app) as client:
        yield client, SessionLocal, outbox_dir, ids
    app.dependency_overrides.clear()
    engine.dispose()
    get_settings.cache_clear()


def _login(client: TestClient, email: str, password: str = "Pass12345!") -> dict:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return r.json()


def test_email_resend_expiry_and_inactive_domain_rejection(ctx):
    client, SessionLocal, outbox_dir, _ids = ctx

    # Invalid token -> 400
    assert client.post("/api/v1/auth/verify-email", json={"token": "x" * 32}).status_code == 400

    # Register student at Alpha
    r = client.post(
        "/api/v1/auth/register/student",
        json={
            "name": "Maya Student",
            "email": "maya@alpha.edu",
            "password": "StrongPassword1!",
            "reg_number": "A24CSE001",
            "batch": "2024-2028",
            "grad_year": 2028,
            "stream": "CSE",
        },
    )
    assert r.status_code == 202, r.text
    first_tok = _latest_token(outbox_dir, "maya@alpha.edu")

    # Resend generates a fresh token and invalidates the previous one
    resend = client.post("/api/v1/auth/resend-verification", json={"email": "maya@alpha.edu"})
    assert resend.status_code == 200, resend.text
    second_tok = _latest_token(outbox_dir, "maya@alpha.edu")
    assert second_tok != first_tok
    assert client.post("/api/v1/auth/verify-email", json={"token": first_tok}).status_code == 400

    # Expired token -> 400
    with SessionLocal() as db:
        ev = (
            db.query(EmailVerification)
            .filter(EmailVerification.email == "maya@alpha.edu", EmailVerification.consumed_at.is_(None))
            .first()
        )
        ev.expires_at = datetime.now(UTC) - timedelta(minutes=5)
        db.commit()
    assert client.post("/api/v1/auth/verify-email", json={"token": second_tok}).status_code == 400

    # Resend fresh link, then deactivate email domain -> BOTH registration & verification rejected (403)
    assert client.post("/api/v1/auth/resend-verification", json={"email": "maya@alpha.edu"}).status_code == 200
    third_tok = _latest_token(outbox_dir, "maya@alpha.edu")
    with SessionLocal() as db:
        dom = db.query(CollegeDomain).filter(CollegeDomain.domain == "alpha.edu").first()
        dom.is_active = False
        db.commit()
    assert (
        client.post(
            "/api/v1/auth/register/student",
            json={
                "name": "Blocked Reg",
                "email": "blocked@alpha.edu",
                "password": "StrongPassword1!",
                "reg_number": "A24CSE999",
                "batch": "2024-2028",
                "grad_year": 2028,
                "stream": "CSE",
            },
        ).status_code
        == 403
    )
    assert client.post("/api/v1/auth/verify-email", json={"token": third_tok}).status_code == 403

    # Re-enable domain -> verification succeeds; replay returns 409 already verified
    with SessionLocal() as db:
        dom = db.query(CollegeDomain).filter(CollegeDomain.domain == "alpha.edu").first()
        dom.is_active = True
        db.commit()
    ok = client.post("/api/v1/auth/verify-email", json={"token": third_tok})
    assert ok.status_code == 201, ok.text
    assert ok.json()["user"]["college"]["is_verified"] is True
    assert client.post("/api/v1/auth/verify-email", json={"token": third_tok}).status_code == 409


def test_college_verification_gate_unverified_suspended_and_later_approval(ctx):
    client, SessionLocal, outbox_dir, ids = ctx

    # 1. Register while Alpha is active, then mark Alpha UNVERIFIED (is_active=False) before email verification
    assert (
        client.post(
            "/api/v1/auth/register/student",
            json={
                "name": "Pending College Student",
                "email": "wait@alpha.edu",
                "password": "StrongPassword1!",
                "reg_number": "A24WAIT01",
                "batch": "2024-2028",
                "grad_year": 2028,
                "stream": "CSE",
            },
        ).status_code
        == 202
    )
    tok = _latest_token(outbox_dir, "wait@alpha.edu")
    with SessionLocal() as db:
        c1 = db.query(College).filter(College.id == ids["c1_id"]).first()
        c1.is_active = False
        db.commit()

    # Email verification preserves email_verified_at & profile WITHOUT activating or sending to founder queue
    ver = client.post("/api/v1/auth/verify-email", json={"token": tok})
    assert ver.status_code == 201, ver.text
    vdata = ver.json()
    assert vdata["user"]["email_verified_at"] is not None
    assert vdata["user"]["status"] == "pending_id"
    assert vdata["user"]["college"]["is_verified"] is False
    assert vdata["user"]["college"]["verification_state"] == "unverified"
    wait_hdr = {"Authorization": f"Bearer {vdata['access_token']}"}
    wait_refresh = vdata["refresh_token"]

    # No founder queue entry created
    with SessionLocal() as db:
        assert db.query(IDVerification).count() == 0

    # /auth/me works so Check Again can poll live status
    me = client.get("/api/v1/auth/me", headers=wait_hdr)
    assert me.status_code == 200
    assert me.json()["college"]["is_verified"] is False

    # Protected APIs, ID submission, login, and token refresh are ALL blocked with 403
    assert client.get("/api/v1/clubs", headers=wait_hdr).status_code == 403
    assert client.get("/api/v1/events", headers=wait_hdr).status_code == 403
    assert (
        client.post(
            "/api/v1/verification/id-check",
            headers=wait_hdr,
            files={"id_card": ("id.jpg", _jpeg(), "image/jpeg")},
            data={"capture_source": "camera"},
        ).status_code
        == 403
    )
    login_blocked = client.post(
        "/api/v1/auth/login",
        json={"email": "wait@alpha.edu", "password": "StrongPassword1!"},
    )
    assert login_blocked.status_code == 403
    assert "isn't verified yet" in login_blocked.json()["detail"].lower()
    assert (
        client.post("/api/v1/auth/refresh", json={"refresh_token": wait_refresh}).status_code == 403
    )

    # 2. College approved later -> pending user proceeds WITHOUT registering again
    with SessionLocal() as db:
        c1 = db.query(College).filter(College.id == ids["c1_id"]).first()
        c1.is_active = True
        db.commit()

    me_after = client.get("/api/v1/auth/me", headers=wait_hdr)
    assert me_after.status_code == 200
    assert me_after.json()["college"]["is_verified"] is True
    assert me_after.json()["college"]["verification_state"] == "verified"

    login_ok = client.post(
        "/api/v1/auth/login",
        json={"email": "wait@alpha.edu", "password": "StrongPassword1!"},
    )
    assert login_ok.status_code == 200, login_ok.text
    ok_hdr = {"Authorization": f"Bearer {login_ok.json()['access_token']}"}
    ok_refresh = login_ok.json()["refresh_token"]

    # Complete student ID-card-only check -> active & dashboard accessible
    id_ok = client.post(
        "/api/v1/verification/id-check",
        headers=ok_hdr,
        files={"id_card": ("id.jpg", _jpeg(), "image/jpeg")},
        data={"capture_source": "camera"},
    )
    assert id_ok.status_code == 201, id_ok.text
    assert id_ok.json()["user_status"] == "active"
    assert client.get("/api/v1/events", headers=ok_hdr).status_code == 200

    # 3. College becomes SUSPENDED after approval -> login, refresh & protected APIs immediately blocked (403)
    with SessionLocal() as db:
        c1 = db.query(College).filter(College.id == ids["c1_id"]).first()
        c1.verification_suspended = True
        db.commit()

    assert client.get("/api/v1/events", headers=ok_hdr).status_code == 403
    assert client.post("/api/v1/auth/login", json={"email": "wait@alpha.edu", "password": "StrongPassword1!"}).status_code == 403
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": ok_refresh}).status_code == 403


def test_student_id_only_and_qr_scanner_id_image(ctx):
    client, SessionLocal, outbox_dir, ids = ctx

    # Verified college student submits ID card -> immediately active & locked
    raw_id = _jpeg(800, 500, seed=11)
    assert (
        client.post(
            "/api/v1/auth/register/student",
            json={
                "name": "Zoe Student",
                "email": "zoe@alpha.edu",
                "password": "StrongPassword1!",
                "reg_number": "A24IOT042",
                "batch": "2024-2028",
                "grad_year": 2028,
                "stream": "IoT",
            },
        ).status_code
        == 202
    )
    z_tok = _latest_token(outbox_dir, "zoe@alpha.edu")
    z_auth = client.post("/api/v1/auth/verify-email", json={"token": z_tok}).json()
    z_id = z_auth["user"]["id"]
    z_hdr = {"Authorization": f"Bearer {z_auth['access_token']}"}
    z_sub = client.post(
        "/api/v1/verification/id-check",
        headers=z_hdr,
        files={"id_card": ("zoe_id.jpg", raw_id, "image/jpeg")},
        data={"capture_source": "camera"},
    )
    assert z_sub.status_code == 201, z_sub.text
    assert z_sub.json()["user_status"] == "active"

    # Status reflects locked ID submission
    st = client.get("/api/v1/verification/status", headers=z_hdr).json()
    assert st["id_submitted"] is True
    assert st["id_photo_locked"] is True
    assert st["college_verified"] is True

    # Profile reports id_photo_locked & owner can view own ID photo
    prof = client.get("/api/v1/profile/me", headers=z_hdr).json()
    assert prof["has_avatar"] is True
    assert prof["id_photo_locked"] is True
    own_img = client.get(f"/api/v1/profile/avatar/{z_id}", headers=z_hdr)
    assert own_img.status_code == 200
    assert own_img.content == raw_id
    assert "no-store" in own_img.headers.get("cache-control", "")

    # Another student in the SAME college MUST NOT view Zoe's private ID card via avatar endpoint
    peer_hdr = {"Authorization": f"Bearer {_login(client, ids['peer_email'])['access_token']}"}
    assert client.get(f"/api/v1/profile/avatar/{z_id}", headers=peer_hdr).status_code == 403

    # Zoe replaces her profile picture with a SEPARATE non-ID avatar; peers can now view the avatar,
    # while the original private encrypted ID document remains unchanged for QR scanner verification!
    custom_avatar = _jpeg(400, 400, seed=99)
    av_resp = client.post(
        "/api/v1/profile/avatar",
        headers=z_hdr,
        files={"file": ("avatar.jpg", custom_avatar, "image/jpeg")},
    )
    assert av_resp.status_code == 201, av_resp.text
    peer_av = client.get(f"/api/v1/profile/avatar/{z_id}", headers=peer_hdr)
    assert peer_av.status_code == 200
    assert peer_av.content != raw_id

    # Faculty creates event & session; Zoe registers and gets QR ticket
    fac_hdr = {"Authorization": f"Bearer {_login(client, ids['fac_email'])['access_token']}"}
    start = datetime.now(UTC) + timedelta(days=1)
    ev = client.post(
        "/api/v1/events",
        headers=fac_hdr,
        json={
            "club_id": ids["club_id"],
            "title": "Demo Day",
            "description": "Robotics showcase",
            "category": "tech",
            "venue": "Main Hall",
            "start_at": start.isoformat(),
            "end_at": (start + timedelta(hours=2)).isoformat(),
            "capacity": 50,
            "price_paise": 0,
            "is_published": True,
        },
    )
    assert ev.status_code == 201, ev.text
    ev_id = ev.json()["id"]

    reg = client.post(f"/api/v1/events/{ev_id}/register", headers=z_hdr, json={})
    assert reg.status_code == 201, reg.text
    reg_id = reg.json()["id"]
    qr_payload = reg.json()["qr_payload"]

    assert client.post(f"/api/v1/events/{ev_id}/attendance/sessions", headers=fac_hdr, json={"name": "Default Blocked"}).status_code == 403
    fac_uid = client.get("/api/v1/auth/me", headers=fac_hdr).json()["id"]
    assert client.post(f"/api/v1/events/{ev_id}/scanners", headers=fac_hdr, json={"user_id": fac_uid}).status_code == 201
    sess = client.post(f"/api/v1/events/{ev_id}/attendance/sessions", headers=fac_hdr, json={"name": "Gate 1"})
    assert sess.status_code == 201, sess.text
    sess_id = sess.json()["id"]

    # Unauthorized peer student & cross-college faculty CANNOT fetch Zoe's ID image
    assert client.get(f"/api/v1/events/{ev_id}/registrations/{reg_id}/student-id-image", headers=peer_hdr).status_code == 403
    other_hdr = {"Authorization": f"Bearer {_login(client, ids['other_fac_email'])['access_token']}"}
    assert client.get(f"/api/v1/events/{ev_id}/registrations/{reg_id}/student-id-image", headers=other_hdr).status_code == 404

    # Tampered QR rejected
    assert (
        client.post(
            f"/api/v1/events/{ev_id}/attendance/scan",
            headers=fac_hdr,
            json={"session_id": sess_id, "qr_payload": qr_payload + "tamper"},
        ).status_code
        == 400
    )

    # Valid QR scan returns student identity metadata + authenticated relative image path
    scan = client.post(
        f"/api/v1/events/{ev_id}/attendance/scan",
        headers=fac_hdr,
        json={"session_id": sess_id, "qr_payload": qr_payload},
    )
    assert scan.status_code == 201, scan.text
    sdata = scan.json()
    assert sdata["student_reg_number"] == "A24IOT042"
    assert sdata["student_stream"] == "IoT"
    assert sdata["student_batch"] == "2024-2028"
    assert sdata["has_id_image"] is True
    assert sdata["id_image_path"] == f"/events/{ev_id}/registrations/{reg_id}/student-id-image"

    # Authorized scanner retrieves student ID image with no-store header & audit log
    scanned_img = client.get(f"/api/v1{sdata['id_image_path']}", headers=fac_hdr)
    assert scanned_img.status_code == 200, scanned_img.text
    assert scanned_img.content == raw_id
    assert "no-store" in scanned_img.headers.get("cache-control", "")

    with SessionLocal() as db:
        qr_logs = (
            db.query(IDFileAccessLog)
            .filter(IDFileAccessLog.reason.like(f"qr_scan_id_view:event={ev_id}%"))
            .all()
        )
        assert len(qr_logs) == 1

    # Duplicate scan rejected
    assert (
        client.post(
            f"/api/v1/events/{ev_id}/attendance/scan",
            headers=fac_hdr,
            json={"session_id": sess_id, "qr_payload": qr_payload},
        ).status_code
        == 409
    )
