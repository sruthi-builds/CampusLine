"""Tests for forgot-password email delivery (Resend/SMTP/local_file), reset link URL, and token security."""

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
from app.models.stage1 import College, CollegeDomain, PasswordReset, User


class _FakeHttpResponse:
    def __init__(self, status: int = 200, body: dict | None = None):
        self.status = status
        self._raw = json.dumps(body or {"id": "re_test_123"}).encode("utf-8")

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


def test_forgot_password_resend_flow_single_use_and_login(env, monkeypatch):
    client, SL = env
    sent_requests: list[dict] = []

    def fake_urlopen(req, timeout=15):
        sent_requests.append(
            {
                "url": req.full_url,
                "auth": req.get_header("Authorization"),
                "payload": json.loads(req.data.decode("utf-8")),
            }
        )
        return _FakeHttpResponse(200, {"id": "re_msg_001"})

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    # 1. Unknown email receives exact same generic response and triggers zero emails
    unknown_resp = client.post("/api/v1/auth/password-reset/request", json={"email": "nobody@snuc.edu.in"})
    assert unknown_resp.status_code == 200
    assert len(sent_requests) == 0

    # 2. Registered email triggers Resend HTTPS request with production reset URL
    known_resp = client.post("/api/v1/auth/password-reset/request", json={"email": "student@snuc.edu.in"})
    assert known_resp.status_code == 200
    assert known_resp.json() == unknown_resp.json()
    assert len(sent_requests) == 1

    req_info = sent_requests[0]
    assert req_info["url"] == "https://api.resend.com/emails"
    assert req_info["auth"] == "Bearer re_test_mock_key_never_logged"
    assert req_info["payload"]["to"] == ["student@snuc.edu.in"]
    assert "https://campusline-frontend.vercel.app/reset-password?token=" in req_info["payload"]["text"]

    # Extract token from reset link in email body
    link_line = next(
        ln.strip()
        for ln in req_info["payload"]["text"].splitlines()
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
    replay_resp = client.post(
        "/api/v1/auth/password-reset/confirm",
        json={"token": raw_token, "new_password": "AnotherPass#789"},
    )
    assert replay_resp.status_code == 400

    # 7. Old password fails, new password authenticates
    assert client.post("/api/v1/auth/login", json={"email": "student@snuc.edu.in", "password": "OldPass#123"}).status_code == 401
    new_login = client.post("/api/v1/auth/login", json={"email": "student@snuc.edu.in", "password": "NewPass#456"})
    assert new_login.status_code == 200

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


def test_email_provider_failure_handled_safely_without_leaking_secrets(env, monkeypatch, caplog):
    client, _SL = env

    def failing_urlopen(req, timeout=15):
        raise urllib.error.HTTPError(
            req.full_url,
            502,
            "Bad Gateway",
            hdrs=None,
            fp=io.BytesIO(b'{"message":"upstream failure"}'),
        )

    monkeypatch.setattr(urllib.request, "urlopen", failing_urlopen)

    with caplog.at_level(logging.WARNING):
        resp = client.post("/api/v1/auth/password-reset/request", json={"email": "student@snuc.edu.in"})

    assert resp.status_code == 200
    assert resp.json()["message"] == "If an account exists for that email, a reset link has been sent."
    log_text = "\n".join(rec.getMessage() for rec in caplog.records)
    assert "re_test_mock_key_never_logged" not in log_text
    assert "student@snuc.edu.in" not in log_text
    assert "token=" not in log_text
