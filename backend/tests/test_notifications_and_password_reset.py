"""Tests for notification payload navigation IDs, mark-as-read, founder notification
isolation, and end-to-end password reset email/token/session lifecycle.
"""

from __future__ import annotations

import logging
import smtplib
from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import get_settings
from app.core.database import Base, get_db
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import (
    College,
    CollegeDomain,
    Notification,
    PasswordReset,
    StudentProfile,
    User,
)
from app.models.stage2 import Club, ClubRole


@pytest.fixture()
def npr_env(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("EMAIL_BACKEND", "local_file")
    monkeypatch.setenv("PUBLIC_APP_URL", "http://localhost:8081")
    monkeypatch.setenv("LOCAL_STORAGE_DIR", str(tmp_path / "files"))
    monkeypatch.setenv("MAIL_OUTBOX_DIR", str(tmp_path / "mail"))
    monkeypatch.setenv("QR_SIGNING_SECRET", "test-qr-secret-key-32-bytes-minimum!!")
    monkeypatch.setenv("EMAIL_PAYLOAD_ENCRYPTION_KEY", "C" * 43 + "=")
    get_settings.cache_clear()

    eng = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool, future=True)
    Base.metadata.create_all(eng)
    Local = sessionmaker(bind=eng, future=True)

    def override_db():
        with Local() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    with Local() as db:
        c1 = College(name="Alpha U", slug="alpha-u", timezone="Asia/Kolkata")
        db.add(c1)
        db.flush()
        db.add(CollegeDomain(college_id=c1.id, domain="alphau.edu.in", is_active=True))
        pwd = hash_password("OldPass#2026")
        fac = User(college_id=c1.id, email="fac@alphau.edu.in", password_hash=pwd, role="faculty", status="active", name="Dr. Alpha")
        s1 = User(college_id=c1.id, email="s1@alphau.edu.in", password_hash=pwd, role="student", status="active", name="Stu One")
        s2 = User(college_id=c1.id, email="s2@alphau.edu.in", password_hash=pwd, role="student", status="active", name="Stu Two")
        dis = User(college_id=c1.id, email="dis@alphau.edu.in", password_hash=pwd, role="student", status="disabled", name="Disabled")
        f1 = User(college_id=None, email="founder1@campusline.app", password_hash=pwd, role="founder", status="active", name="Founder One")
        f2 = User(college_id=None, email="founder2@campusline.app", password_hash=pwd, role="founder", status="active", name="Founder Two")
        db.add_all([fac, s1, s2, dis, f1, f2])
        db.flush()
        db.add(StudentProfile(user_id=s1.id, college_id=c1.id, reg_number="24CS001", batch="2024-2028", grad_year=2028, stream="CSE"))
        db.add(StudentProfile(user_id=s2.id, college_id=c1.id, reg_number="24CS002", batch="2024-2028", grad_year=2028, stream="CSE"))
        club = Club(college_id=c1.id, name="Algo Club", slug="algo-club", category="Tech", created_by_user_id=fac.id)
        db.add(club)
        db.flush()
        db.add(ClubRole(college_id=c1.id, club_id=club.id, user_id=fac.id, role="faculty_coordinator", permissions_json={}))
        db.commit()
        ids = {
            "c1_id": str(c1.id),
            "club_id": str(club.id),
            "fac_id": str(fac.id),
            "s1_id": str(s1.id),
            "s2_id": str(s2.id),
            "dis_id": str(dis.id),
            "f1_id": str(f1.id),
            "f2_id": str(f2.id),
        }

    client = TestClient(app)

    def login(email: str, password: str = "OldPass#2026") -> dict[str, str]:
        r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    try:
        yield client, Local, login, ids, tmp_path
    finally:
        app.dependency_overrides.clear()
        get_settings.cache_clear()


def test_notification_payloads_mark_read_and_founder_isolation(npr_env):
    client, Local, login, ids, _tmp = npr_env
    fac_h = login("fac@alphau.edu.in")
    s1_h = login("s1@alphau.edu.in")
    f1_h = login("founder1@campusline.app")
    f2_h = login("founder2@campusline.app")

    # 1. Trigger club role invite -> cancel -> verify both student and faculty notifications carry club_id & invitation_id
    inv = client.post(
        f"/api/v1/manage/clubs/{ids['club_id']}/invitations",
        headers=fac_h,
        json={"to_user_id": ids["s1_id"], "role": "club_head"},
    )
    assert inv.status_code == 201, inv.text
    inv_id = inv.json()["id"]
    assert client.post(f"/api/v1/manage/clubs/{ids['club_id']}/invitations/{inv_id}/cancel", headers=fac_h).status_code == 200

    s1_notes = client.get("/api/v1/notifications", headers=s1_h).json()
    assert len(s1_notes) == 2
    for note in s1_notes:
        assert note["category"] == "club_role_invite"
        assert note["data"]["club_id"] == ids["club_id"]
        assert note["data"]["invitation_id"] == inv_id

    # Mark individual notification read (idempotent, updates unread_count accurately)
    assert client.get("/api/v1/notifications/unread-count", headers=s1_h).json()["unread_count"] == 2
    r1 = client.post(f"/api/v1/notifications/{s1_notes[0]['id']}/read", headers=s1_h).json()
    assert r1["unread_count"] == 1 and r1["read_at"] is not None
    r1_repeat = client.post(f"/api/v1/notifications/{s1_notes[0]['id']}/read", headers=s1_h).json()
    assert r1_repeat["read_at"] == r1["read_at"] and r1_repeat["unread_count"] == 1

    # 2. College admin request creates founder notification carrying request_id; mark read per founder isolated!
    req = client.post("/api/v1/college-admin/requests", headers=fac_h, json={"reason": "Chair"})
    assert req.status_code == 201
    req_id = req.json()["id"]

    f1_notes = client.get("/api/v1/notifications", headers=f1_h).json()
    f2_notes = client.get("/api/v1/notifications", headers=f2_h).json()
    assert len(f1_notes) == 1 and f1_notes[0]["data"]["request_id"] == req_id
    assert len(f2_notes) == 1 and f2_notes[0]["data"]["request_id"] == req_id
    assert f1_notes[0]["id"] != f2_notes[0]["id"]

    # Founder 1 cannot mark Founder 2's notification read; student cannot mark Founder 1's notification read
    assert client.post(f"/api/v1/notifications/{f2_notes[0]['id']}/read", headers=f1_h).status_code == 404
    assert client.post(f"/api/v1/notifications/{f1_notes[0]['id']}/read", headers=s1_h).status_code == 404

    # Founder 1 marks own notification read -> Founder 2 stays unread!
    f1_read = client.post(f"/api/v1/notifications/{f1_notes[0]['id']}/read", headers=f1_h).json()
    assert f1_read["unread_count"] == 0
    assert client.get("/api/v1/notifications/unread-count", headers=f2_h).json()["unread_count"] == 1

    # Verify Founder 1 decision emits college_admin_decision with request_id
    dec = client.post(f"/api/v1/founder/college-admin-requests/{req_id}/decision", headers=f1_h, json={"decision": "approved"})
    assert dec.status_code == 200
    fac_notes = client.get("/api/v1/notifications", headers=fac_h).json()
    assert any(n["category"] == "college_admin_decision" and n["data"].get("request_id") == req_id for n in fac_notes)

    # Trigger account report -> founder notification contains report_id
    rep = client.post("/api/v1/reports", headers=s1_h, json={"target_user_id": ids["s2_id"], "reason": "Spam"})
    assert rep.status_code == 201
    rep_id = rep.json()["id"]
    f1_notes_after = client.get("/api/v1/notifications", headers=f1_h).json()
    assert any(n["category"] == "account_report" and n["data"].get("report_id") == rep_id for n in f1_notes_after)

    # Confirm deleting a notification's target doesn't crash GET /notifications
    with Local() as db:
        db.add(Notification(college_id=UUID(ids["c1_id"]), user_id=UUID(ids["s1_id"]), category="event_booking", title="Ghost", body="Deleted event", data_json={"event_id": "00000000-0000-0000-0000-000000000000"}))
        db.commit()
    assert any(n["title"] == "Ghost" for n in client.get("/api/v1/notifications", headers=s1_h).json())


def test_password_reset_full_lifecycle_and_security_guards(npr_env, caplog):
    client, Local, login, ids, tmp_path = npr_env
    caplog.set_level(logging.WARNING)

    # Log in first to obtain a live session that MUST be revoked after password reset.
    old_h = login("s1@alphau.edu.in", "OldPass#2026")
    assert client.get("/api/v1/auth/me", headers=old_h).status_code == 200

    # 1. Generic non-leaking response for unregistered and disabled emails.
    unreg = client.post("/api/v1/auth/password-reset/request", json={"email": "nobody@alphau.edu.in"})
    dis = client.post("/api/v1/auth/password-reset/request", json={"email": "dis@alphau.edu.in"})
    assert unreg.status_code == 200 and dis.status_code == 200
    assert unreg.json()["message"] == dis.json()["message"]
    assert list((tmp_path / "mail").glob("*.json")) == []

    # 2. SMTP outage must NOT leak account existence or credentials/tokens in logs.
    with patch("app.api.auth.send_email", side_effect=smtplib.SMTPException("secret-pass-leak")):
        smtp_fail = client.post("/api/v1/auth/password-reset/request", json={"email": "s1@alphau.edu.in"})
    assert smtp_fail.status_code == 200
    assert smtp_fail.json()["message"] == unreg.json()["message"]
    assert "secret-pass-leak" not in caplog.text
    assert "s1@alphau.edu.in" not in caplog.text

    # 3. Successful request emits email with campusline:// deep link and raw token (no localhost!).
    req = client.post("/api/v1/auth/password-reset/request", json={"email": "s1@alphau.edu.in"})
    assert req.status_code == 200 and req.json()["message"] == unreg.json()["message"]
    mail_files = sorted((tmp_path / "mail").glob("*.json"))
    assert len(mail_files) == 1
    mail_text = mail_files[0].read_text(encoding="utf-8")
    assert "campusline://reset-password?token=" in mail_text
    assert "http://localhost" not in mail_text

    import json

    mail_payload = json.loads(mail_text)
    raw_token = mail_payload["action_url"].split("token=", 1)[1]
    assert raw_token in mail_payload["body_text"]
    assert mail_payload["body_html"] is not None
    assert "Reset Password" in mail_payload["body_html"]
    assert f'href="{mail_payload["action_url"]}"' in mail_payload["body_html"]

    # 4. Invalid token rejected (400) with clear message.
    bad_resp = client.post("/api/v1/auth/password-reset/confirm", json={"token": "not-a-valid-token-xyz", "new_password": "NewPassword#2026"})
    assert bad_resp.status_code == 400
    assert "invalid" in bad_resp.json()["detail"].lower()

    # 5. Confirm with valid token -> Argon2id hash updated, old session revoked, old password rejected, new password works.
    conf = client.post("/api/v1/auth/password-reset/confirm", json={"token": raw_token, "new_password": "NewPassword#2026"})
    assert conf.status_code == 200, conf.text

    with Local() as db:
        u = db.query(User).filter(User.id == UUID(ids["s1_id"])).one()
        assert u.password_hash.startswith("$argon2id$")

    assert client.get("/api/v1/auth/me", headers=old_h).status_code == 401
    assert client.post("/api/v1/auth/login", json={"email": "s1@alphau.edu.in", "password": "OldPass#2026"}).status_code == 401
    new_h = login("s1@alphau.edu.in", "NewPassword#2026")
    assert client.get("/api/v1/auth/me", headers=new_h).status_code == 200

    # 6. Reused token rejected (400) with clear message.
    reuse_resp = client.post("/api/v1/auth/password-reset/confirm", json={"token": raw_token, "new_password": "AnotherPassword#1"})
    assert reuse_resp.status_code == 400
    assert "already been used" in reuse_resp.json()["detail"].lower()

    # 7. Expired token rejected (400) with clear message.
    before_mail = set((tmp_path / "mail").glob("*.json"))
    assert client.post("/api/v1/auth/password-reset/request", json={"email": "s1@alphau.edu.in"}).status_code == 200
    after_mail = set((tmp_path / "mail").glob("*.json"))
    new_mail_files = after_mail - before_mail
    assert len(new_mail_files) == 1
    exp_token = json.loads(next(iter(new_mail_files)).read_text(encoding="utf-8"))["action_url"].split("token=", 1)[1]
    with Local() as db:
        row = db.query(PasswordReset).filter(PasswordReset.consumed_at.is_(None)).one()
        row.expires_at = datetime.now(UTC) - timedelta(minutes=5)
        db.commit()
    exp_resp = client.post("/api/v1/auth/password-reset/confirm", json={"token": exp_token, "new_password": "ExpiredTry#2026"})
    assert exp_resp.status_code == 400
    assert "expired" in exp_resp.json()["detail"].lower()
