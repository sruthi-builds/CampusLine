"""Tests for student registration email verification (Resend / Gmail API / SMTP / local_file), resend rate limits, and token security."""

from __future__ import annotations

import io
import json
import logging
import urllib.error
import urllib.request
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import get_settings
from app.core.database import Base, get_db
from app.core.rate_limit import clear_rate_limits
from app.core.security import hash_password, hash_token
from app.main import app
from app.models.stage1 import College, CollegeDomain, EmailVerification, User
from app.services.email_service import EmailDeliveryError, send_email


class _FakeHttpResponse:
    def __init__(self, status: int = 200, body: dict | None = None):
        self.status = status
        self._raw = json.dumps(body or {}).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


@pytest.fixture()
def env(monkeypatch, tmp_path):
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("JWT_SECRET", "test-secret-key-at-least-32-bytes-long-ok")
    monkeypatch.setenv("QR_SIGNING_SECRET", "test-qr-signing-secret-at-least-32-bytes")
    monkeypatch.setenv("EMAIL_PAYLOAD_ENCRYPTION_KEY", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
    monkeypatch.setenv("PUBLIC_APP_URL", "https://campusline-frontend.vercel.app")
    monkeypatch.setenv("EMAIL_BACKEND", "resend")
    monkeypatch.setenv("RESEND_API_KEY", "re_test_mock_key_never_logged")
    monkeypatch.setenv("EMAIL_FROM", "CampusLine <no-reply@campusline.app>")
    monkeypatch.setenv("MAIL_OUTBOX_DIR", str(tmp_path / "outbox"))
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

    with SL() as db:
        col = College(name="SNU Chennai", slug="snuchennai", timezone="Asia/Kolkata", city="Chennai")
        db.add(col)
        db.flush()
        db.add(CollegeDomain(college_id=col.id, domain="snuchennai.edu.in", is_active=True, allowed_role="both"))
        existing = User(
            college_id=col.id,
            email="existing@snuchennai.edu.in",
            name="Existing Student",
            role="student",
            status="active",
            password_hash=hash_password("ExistingPass#123"),
            email_verified_at=now,
        )
        db.add(existing)
        db.commit()

    client = TestClient(app)
    try:
        yield client, SL
    finally:
        app.dependency_overrides.clear()


def _student_payload(email: str = "newstudent@snuchennai.edu.in") -> dict:
    return {
        "name": "New Student",
        "email": email,
        "password": "StudentPass#123",
        "reg_number": "25110999",
        "batch": "2025-2029",
        "grad_year": 2029,
        "stream": "CSE",
    }


def _extract_verify_token(body_text: str) -> str:
    line = next(
        ln.strip()
        for ln in body_text.splitlines()
        if ln.strip().startswith("https://campusline-frontend.vercel.app/verify-email?token=")
    )
    return line.split("token=", 1)[1]


def test_student_registration_resend_delivery_verify_and_protected_gate(env, monkeypatch):
    client, _SL = env
    sent: list[dict] = []

    def fake_urlopen(req, timeout=15):
        sent.append({"url": req.full_url, "payload": json.loads(req.data.decode("utf-8"))})
        return _FakeHttpResponse(200, {"id": "re_verify_001"})

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    # 1. Existing active user login continues working
    login_resp = client.post(
        "/api/v1/auth/login",
        json={"email": "existing@snuchennai.edu.in", "password": "ExistingPass#123"},
    )
    assert login_resp.status_code == 200

    # 2. Register new student in existing college -> sends HTTPS verification email
    reg_resp = client.post("/api/v1/auth/register/student", json=_student_payload())
    assert reg_resp.status_code == 202, reg_resp.text
    assert len(sent) == 1
    assert sent[0]["url"] == "https://api.resend.com/emails"
    assert sent[0]["payload"]["to"] == ["newstudent@snuchennai.edu.in"]
    raw_token = _extract_verify_token(sent[0]["payload"]["text"])
    assert len(raw_token) >= 32

    # 3. Invalid & expired tokens are rejected
    assert client.post("/api/v1/auth/verify-email", json={"token": raw_token[:-4] + "0000"}).status_code == 400

    # 4. Successful verification creates pending_id user (NOT active) and blocks protected student routes
    ver_resp = client.post("/api/v1/auth/verify-email", json={"token": raw_token})
    assert ver_resp.status_code == 201, ver_resp.text
    ver_data = ver_resp.json()
    assert ver_data["user"]["status"] == "pending_id"
    access = ver_data["access_token"]
    assert client.get("/api/v1/clubs", headers={"Authorization": f"Bearer {access}"}).status_code == 403
    assert client.get("/api/v1/identity/qr", headers={"Authorization": f"Bearer {access}"}).status_code == 403

    # 5. Repeated verification attempt with same token -> 409
    repeat_resp = client.post("/api/v1/auth/verify-email", json={"token": raw_token})
    assert repeat_resp.status_code == 409


def test_student_registration_gmail_api_and_expired_token(env, monkeypatch):
    client, SL = env
    monkeypatch.setenv("EMAIL_BACKEND", "gmail_api")
    monkeypatch.setenv("GMAIL_CLIENT_ID", "test-cid")
    monkeypatch.setenv("GMAIL_CLIENT_SECRET", "test-csec")
    monkeypatch.setenv("GMAIL_REFRESH_TOKEN", "test-rtok")
    get_settings.cache_clear()

    calls: list[str] = []

    def fake_urlopen(req, timeout=15):
        calls.append(req.full_url)
        if req.full_url == "https://oauth2.googleapis.com/token":
            return _FakeHttpResponse(200, {"access_token": "ya29.mock"})
        if req.full_url == "https://gmail.googleapis.com/gmail/v1/users/me/messages/send":
            return _FakeHttpResponse(200, {"id": "gm_001"})
        raise AssertionError(req.full_url)

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    reg_resp = client.post(
        "/api/v1/auth/register/student",
        json=_student_payload("gmailstu@snuchennai.edu.in"),
    )
    assert reg_resp.status_code == 202, reg_resp.text
    assert calls == [
        "https://oauth2.googleapis.com/token",
        "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    ]

    # Expired verification token is rejected (400)
    with SL() as db:
        row = db.query(EmailVerification).filter(EmailVerification.email == "gmailstu@snuchennai.edu.in").one()
        row.consumed_at = datetime.now(UTC)
        expired_tok = "expired_verify_token_at_least_32_chars"
        db.add(
            EmailVerification(
                college_id=row.college_id,
                email="gmailstu@snuchennai.edu.in",
                role_intent="student",
                payload_ciphertext=row.payload_ciphertext,
                payload_nonce=row.payload_nonce,
                token_hash=hash_token(expired_tok),
                expires_at=datetime.now(UTC) - timedelta(minutes=5),
            )
        )
        db.commit()
    assert client.post("/api/v1/auth/verify-email", json={"token": expired_tok}).status_code == 400


def test_registration_provider_failure_missing_config_and_resend_rate_limit(env, monkeypatch, caplog):
    client, SL = env

    # 1. Missing RESEND_API_KEY fails safely with 502 and EmailDeliveryError
    monkeypatch.setenv("RESEND_API_KEY", "")
    get_settings.cache_clear()
    with pytest.raises(EmailDeliveryError):
        send_email(to_email="a@snuchennai.edu.in", subject="Test", body_text="Body")

    with caplog.at_level(logging.WARNING):
        fail_resp = client.post("/api/v1/auth/register/student", json=_student_payload("fail@snuchennai.edu.in"))
    assert fail_resp.status_code == 502
    assert fail_resp.json()["detail"] == "Could not send verification email right now. Please try again in a moment."
    with SL() as db:
        ev = db.query(EmailVerification).filter(EmailVerification.email == "fail@snuchennai.edu.in").one()
        assert ev.consumed_at is not None

    # 2. HTTP 502 from provider never leaks API key, email, or token in logs
    monkeypatch.setenv("RESEND_API_KEY", "re_secret_must_never_leak")
    get_settings.cache_clear()

    def failing_urlopen(req, timeout=15):
        raise urllib.error.HTTPError(req.full_url, 502, "Bad Gateway", None, io.BytesIO(b"{}"))

    monkeypatch.setattr(urllib.request, "urlopen", failing_urlopen)
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        fail2 = client.post("/api/v1/auth/register/student", json=_student_payload("fail2@snuchennai.edu.in"))
    assert fail2.status_code == 502
    logs = "\n".join(r.getMessage() for r in caplog.records)
    assert "re_secret_must_never_leak" not in logs
    assert "fail2@snuchennai.edu.in" not in logs
    assert "token=" not in logs

    # 3. Resend verification works and enforces rate limit (429)
    monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout=15: _FakeHttpResponse(200, {"id": "re_ok"}))
    assert client.post("/api/v1/auth/register/student", json=_student_payload("rate@snuchennai.edu.in")).status_code == 202
    clear_rate_limits()
    for _ in range(10):
        r = client.post("/api/v1/auth/resend-verification", json={"email": "rate@snuchennai.edu.in"})
        assert r.status_code == 200
    assert client.post("/api/v1/auth/resend-verification", json={"email": "rate@snuchennai.edu.in"}).status_code == 429
