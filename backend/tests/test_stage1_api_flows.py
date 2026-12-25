"""End-to-end FastAPI tests for all Stage 1 HTTP flows & permission checks.

Uses an isolated temp SQLite database + temp encrypted storage/outbox so HTTP workflows
can be verified without requiring live PostgreSQL credentials.
NOTE: PostgreSQL Row-Level Security (RLS) is separately tested in test_stage1_postgres_rls.py.
"""

from __future__ import annotations

import io
import json
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import get_settings
from app.core.database import Base, get_db
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import (
    AuditLog,
    College,
    CollegeDomain,
    EncryptedFile,
    IDFileAccessLog,
    Notification,
    User,
)


def _jpeg(w: int = 800, h: int = 500, seed: int = 7) -> bytes:
    rng = np.random.default_rng(seed)
    arr = rng.integers(60, 200, size=(h, w, 3), dtype=np.uint8)
    buf = io.BytesIO()
    Image.fromarray(arr, mode="RGB").save(buf, format="JPEG", quality=92)
    return buf.getvalue()


@pytest.fixture()
def env(tmp_path: Path, monkeypatch):
    storage_dir = tmp_path / "encrypted"
    outbox_dir = tmp_path / "outbox"
    storage_dir.mkdir()
    outbox_dir.mkdir()

    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("LOCAL_STORAGE_DIR", str(storage_dir))
    monkeypatch.setenv("MAIL_OUTBOX_DIR", str(outbox_dir))
    monkeypatch.setenv("EMAIL_BACKEND", "local_file")
    monkeypatch.setenv("JWT_SECRET", "test-secret-key-at-least-32-bytes-long-ok")
    get_settings.cache_clear()

    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(engine)
    TestingSession = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)

    def override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db

    with TestingSession() as db:
        c1 = College(name="SNU Chennai", slug="snuc", timezone="Asia/Kolkata", city="Chennai")
        c2 = College(name="Other Tech", slug="other", timezone="Asia/Kolkata", city="Bengaluru")
        db.add_all([c1, c2])
        db.flush()
        db.add_all(
            [
                CollegeDomain(college_id=c1.id, domain="snuchennai.edu.in", is_active=True),
                CollegeDomain(college_id=c2.id, domain="other.edu.in", is_active=True),
                User(
                    college_id=None,
                    email="neel@campusline.app",
                    password_hash=hash_password("FounderPass#2026"),
                    role="founder",
                    status="active",
                    name="Neel",
                ),
            ]
        )
        db.commit()

    client = TestClient(app)
    yield client, TestingSession, storage_dir, outbox_dir

    app.dependency_overrides.clear()
    engine.dispose()
    get_settings.cache_clear()


def _latest_token_from_outbox(outbox_dir: Path, to_email: str) -> str:
    files = sorted(outbox_dir.glob("*.json"), reverse=True)
    for f in files:
        data = json.loads(f.read_text(encoding="utf-8"))
        if data["to"] == to_email and data.get("action_url"):
            return data["action_url"].split("token=")[1]
    raise AssertionError(f"No email found in outbox for {to_email}")


def _login(client: TestClient, email: str, password: str) -> dict:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return r.json()


def test_full_stage1_end_to_end_flows(env):
    client, SessionLocal, storage_dir, outbox_dir = env

    # 1. Personal email is rejected
    bad_reg = client.post(
        "/api/v1/auth/register/student",
        json={
            "name": "Personal Mail",
            "email": "someone@gmail.com",
            "password": "StrongPassword1!",
            "reg_number": "R1",
            "batch": "2024-2028",
            "grad_year": 2028,
            "stream": "CSE",
        },
    )
    assert bad_reg.status_code == 403

    # 2. Student registers with approved domain -> account NOT created until email clicked
    reg = client.post(
        "/api/v1/auth/register/student",
        json={
            "name": "Alice SNUC",
            "email": "alice@snuchennai.edu.in",
            "password": "StrongPassword1!",
            "reg_number": "SNUC24CSE001",
            "batch": "2024-2028",
            "grad_year": 2028,
            "stream": "IoT",
            "class_section": "IOT-B",
        },
    )
    assert reg.status_code == 202, reg.text
    with SessionLocal() as db:
        assert db.query(User).filter(User.email == "alice@snuchennai.edu.in").first() is None

    # 3. Verify email creates account in pending_id; token is single-use
    token = _latest_token_from_outbox(outbox_dir, "alice@snuchennai.edu.in")
    ver = client.post("/api/v1/auth/verify-email", json={"token": token})
    assert ver.status_code == 201, ver.text
    alice_auth = ver.json()
    assert alice_auth["user"]["status"] == "pending_id"
    alice_headers = {"Authorization": f"Bearer {alice_auth['access_token']}"}

    # Replay must fail
    assert client.post("/api/v1/auth/verify-email", json={"token": token}).status_code == 400

    # 4. Student cannot access founder endpoints
    assert client.get("/api/v1/founder/users", headers=alice_headers).status_code == 403

    # 5. Live ID check rejects gallery upload
    raw_id = _jpeg(800, 500, seed=1)
    raw_selfie = _jpeg(600, 600, seed=2)
    gal = client.post(
        "/api/v1/verification/id-check",
        headers=alice_headers,
        files={
            "id_card": ("id.jpg", raw_id, "image/jpeg"),
            "selfie": ("selfie.jpg", raw_selfie, "image/jpeg"),
        },
        data={
            "capture_source": "gallery",
            "liveness_prompt": "Blink once",
            "liveness_confirmed": "true",
        },
    )
    assert gal.status_code == 400

    # 6. Camera ID check stores ENCRYPTED bytes & routes conservatively to founder review
    sub = client.post(
        "/api/v1/verification/id-check",
        headers=alice_headers,
        files={
            "id_card": ("id.jpg", raw_id, "image/jpeg"),
            "selfie": ("selfie.jpg", raw_selfie, "image/jpeg"),
        },
        data={
            "capture_source": "camera",
            "liveness_prompt": "Turn slightly left",
            "liveness_confirmed": "true",
        },
    )
    assert sub.status_code == 201, sub.text
    sub_data = sub.json()
    assert sub_data["user_status"] == "id_review"
    assert sub_data["auto_decision"] == "review"
    idv_id = sub_data["id"]

    # Confirm ciphertext on disk does NOT match raw JPEG bytes
    enc_files = list(storage_dir.glob("*.enc"))
    assert len(enc_files) == 2
    for ef in enc_files:
        on_disk = ef.read_bytes()
        assert on_disk != raw_id and on_disk != raw_selfie
        assert raw_id[:20] not in on_disk

    # 7. Founder logs in, inspects ID card (audited!), and approves Alice
    founder_auth = _login(client, "neel@campusline.app", "FounderPass#2026")
    founder_headers = {"Authorization": f"Bearer {founder_auth['access_token']}"}

    queue = client.get("/api/v1/founder/id-queue", headers=founder_headers)
    assert queue.status_code == 200
    assert len(queue.json()) == 1

    img_resp = client.get(f"/api/v1/founder/id-queue/{idv_id}/files/id_card", headers=founder_headers)
    assert img_resp.status_code == 200
    assert img_resp.content == raw_id

    with SessionLocal() as db:
        access_logs = db.query(IDFileAccessLog).all()
        assert len(access_logs) == 1
        assert "founder_review_queue:id_card" in access_logs[0].reason

    approve = client.post(
        f"/api/v1/founder/id-queue/{idv_id}/decision",
        headers=founder_headers,
        json={"decision": "approve"},
    )
    assert approve.status_code == 200
    assert approve.json()["user_status"] == "active"

    # 8. Register & approve a user from the SECOND college (verify cross-college isolation)
    r_b = client.post(
        "/api/v1/auth/register/faculty",
        json={
            "title": "Dr.",
            "name": "Bob OtherCollege",
            "email": "bob@other.edu.in",
            "password": "StrongPassword1!",
            "employee_id": "EMP-99",
            "kind": "faculty",
            "department": "CSE",
            "designation": "Professor",
        },
    )
    assert r_b.status_code == 202
    tok_b = _latest_token_from_outbox(outbox_dir, "bob@other.edu.in")
    bob_auth = client.post("/api/v1/auth/verify-email", json={"token": tok_b}).json()
    bob_id = bob_auth["user"]["id"]
    with SessionLocal() as db:
        bob_row = db.query(User).filter(User.id == __import__("uuid").UUID(bob_id)).first()
        bob_row.status = "active"
        db.commit()

    # Alice MUST NOT see Bob in her college directory or report him across colleges
    dir_resp = client.get("/api/v1/directory", headers=alice_headers)
    assert dir_resp.status_code == 200
    emails = {u["email"] for u in dir_resp.json()}
    assert "alice@snuchennai.edu.in" in emails
    assert "bob@other.edu.in" not in emails

    cross_report = client.post(
        "/api/v1/reports",
        headers=alice_headers,
        json={"target_user_id": bob_id, "reason": "Suspected outsider"},
    )
    assert cross_report.status_code == 404

    # 9. Same-college reporting alerts founder
    alice_id = alice_auth["user"]["id"]
    bob_headers = {"Authorization": f"Bearer {bob_auth['access_token']}"}
    # Add second user in SNUC to report
    with SessionLocal() as db:
        snuc = db.query(College).filter(College.slug == "snuc").first()
        charlie = User(
            college_id=snuc.id,
            email="charlie@snuchennai.edu.in",
            password_hash=hash_password("StrongPassword1!"),
            role="student",
            status="active",
            name="Charlie SNUC",
        )
        db.add(charlie)
        db.commit()
        charlie_id = str(charlie.id)

    rep = client.post(
        "/api/v1/reports",
        headers=alice_headers,
        json={"target_user_id": charlie_id, "reason": "Not on class roster", "details": "Checked IoT-B"},
    )
    assert rep.status_code == 201
    with SessionLocal() as db:
        founder_notes = db.query(Notification).filter(Notification.category == "account_report").all()
        assert len(founder_notes) == 1

    # 10. Refresh token rotation & logout revocation
    old_refresh = alice_auth["refresh_token"]
    ref = client.post("/api/v1/auth/refresh", json={"refresh_token": old_refresh})
    assert ref.status_code == 200
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": old_refresh}).status_code == 401

    new_access = ref.json()["access_token"]
    new_headers = {"Authorization": f"Bearer {new_access}"}
    assert client.post("/api/v1/auth/logout", headers=new_headers).status_code == 200
    assert client.get("/api/v1/auth/me", headers=new_headers).status_code == 401

    # 11. Founder disables Bob -> Bob's token is rejected immediately; restore -> login works
    dis = client.post(
        f"/api/v1/founder/users/{bob_id}/disable",
        headers=founder_headers,
        json={"reason": "Verification audit"},
    )
    assert dis.status_code == 200
    assert client.get("/api/v1/auth/me", headers=bob_headers).status_code == 401

    res = client.post(
        f"/api/v1/founder/users/{bob_id}/restore",
        headers=founder_headers,
        json={"reason": "Cleared audit"},
    )
    assert res.status_code == 200
    assert _login(client, "bob@other.edu.in", "StrongPassword1!")["user"]["status"] == "active"

    # 12. Founder adds a new college domain & audit logs record actions
    new_dom = client.post(
        "/api/v1/founder/domains",
        headers=founder_headers,
        json={
            "college_name": "Gamma University",
            "college_slug": "gamma",
            "college_timezone": "Asia/Kolkata",
            "domain": "gamma.edu.in",
        },
    )
    assert new_dom.status_code == 201
    audit = client.get("/api/v1/founder/audit-logs", headers=founder_headers).json()
    assert len(audit["audit_logs"]) >= 5
    assert len(audit["id_file_access_logs"]) == 1
    assert alice_id != bob_id
