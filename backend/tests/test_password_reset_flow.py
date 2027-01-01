"""Tests for forgot-password email delivery (Gmail API OAuth / SMTP / local_file), reset link URL, and token security."""

from __future__ import annotations

import base64
import email
import io
import json
import logging
import smtplib
import urllib.error
import urllib.parse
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
from app.models.stage1 import College, CollegeDomain, PasswordReset, User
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
    monkeypatch.setenv("PUBLIC_APP_URL", "https://campusline-frontend.vercel.app")
    monkeypatch.setenv("EMAIL_BACKEND", "gmail_api")
    monkeypatch.setenv("EMAIL_FROM", "campusline06@gmail.com")
    monkeypatch.setenv("GMAIL_CLIENT_ID", "test-client-id.apps.googleusercontent.com")
    monkeypatch.setenv("GMAIL_CLIENT_SECRET", "test-client-secret-never-logged")
    monkeypatch.setenv("GMAIL_REFRESH_TOKEN", "test-refresh-token-never-logged")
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
        col = College(name="SNU Chennai", slug="snuc", timezone="Asia/Kolkata", city="Chennai")
        db.add(col)
        db.flush()
        db.add(CollegeDomain(college_id=col.id, domain="snuc.edu.in", is_active=True))
        user = User(
            college_id=col.id,
            email="student@snuc.edu.in",
            name="Test Student",
            role="student",
            status="active",
            password_hash=hash_password("OldPass#123"),
            email_verified_at=now,
        )
        db.add(user)
        db.commit()

    client = TestClient(app)
    try:
        yield client, SL
    finally:
        app.dependency_overrides.clear()


def _extract_reset_token(reset_url: str) -> str:
    assert reset_url.startswith("https://campusline-frontend.vercel.app/reset-password?token=")
    return reset_url.split("token=", 1)[1]


def test_forgot_password_gmail_api_flow_single_use_and_login(env, monkeypatch):
    client, SL = env
    http_calls: list[dict] = []

    def fake_urlopen(req, timeout=15):
        if req.full_url == "https://oauth2.googleapis.com/token":
            form = urllib.parse.parse_qs(req.data.decode("utf-8"))
            http_calls.append({"kind": "token", "url": req.full_url, "form": form})
            return _FakeHttpResponse(200, {"access_token": "ya29.mock_access_token", "expires_in": 3599})
        if req.full_url == "https://gmail.googleapis.com/gmail/v1/users/me/messages/send":
            body = json.loads(req.data.decode("utf-8"))
            http_calls.append(
                {
                    "kind": "send",
                    "url": req.full_url,
                    "auth": req.get_header("Authorization"),
                    "raw": body["raw"],
                }
            )
            return _FakeHttpResponse(200, {"id": "gmail_msg_001"})
        raise AssertionError(f"Unexpected URL: {req.full_url}")

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    # 1. Unknown email receives exact same generic response and triggers zero HTTPS calls
    unknown_resp = client.post("/api/v1/auth/password-reset/request", json={"email": "nobody@snuc.edu.in"})
    assert unknown_resp.status_code == 200
    assert len(http_calls) == 0

    # 2. Registered email triggers OAuth token refresh + Gmail API messages.send with MIME payload
    known_resp = client.post("/api/v1/auth/password-reset/request", json={"email": "student@snuc.edu.in"})
    assert known_resp.status_code == 200
    assert known_resp.json() == unknown_resp.json()
    assert [c["kind"] for c in http_calls] == ["token", "send"]

    token_call, send_call = http_calls
    assert token_call["form"]["grant_type"] == ["refresh_token"]
    assert token_call["form"]["client_id"] == ["test-client-id.apps.googleusercontent.com"]
    assert token_call["form"]["client_secret"] == ["test-client-secret-never-logged"]
    assert token_call["form"]["refresh_token"] == ["test-refresh-token-never-logged"]
    assert send_call["auth"] == "Bearer ya29.mock_access_token"

    raw_bytes = base64.urlsafe_b64decode(send_call["raw"].encode("ascii"))
    parsed_mime = email.message_from_bytes(raw_bytes)
    assert parsed_mime["From"] == "campusline06@gmail.com"
    assert parsed_mime["To"] == "student@snuc.edu.in"
    assert parsed_mime["Subject"] == "Reset your CampusLine password"

    text_part = next(p for p in parsed_mime.walk() if p.get_content_type() == "text/plain")
    text_body = text_part.get_payload(decode=True).decode("utf-8")
    link_line = next(
        ln.strip()
        for ln in text_body.splitlines()
        if ln.strip().startswith("https://campusline-frontend.vercel.app/reset-password?token=")
    )
    raw_token = _extract_reset_token(link_line)
    assert len(raw_token) >= 32

    # 3. Log in with old password first to create an active session that must be revoked on reset
    old_login = client.post("/api/v1/auth/login", json={"email": "student@snuc.edu.in", "password": "OldPass#123"})
    assert old_login.status_code == 200
    old_access = old_login.json()["access_token"]
    assert client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {old_access}"}).status_code == 200

    # 4. Tampered/invalid token is rejected
    assert (
        client.post(
            "/api/v1/auth/password-reset/confirm",
            json={"token": raw_token[:-4] + "0000", "new_password": "NewPass#456"},
        ).status_code
        == 400
    )

    # 5. Confirm password reset succeeds and revokes old session
    confirm_resp = client.post(
        "/api/v1/auth/password-reset/confirm",
        json={"token": raw_token, "new_password": "NewPass#456"},
    )
    assert confirm_resp.status_code == 200, confirm_resp.text
    assert client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {old_access}"}).status_code == 401

    # 6. Single-use token cannot be reused
    assert (
        client.post(
            "/api/v1/auth/password-reset/confirm",
            json={"token": raw_token, "new_password": "AnotherPass#789"},
        ).status_code
        == 400
    )

    # 7. Old password fails, new password authenticates
    assert client.post("/api/v1/auth/login", json={"email": "student@snuc.edu.in", "password": "OldPass#123"}).status_code == 401
    assert client.post("/api/v1/auth/login", json={"email": "student@snuc.edu.in", "password": "NewPass#456"}).status_code == 200

    # 8. Expired token is rejected
    with SL() as db:
        u = db.query(User).filter(User.email == "student@snuc.edu.in").one()
        expired_raw = "expired_token_value_at_least_32_chars_ok"
        db.add(
            PasswordReset(
                user_id=u.id,
                token_hash=hash_token(expired_raw),
                expires_at=datetime.now(UTC) - timedelta(minutes=5),
            )
        )
        db.commit()
    assert (
        client.post(
            "/api/v1/auth/password-reset/confirm",
            json={"token": expired_raw, "new_password": "NewPass#999"},
        ).status_code
        == 400
    )


def test_gmail_api_provider_error_and_missing_creds_safe_logging(env, monkeypatch, caplog):
    client, _SL = env

    def failing_urlopen(req, timeout=15):
        raise urllib.error.HTTPError(
            req.full_url,
            401,
            "Unauthorized",
            hdrs=None,
            fp=io.BytesIO(b'{"error":"invalid_grant"}'),
        )

    monkeypatch.setattr(urllib.request, "urlopen", failing_urlopen)

    with caplog.at_level(logging.WARNING):
        resp = client.post("/api/v1/auth/password-reset/request", json={"email": "student@snuc.edu.in"})

    assert resp.status_code == 200
    assert resp.json()["message"] == "If an account exists for that email, a reset link has been sent."
    log_text = "\n".join(rec.getMessage() for rec in caplog.records)
    assert "test-client-secret-never-logged" not in log_text
    assert "test-refresh-token-never-logged" not in log_text
    assert "student@snuc.edu.in" not in log_text
    assert "token=" not in log_text

    # Missing OAuth credentials raises EmailDeliveryError directly in send_email()
    monkeypatch.setenv("GMAIL_REFRESH_TOKEN", "")
    get_settings.cache_clear()
    with pytest.raises(EmailDeliveryError):
        send_email(to_email="student@snuc.edu.in", subject="Test", body_text="Hello")


def test_smtp_and_local_file_backends_remain_compatible(monkeypatch, tmp_path):
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("EMAIL_BACKEND", "local_file")
    monkeypatch.setenv("MAIL_OUTBOX_DIR", str(tmp_path / "outbox"))
    monkeypatch.setenv("EMAIL_FROM", "no-reply@campusline.app")
    get_settings.cache_clear()

    local_res = send_email(to_email="a@snuc.edu.in", subject="Local", body_text="Body")
    assert local_res["backend"] == "local_file"
    assert (tmp_path / "outbox" / local_res["file"]).exists()

    sent_msgs = []

    class FakeSMTP:
        def __init__(self, host, port, timeout=15):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def starttls(self, context=None):
            pass

        def login(self, user, pw):
            pass

        def send_message(self, msg):
            sent_msgs.append(msg)

    monkeypatch.setenv("EMAIL_BACKEND", "smtp")
    monkeypatch.setenv("SMTP_HOST", "smtp.gmail.com")
    monkeypatch.setenv("SMTP_PORT", "587")
    monkeypatch.setenv("SMTP_USER", "campusline06@gmail.com")
    monkeypatch.setenv("SMTP_PASSWORD", "dummy")
    get_settings.cache_clear()
    monkeypatch.setattr(smtplib, "SMTP", FakeSMTP)

    smtp_res = send_email(to_email="b@snuc.edu.in", subject="SMTP", body_text="Hello")
    assert smtp_res["backend"] == "smtp"
    assert len(sent_msgs) == 1
    assert sent_msgs[0]["To"] == "b@snuc.edu.in"
