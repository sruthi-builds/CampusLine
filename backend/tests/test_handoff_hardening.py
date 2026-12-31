"""Regression tests for handoff hardening (P1/P2 audit fixes).

Covers:
1. `GET /readyz` healthy (200) and DB failure (503) without leaking SQLAlchemy/DSN internals.
2. Safe error handling for encrypted file storage & decryption:
   - missing blob -> 404 (no filesystem path leaked)
   - corrupted ciphertext / InvalidTag / checksum mismatch / invalid metadata -> 503 (no internals leaked)
   - S3 `NoSuchKey` mapped to `EncryptedFileNotFoundError`
3. End-to-end isolated PostgreSQL tests for:
   - avatar, club logo, event poster (`media.py`)
   - scanned student ID image (`events.py`)
   - owner ID file (`verification.py`)
   - founder ID queue file (`founder.py`)
   - founder institution onboarding document (`institution_onboarding.py`)
   - corrupted pending registration payload (`auth.py:verify_email`)
4. Preservation of authorization boundaries (403 on private ID avatar, 404 on non-owner file).
5. Static handoff configuration guards (`docker-compose.yml`, `Dockerfile`, `.env.example`, `uv.lock`).
"""

from __future__ import annotations

import base64
import hashlib
import io
import os
import sys
import types
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

from app.core.config import get_settings
from app.core.database import get_db, set_rls_context
from app.core.encryption import encrypt_bytes, get_email_payload_key, get_file_key
from app.core.rate_limit import clear_rate_limits
from app.core.security import hash_password, hash_token
from app.main import app
from app.models.stage1 import (
    College,
    CollegeDomain,
    EmailVerification,
    EncryptedFile,
    IDVerification,
    InstitutionApplication,
    InstitutionOnboardingDocument,
    StudentProfile,
    User,
)
from app.models.stage2 import Club
from app.models.stage3 import Event, EventRegistration, EventScanner
from app.services import file_storage
from app.services.file_storage import (
    EncryptedFileCorruptionError,
    EncryptedFileNotFoundError,
    _read_blob,
    decrypt_encrypted_blob,
    store_encrypted_file,
)


def _tiny_png_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (16, 16), color=(30, 120, 210)).save(buf, format="PNG")
    return buf.getvalue()


def _login(client: TestClient, email: str, password: str) -> dict[str, str]:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, f"Login failed for {email}: {r.text}"
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _make_session():
    eng = create_engine(os.environ["TEST_DATABASE_MIGRATION_URL"], future=True)
    return eng, sessionmaker(bind=eng, future=True)


def test_readyz_redacts_database_exception_details():
    class _BrokenSession:
        def execute(self, *_args, **_kwargs):
            raise OperationalError(
                "SELECT 1",
                {},
                Exception("FATAL: password authentication failed for postgresql://secret_user:top_secret@db:5432/campusline"),
            )

    def _override_broken():
        yield _BrokenSession()

    prev = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = _override_broken
    try:
        client = TestClient(app)
        resp = client.get("/readyz")
        assert resp.status_code == 503
        assert resp.json() == {"detail": "Database not ready"}
        body = resp.text.lower()
        assert "top_secret" not in body
        assert "secret_user" not in body
        assert "postgresql://" not in body
        assert "operationalerror" not in body
    finally:
        if prev is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = prev


def test_decrypt_encrypted_blob_unit_error_cases(tmp_path, monkeypatch):
    monkeypatch.setattr(get_settings(), "local_storage_dir", str(tmp_path))
    monkeypatch.setattr(get_settings(), "storage_backend", "local")
    fid = uuid.uuid4()
    aad = b"col:usr:avatar"

    # 1. Missing blob -> EncryptedFileNotFoundError (no absolute path in message)
    with pytest.raises(EncryptedFileNotFoundError) as exc_missing:
        decrypt_encrypted_blob(
            file_id=fid,
            storage_key=f"avatar_{fid.hex}.enc",
            nonce_b64=base64.b64encode(b"\x00" * 12).decode(),
            aad=aad,
        )
    assert str(tmp_path) not in str(exc_missing.value)

    # 2. Path traversal storage key -> EncryptedFileCorruptionError
    with pytest.raises(EncryptedFileCorruptionError):
        decrypt_encrypted_blob(
            file_id=fid,
            storage_key="../../etc/passwd",
            nonce_b64=base64.b64encode(b"\x00" * 12).decode(),
            aad=aad,
        )

    # 3. Valid blob then tampered ciphertext -> checksum mismatch & InvalidTag
    blob = encrypt_bytes(b"hello-campusline", get_file_key(), aad=aad)
    key = f"avatar_{fid.hex}.enc"
    path = tmp_path / key
    path.write_bytes(blob.ciphertext)
    valid_sha = hashlib.sha256(blob.ciphertext).hexdigest()

    assert (
        decrypt_encrypted_blob(
            file_id=fid,
            storage_key=key,
            nonce_b64=blob.nonce_b64,
            aad=aad,
            expected_sha256=valid_sha,
        )
        == b"hello-campusline"
    )

    tampered = bytearray(blob.ciphertext)
    tampered[0] ^= 0xFF
    path.write_bytes(bytes(tampered))

    with pytest.raises(EncryptedFileCorruptionError):
        decrypt_encrypted_blob(
            file_id=fid,
            storage_key=key,
            nonce_b64=blob.nonce_b64,
            aad=aad,
            expected_sha256=valid_sha,
        )

    # Even without checksum, AES-GCM InvalidTag is mapped to EncryptedFileCorruptionError
    with pytest.raises(EncryptedFileCorruptionError):
        decrypt_encrypted_blob(
            file_id=fid,
            storage_key=key,
            nonce_b64=blob.nonce_b64,
            aad=aad,
            expected_sha256=None,
        )

    # 4. Invalid base64 nonce -> EncryptedFileCorruptionError
    path.write_bytes(blob.ciphertext)
    with pytest.raises(EncryptedFileCorruptionError):
        decrypt_encrypted_blob(
            file_id=fid,
            storage_key=key,
            nonce_b64="!!!not-valid-base64!!!",
            aad=aad,
            expected_sha256=valid_sha,
        )


def test_read_blob_s3_nosuchkey_maps_to_not_found(monkeypatch):
    from app.services.file_storage import reset_s3_client_cache

    class _FakeNoSuchKey(RuntimeError):
        def __init__(self):
            super().__init__("missing")
            self.response = {"Error": {"Code": "NoSuchKey"}}

    class _FakeClient:
        def get_object(self, **_kwargs):
            raise _FakeNoSuchKey()

    fake_boto3 = types.ModuleType("boto3")
    fake_boto3.client = lambda *_args, **_kwargs: _FakeClient()
    fake_botocore = types.ModuleType("botocore")
    fake_botocore_cfg = types.ModuleType("botocore.config")
    fake_botocore_cfg.Config = lambda **kwargs: kwargs
    fake_botocore_exc = types.ModuleType("botocore.exceptions")
    fake_botocore_exc.BotoCoreError = RuntimeError
    fake_botocore_exc.ClientError = _FakeNoSuchKey

    reset_s3_client_cache()
    monkeypatch.setitem(sys.modules, "boto3", fake_boto3)
    monkeypatch.setitem(sys.modules, "botocore", fake_botocore)
    monkeypatch.setitem(sys.modules, "botocore.config", fake_botocore_cfg)
    monkeypatch.setitem(sys.modules, "botocore.exceptions", fake_botocore_exc)
    monkeypatch.setattr(get_settings(), "storage_backend", "s3")
    monkeypatch.setattr(get_settings(), "s3_bucket", "unit-test-bucket")

    try:
        with pytest.raises(EncryptedFileNotFoundError):
            _read_blob("avatar_missing.enc", uuid.uuid4())
    finally:
        reset_s3_client_cache()


def test_s3_storage_client_reuse_roundtrip_and_safe_errors(monkeypatch):
    from pydantic import ValidationError

    from app.core.config import Settings
    from app.services.file_storage import (
        EncryptedFileStorageError,
        _write_blob,
        encrypted_file_http_error,
        reset_s3_client_cache,
    )

    store: dict[tuple[str, str], bytes] = {}
    client_calls: list[dict] = []
    fail_mode: dict[str, str | None] = {"put": None, "get": None}

    class _FakeClientError(Exception):
        def __init__(self, code: str, msg: str = "super-secret-provider-detail"):
            super().__init__(msg)
            self.response = {"Error": {"Code": code}}

    class _FakeBotoCoreError(Exception):
        pass

    class _FakeBody:
        def __init__(self, data: bytes):
            self._data = data

        def read(self) -> bytes:
            return self._data

    class _FakeS3Client:
        def put_object(self, *, Bucket: str, Key: str, Body: bytes, ContentType: str):
            assert ContentType == "application/octet-stream"
            if fail_mode["put"] == "client":
                raise _FakeClientError("AccessDenied", "bad-secret-key-xyz")
            if fail_mode["put"] == "core":
                raise _FakeBotoCoreError("endpoint-timeout-secret")
            store[(Bucket, Key)] = Body

        def get_object(self, *, Bucket: str, Key: str):
            if fail_mode["get"] == "client":
                raise _FakeClientError("InternalError", "bad-secret-key-xyz")
            if fail_mode["get"] == "core":
                raise _FakeBotoCoreError("endpoint-timeout-secret")
            if (Bucket, Key) not in store:
                raise _FakeClientError("NoSuchKey", "not found")
            return {"Body": _FakeBody(store[(Bucket, Key)])}

    def _fake_boto3_client(service_name: str, **kwargs):
        assert service_name == "s3"
        client_calls.append(kwargs)
        return _FakeS3Client()

    fake_boto3 = types.ModuleType("boto3")
    fake_boto3.client = _fake_boto3_client
    fake_botocore = types.ModuleType("botocore")
    fake_botocore_cfg = types.ModuleType("botocore.config")
    fake_botocore_cfg.Config = lambda **kwargs: kwargs
    fake_botocore_exc = types.ModuleType("botocore.exceptions")
    fake_botocore_exc.BotoCoreError = _FakeBotoCoreError
    fake_botocore_exc.ClientError = _FakeClientError

    s = get_settings()
    reset_s3_client_cache()
    monkeypatch.setitem(sys.modules, "boto3", fake_boto3)
    monkeypatch.setitem(sys.modules, "botocore", fake_botocore)
    monkeypatch.setitem(sys.modules, "botocore.config", fake_botocore_cfg)
    monkeypatch.setitem(sys.modules, "botocore.exceptions", fake_botocore_exc)
    monkeypatch.setattr(s, "storage_backend", "s3")
    monkeypatch.setattr(s, "s3_bucket", "campusline-private-test")
    monkeypatch.setattr(s, "s3_region", "us-west-004")
    monkeypatch.setattr(s, "s3_endpoint_url", "https://s3.us-west-004.backblazeb2.com")
    monkeypatch.setattr(s, "s3_access_key_id", "test-key-id")
    monkeypatch.setattr(s, "s3_secret_access_key", "test-secret-key")

    try:
        # 1. Production Settings enforce S3_BUCKET when STORAGE_BACKEND=s3
        with pytest.raises(ValidationError, match="S3_BUCKET"):
            Settings(
                _env_file=None,
                app_env="production",
                jwt_secret="j" * 40,
                qr_signing_secret="q" * 40,
                file_encryption_key="A" * 43 + "=",
                email_payload_encryption_key="B" * 43 + "=",
                storage_backend="s3",
                s3_bucket="",
            )

        # 2. Encrypted upload + download round-trip reuses client & preserves bare key + AAD
        fid = uuid.uuid4()
        key = f"id_card_{fid.hex}.enc"
        aad = b"col1:user1:id_card"
        enc = encrypt_bytes(b"secret-id-bytes", get_file_key(), aad=aad)
        _write_blob(key, enc.ciphertext)
        assert (s.s3_bucket, key) in store
        assert store[(s.s3_bucket, key)] == enc.ciphertext

        plaintext = decrypt_encrypted_blob(
            file_id=fid,
            storage_key=key,
            nonce_b64=enc.nonce_b64,
            aad=aad,
            expected_sha256=hashlib.sha256(enc.ciphertext).hexdigest(),
            purpose="id_card",
        )
        assert plaintext == b"secret-id-bytes"

        # Client cached & reused across upload + download with B2-compatible config
        assert len(client_calls) == 1
        cfg = client_calls[0]["config"]
        assert cfg["s3"]["addressing_style"] == "path"
        assert cfg["request_checksum_calculation"] == "when_required"
        assert cfg["response_checksum_validation"] == "when_required"
        assert client_calls[0]["endpoint_url"] == "https://s3.us-west-004.backblazeb2.com"
        assert client_calls[0]["aws_access_key_id"] == "test-key-id"
        assert client_calls[0]["aws_secret_access_key"] == "test-secret-key"

        # Changing endpoint invalidates cache cleanly
        monkeypatch.setattr(s, "s3_endpoint_url", "https://s3.eu-central-003.backblazeb2.com")
        assert _read_blob(key, fid) == enc.ciphertext
        assert len(client_calls) == 2

        # 3. Missing object -> 404
        with pytest.raises(EncryptedFileNotFoundError) as exc_404:
            _read_blob("missing_blob.enc", fid)
        assert encrypted_file_http_error(exc_404.value).status_code == 404

        # 4. Upload & download provider errors -> safe 503 with zero secret leakage
        for mode in ("client", "core"):
            fail_mode["put"] = mode
            with pytest.raises(EncryptedFileStorageError) as exc_put:
                _write_blob("err.enc", b"cipher")
            http_put = encrypted_file_http_error(exc_put.value)
            assert http_put.status_code == 503
            assert "secret" not in http_put.detail.lower()
            assert "test-secret-key" not in str(exc_put.value)
            fail_mode["put"] = None

            fail_mode["get"] = mode
            with pytest.raises(EncryptedFileStorageError) as exc_get:
                _read_blob(key, fid)
            http_get = encrypted_file_http_error(exc_get.value)
            assert http_get.status_code == 503
            assert "secret" not in http_get.detail.lower()
            assert "test-secret-key" not in str(exc_get.value)
            fail_mode["get"] = None

        # 5. Missing S3_BUCKET at runtime -> EncryptedFileStorageError
        monkeypatch.setattr(s, "s3_bucket", "")
        with pytest.raises(EncryptedFileStorageError):
            _write_blob("x.enc", b"cipher")
        with pytest.raises(EncryptedFileStorageError):
            _read_blob("x.enc", fid)
    finally:
        reset_s3_client_cache()


@pytest.mark.skipif(
    not os.environ.get("TEST_DATABASE_MIGRATION_URL"),
    reason="TEST_DATABASE_MIGRATION_URL not set",
)
def test_encrypted_file_endpoints_handle_missing_corrupted_and_authz(tmp_path, monkeypatch):
    monkeypatch.setattr(get_settings(), "local_storage_dir", str(tmp_path))
    monkeypatch.setattr(get_settings(), "storage_backend", "local")
    clear_rate_limits()

    eng, Session = _make_session()
    pw = "HardeningPass!2345"
    tag = uuid.uuid4().hex[:6]
    now = datetime.now(UTC)
    png = _tiny_png_bytes()

    try:
        with Session() as db:
            set_rls_context(db, is_system=True)
            col = College(
                slug=f"hd-{tag}",
                name="Hardening College",
                timezone="Asia/Kolkata",
                is_active=True,
            )
            db.add(col)
            db.flush()

            dom = CollegeDomain(
                college_id=col.id,
                domain=f"hd-{tag}.edu",
                is_active=True,
                allowed_role="both",
            )
            db.add(dom)
            db.flush()

            def mk(email: str, name: str, role: str, college_id=col.id) -> User:
                u = User(
                    college_id=college_id,
                    email=email,
                    name=name,
                    password_hash=hash_password(pw),
                    role=role,
                    status="active",
                    email_verified_at=now,
                )
                db.add(u)
                db.flush()
                return u

            founder = mk(f"founder-{tag}@campusline.app", "Founder", "founder", college_id=None)
            s1 = mk(f"s1-{tag}@hd-{tag}.edu", "Student One", "student")
            s2 = mk(f"s2-{tag}@hd-{tag}.edu", "Student Two", "student")
            scanner = mk(f"sc-{tag}@hd-{tag}.edu", "Scanner Student", "student")
            db.add_all(
                [
                    StudentProfile(user_id=s1.id, college_id=col.id, reg_number=f"HD1-{tag}", batch="2024-2028", stream="CSE", grad_year=2028),
                    StudentProfile(user_id=s2.id, college_id=col.id, reg_number=f"HD2-{tag}", batch="2024-2028", stream="CSE", grad_year=2028),
                    StudentProfile(user_id=scanner.id, college_id=col.id, reg_number=f"HDS-{tag}", batch="2024-2028", stream="CSE", grad_year=2028),
                ]
            )
            db.flush()

            # Store encrypted avatar, club logo, event poster, and student ID card
            avatar_rec = store_encrypted_file(
                db, college_id=col.id, owner_user_id=s1.id, purpose="avatar", content_type="image/png", raw_bytes=png, is_private=False
            )
            s1.avatar_file_id = avatar_rec.id

            id_rec = store_encrypted_file(
                db, college_id=col.id, owner_user_id=s1.id, purpose="id_card", content_type="image/png", raw_bytes=png, is_private=True
            )
            idv = IDVerification(
                user_id=s1.id,
                college_id=col.id,
                id_card_file_id=id_rec.id,
                selfie_file_id=None,
                capture_source="camera",
                liveness_prompt="id_card_only_not_required",
                liveness_confirmed=False,
                blur_score=100.0,
                glare_ratio=0.01,
                crop_ok=True,
                checks_summary_json={"mode": "id_card_only"},
                auto_decision="review",
                status="approved",
                review_reason="test",
                reviewed_at=now,
            )
            db.add(idv)

            logo_rec = store_encrypted_file(
                db, college_id=col.id, owner_user_id=s1.id, purpose="avatar", content_type="image/png", raw_bytes=png, is_private=False
            )
            club = Club(
                college_id=col.id,
                slug=f"club-{tag}",
                name="Hardening Club",
                joining_mode="open",
                logo_file_id=logo_rec.id,
                created_by_user_id=s1.id,
            )
            db.add(club)
            db.flush()

            poster_rec = store_encrypted_file(
                db, college_id=col.id, owner_user_id=s1.id, purpose="poster", content_type="image/png", raw_bytes=png, is_private=False
            )
            ev = Event(
                college_id=col.id,
                club_id=club.id,
                title="Hardening Event",
                start_at=now + timedelta(days=2),
                end_at=now + timedelta(days=2, hours=2),
                venue="Auditorium",
                capacity=50,
                is_published=True,
                poster_file_id=poster_rec.id,
                created_by_user_id=s1.id,
            )
            db.add(ev)
            db.flush()

            reg = EventRegistration(
                college_id=col.id,
                event_id=ev.id,
                user_id=s1.id,
                status="confirmed",
                amount_paise=0,
            )
            db.add(reg)
            db.add(
                EventScanner(
                    college_id=col.id,
                    event_id=ev.id,
                    user_id=scanner.id,
                    assigned_by_user_id=s1.id,
                )
            )

            # Institution application + encrypted supporting document
            inst_app = InstitutionApplication(
                institution_name=f"Inst {tag}",
                college_slug=f"inst-{tag}",
                city="Chennai",
                state_region="TN",
                country="India",
                official_domains_json=[{"domain": f"inst-{tag}.edu", "allowed_role": "both"}],
                applicant_name="Dr. Applicant",
                applicant_email=f"dean-{tag}@inst-{tag}.edu",
                applicant_designation="Dean",
                applicant_password_hash=hash_password(pw),
                applicant_employee_id=f"EMP-{tag}",
                applicant_department="Admin",
                status="pending",
                status_token_hash=hash_token(f"tok-{tag}"),
            )
            db.add(inst_app)
            db.flush()

            doc_id = uuid.uuid4()
            doc_key = f"inst_doc_{doc_id.hex}.enc"
            doc_aad = f"institution_onboarding:{inst_app.id}:{doc_id}".encode()
            doc_blob = encrypt_bytes(png, get_file_key(), aad=doc_aad)
            (tmp_path / doc_key).write_bytes(doc_blob.ciphertext)
            inst_doc = InstitutionOnboardingDocument(
                id=doc_id,
                application_id=inst_app.id,
                doc_kind="authorization_letter",
                original_filename="auth.png",
                content_type="image/png",
                storage_key=doc_key,
                nonce_b64=doc_blob.nonce_b64,
                byte_size=len(png),
                sha256_ciphertext=hashlib.sha256(doc_blob.ciphertext).hexdigest(),
            )
            db.add(inst_doc)

            # Corrupted pending email verification payload
            raw_verify_tok = f"ev-tok-{uuid.uuid4().hex}"
            good_ev_blob = encrypt_bytes(b'{"role":"student"}', get_email_payload_key(), aad=f"{col.id}:bad-{tag}@hd-{tag}.edu:student".encode())
            bad_ev_ct = bytearray(good_ev_blob.ciphertext)
            bad_ev_ct[0] ^= 0xFF
            db.add(
                EmailVerification(
                    college_id=col.id,
                    email=f"bad-{tag}@hd-{tag}.edu",
                    role_intent="student",
                    token_hash=hash_token(raw_verify_tok),
                    payload_ciphertext=base64.b64encode(bytes(bad_ev_ct)).decode("ascii"),
                    payload_nonce=good_ev_blob.nonce_b64,
                    expires_at=now + timedelta(hours=1),
                )
            )
            db.commit()

            ids = {
                "founder_email": founder.email,
                "s1_id": s1.id,
                "s1_email": s1.email,
                "s2_email": s2.email,
                "sc_email": scanner.email,
                "club_id": club.id,
                "ev_id": ev.id,
                "reg_id": reg.id,
                "idv_id": idv.id,
                "id_file_id": id_rec.id,
                "avatar_key": avatar_rec.storage_key,
                "id_key": id_rec.storage_key,
                "logo_key": logo_rec.storage_key,
                "poster_key": poster_rec.storage_key,
                "inst_app_id": inst_app.id,
                "inst_doc_id": inst_doc.id,
                "inst_doc_key": doc_key,
                "verify_tok": raw_verify_tok,
            }

        client = TestClient(app)
        h_founder = _login(client, ids["founder_email"], pw)
        h_s1 = _login(client, ids["s1_email"], pw)
        h_s2 = _login(client, ids["s2_email"], pw)
        h_sc = _login(client, ids["sc_email"], pw)

        # Healthy readiness check
        assert client.get("/readyz").status_code == 200

        # Authorization boundary preserved: non-owner cannot download private ID file
        assert client.get(f"/api/v1/verification/my-files/{ids['id_file_id']}", headers=h_s2).status_code == 404
        # Unauthorized student cannot view scanned student ID image
        assert (
            client.get(
                f"/api/v1/events/{ids['ev_id']}/registrations/{ids['reg_id']}/student-id-image",
                headers=h_s2,
            ).status_code
            == 403
        )

        # Corrupt pending email verification payload -> safe 503
        r_ev = client.post("/api/v1/auth/verify-email", json={"token": ids["verify_tok"]})
        assert r_ev.status_code == 503
        assert "invalidtag" not in r_ev.text.lower()

        endpoints = [
            (f"/api/v1/profile/avatar/{ids['s1_id']}", h_s2, ids["avatar_key"]),
            (f"/api/v1/clubs/{ids['club_id']}/logo", h_s2, ids["logo_key"]),
            (f"/api/v1/events/{ids['ev_id']}/poster", h_s2, ids["poster_key"]),
            (f"/api/v1/events/{ids['ev_id']}/registrations/{ids['reg_id']}/student-id-image", h_sc, ids["id_key"]),
            (f"/api/v1/verification/my-files/{ids['id_file_id']}", h_s1, ids["id_key"]),
            (f"/api/v1/founder/id-queue/{ids['idv_id']}/files/id_card", h_founder, ids["id_key"]),
            (f"/api/v1/institutions/founder/applications/{ids['inst_app_id']}/documents/{ids['inst_doc_id']}", h_founder, ids["inst_doc_key"]),
        ]

        # Healthy reads succeed (200)
        for url, hdr, _key in endpoints:
            resp = client.get(url, headers=hdr)
            assert resp.status_code == 200, f"Expected 200 for {url}, got {resp.status_code}: {resp.text}"

        # Corrupt each blob -> 503 with zero crypto/path leakage
        for url, hdr, blob_key in endpoints:
            p = tmp_path / blob_key
            orig = p.read_bytes()
            bad = bytearray(orig)
            bad[-1] ^= 0xFF
            p.write_bytes(bytes(bad))
            try:
                resp = client.get(url, headers=hdr)
                assert resp.status_code == 503, f"Expected 503 on corrupt blob for {url}, got {resp.status_code}"
                assert str(tmp_path) not in resp.text
                assert "invalidtag" not in resp.text.lower()
                assert "sha256" not in resp.text.lower()
            finally:
                p.write_bytes(orig)

        # Delete each blob -> 404 with zero path leakage
        for url, hdr, blob_key in endpoints:
            p = tmp_path / blob_key
            orig = p.read_bytes()
            p.unlink()
            try:
                resp = client.get(url, headers=hdr)
                assert resp.status_code == 404, f"Expected 404 on missing blob for {url}, got {resp.status_code}"
                assert str(tmp_path) not in resp.text
            finally:
                p.write_bytes(orig)

        # Invalid storage_key metadata in DB -> 503 (never 500)
        with Session() as db:
            set_rls_context(db, is_system=True)
            rec = db.query(EncryptedFile).filter(EncryptedFile.storage_key == ids["logo_key"]).first()
            assert rec is not None
            rec.storage_key = "../escape.enc"
            db.commit()
        r_bad_meta = client.get(f"/api/v1/clubs/{ids['club_id']}/logo", headers=h_s2)
        assert r_bad_meta.status_code == 503
        assert "escape" not in r_bad_meta.text.lower()
        assert file_storage._safe_storage_path(ids["logo_key"]).name == ids["logo_key"]

        # Private ID card referenced as avatar is never exposed to other students
        # (PostgreSQL RLS hides private rows -> 404; non-RLS app check returns 403).
        with Session() as db:
            set_rls_context(db, is_system=True)
            u1 = db.query(User).filter(User.id == ids["s1_id"]).first()
            assert u1 is not None
            u1.avatar_file_id = ids["id_file_id"]
            db.commit()
        r_priv = client.get(f"/api/v1/profile/avatar/{ids['s1_id']}", headers=h_s2)
        assert r_priv.status_code in (403, 404)
        assert not r_priv.headers.get("content-type", "").startswith("image/")
    finally:
        eng.dispose()


def test_handoff_config_files_invariants():
    backend_dir = Path(__file__).resolve().parents[1]
    repo_root = backend_dir.parent

    assert (backend_dir / "uv.lock").is_file()
    assert (backend_dir / ".env.example").is_file()
    assert (backend_dir / ".dockerignore").is_file()

    dockerfile = (backend_dir / "Dockerfile").read_text(encoding="utf-8")
    assert "uv sync --frozen --no-dev" in dockerfile
    assert '"--workers", "1"' in dockerfile

    compose_path = repo_root / "docker-compose.yml"
    if compose_path.is_file():
        import yaml

        compose_raw = compose_path.read_text(encoding="utf-8")
        compose = yaml.safe_load(compose_raw)
        assert compose["services"]["postgres"]["image"] == "postgres:18-alpine"
        assert "pgdata18" in compose["volumes"]
        api_cmd = " ".join(compose["services"]["api"]["command"])
        assert "app.seed" not in api_cmd
        assert "--workers 1" in api_cmd
        assert "./backend/storage/encrypted_files:/app/storage/encrypted_files" in compose["services"]["api"]["volumes"]
        assert "${POSTGRES_DB:-campusline}" in compose["services"]["postgres"]["environment"]["POSTGRES_DB"]

    ci_path = repo_root / ".github" / "workflows" / "ci.yml"
    if ci_path.is_file():
        ci = ci_path.read_text(encoding="utf-8")
        assert "postgres:18-alpine" in ci
        assert "uv sync --frozen" in ci
        assert "ruff check app tests" in ci
        assert "npm run typecheck" in ci


@pytest.mark.skipif(
    not os.environ.get("TEST_DATABASE_MIGRATION_URL") or not os.environ.get("TEST_DATABASE_URL"),
    reason="TEST_DATABASE_MIGRATION_URL / TEST_DATABASE_URL not set",
)
def test_bootstrap_grants_rls_helper_functions_without_public_exec():
    """Reproduce fresh-DB CI order: alembic runs before campusline_app exists, then bootstrap_db runs."""
    from sqlalchemy import text
    from sqlalchemy.exc import ProgrammingError

    from app.bootstrap_db import grant_rls_helper_functions

    mig_eng = create_engine(os.environ["TEST_DATABASE_MIGRATION_URL"], isolation_level="AUTOCOMMIT", future=True)
    app_eng = create_engine(os.environ["TEST_DATABASE_URL"], future=True)
    try:
        with mig_eng.connect() as conn:
            # Simulate fresh-DB migration state where 0018 skipped GRANT because role didn't exist yet.
            conn.execute(text("REVOKE ALL ON FUNCTION public.is_open_club_forum(uuid, uuid) FROM PUBLIC;"))
            conn.execute(text("REVOKE ALL ON FUNCTION public.is_open_club_forum(uuid, uuid) FROM campusline_app;"))
            conn.execute(text("REVOKE ALL ON FUNCTION public.is_active_founder_recovery(uuid) FROM PUBLIC;"))
            conn.execute(text("REVOKE ALL ON FUNCTION public.is_active_founder_recovery(uuid) FROM campusline_app;"))

            assert (
                conn.execute(
                    text("SELECT has_function_privilege('campusline_app', 'public.is_open_club_forum(uuid, uuid)', 'EXECUTE')")
                ).scalar()
                is False
            )

            # Confirm querying as campusline_app fails with InsufficientPrivilege before bootstrap grants.
            with app_eng.connect() as app_conn:
                with pytest.raises(ProgrammingError) as exc_info:
                    app_conn.execute(
                        text(
                            "SELECT public.is_open_club_forum("
                            "'00000000-0000-0000-0000-000000000001'::uuid, "
                            "'00000000-0000-0000-0000-000000000001'::uuid)"
                        )
                    )
                assert "permission denied" in str(exc_info.value).lower()
                app_conn.rollback()

            # Now run the exact bootstrap helper function.
            grant_rls_helper_functions(conn)

            # Both RLS helper functions are executable by campusline_app ONLY, never by PUBLIC.
            for sig in ("public.is_open_club_forum(uuid, uuid)", "public.is_active_founder_recovery(uuid)"):
                assert conn.execute(text(f"SELECT has_function_privilege('campusline_app', '{sig}', 'EXECUTE')")).scalar() is True
                assert conn.execute(text(f"SELECT has_function_privilege('public', '{sig}', 'EXECUTE')")).scalar() is False

            # campusline_app remains strictly unprivileged / NOBYPASSRLS.
            role = conn.execute(
                text("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'campusline_app'")
            ).mappings().one()
            assert role["rolsuper"] is False
            assert role["rolbypassrls"] is False

        # And campusline_app can evaluate the function cleanly under RLS without error.
        with app_eng.connect() as app_conn:
            res = app_conn.execute(
                text(
                    "SELECT public.is_open_club_forum("
                    "'00000000-0000-0000-0000-000000000001'::uuid, "
                    "'00000000-0000-0000-0000-000000000001'::uuid)"
                )
            ).scalar()
            assert res is False
    finally:
        # Ensure grants remain valid even if an assertion above failed midway.
        with mig_eng.connect() as conn:
            grant_rls_helper_functions(conn)
        app_eng.dispose()
        mig_eng.dispose()


def test_local_dev_rejects_live_razorpay_key():
    """Local dev/test environments must refuse rzp_live_* keys to prevent accidental real charges."""
    from app.core.config import Settings

    with pytest.raises(ValueError, match="rzp_live"):
        Settings(app_env="development", razorpay_key_id="rzp_live_dummy_check")

    ok = Settings(app_env="development", razorpay_key_id="rzp_test_dummy_check")
    assert ok.razorpay_key_id == "rzp_test_dummy_check"
