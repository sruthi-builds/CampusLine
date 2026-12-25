"""Unit tests for Stage 1 security, encryption, conservative ID check, and validation."""

from __future__ import annotations

import io
import os
from uuid import uuid4

import numpy as np
import pytest
from cryptography.exceptions import InvalidTag
from PIL import Image
from pydantic import ValidationError

from app.core.encryption import decrypt_bytes, encrypt_bytes
from app.core.security import (
    create_access_token,
    decode_access_token,
    hash_password,
    hash_token,
    verify_password,
)
from app.schemas.stage1 import (
    FacultyRegisterRequest,
    IDDecisionRequest,
    StudentRegisterRequest,
)
from app.services.id_checker import analyze_id_and_selfie


def _make_jpeg_bytes(width: int = 800, height: int = 500, textured: bool = True, brightness: int = 120) -> bytes:
    if textured:
        rng = np.random.default_rng(42)
        arr = rng.integers(max(0, brightness - 60), min(255, brightness + 60), size=(height, width, 3), dtype=np.uint8)
    else:
        arr = np.full((height, width, 3), brightness, dtype=np.uint8)
    img = Image.fromarray(arr, mode="RGB")
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=92)
    return buf.getvalue()


def test_argon2_password_hashing():
    pw = "CorrectHorse#BatteryStaple2026"
    digest = hash_password(pw)
    assert digest != pw
    assert verify_password(pw, digest) is True
    assert verify_password("wrong-password", digest) is False


def test_jwt_access_token_roundtrip():
    uid = uuid4()
    sid = uuid4()
    cid = uuid4()
    token, _ = create_access_token(
        user_id=uid,
        session_id=sid,
        role="student",
        college_id=cid,
        status="active",
    )
    payload = decode_access_token(token)
    assert payload["sub"] == str(uid)
    assert payload["sid"] == str(sid)
    assert payload["college_id"] == str(cid)
    assert payload["role"] == "student"


def test_aes_256_gcm_roundtrip_and_aad_tamper_rejected():
    key = os.urandom(32)
    plaintext = b"SENSITIVE_ID_CARD_BYTES_12345"
    aad = b"college-a:user-1:id_card"

    blob = encrypt_bytes(plaintext, key, aad=aad)
    assert blob.ciphertext != plaintext
    assert plaintext not in blob.ciphertext
    assert decrypt_bytes(blob.ciphertext, blob.nonce_b64, key, aad=aad) == plaintext

    # Wrong AAD must fail authentication
    with pytest.raises(InvalidTag):
        decrypt_bytes(blob.ciphertext, blob.nonce_b64, key, aad=b"college-b:user-2:id_card")


def test_opaque_token_hash_is_deterministic_sha256():
    h1 = hash_token("abc123")
    h2 = hash_token("abc123")
    assert h1 == h2
    assert len(h1) == 64
    assert h1 != "abc123"


def test_id_checker_never_auto_approves_and_routes_to_review():
    id_bytes = _make_jpeg_bytes(800, 500, textured=True, brightness=130)
    selfie_bytes = _make_jpeg_bytes(600, 600, textured=True, brightness=130)
    res = analyze_id_and_selfie(id_card_bytes=id_bytes, selfie_bytes=selfie_bytes, liveness_confirmed=True)
    # Conservative requirement: ML/heuristics MUST NEVER auto-approve
    assert res.auto_decision == "review"
    assert res.crop_ok is True
    assert res.summary["ocr_model_loaded"] is False
    assert res.summary["face_match_model_loaded"] is False


def test_id_checker_flags_blurry_glare_and_missing_liveness():
    blurry = _make_jpeg_bytes(800, 500, textured=False, brightness=180)
    selfie = _make_jpeg_bytes(600, 600, textured=True, brightness=120)
    res = analyze_id_and_selfie(id_card_bytes=blurry, selfie_bytes=selfie, liveness_confirmed=True)
    assert res.auto_decision == "retake_recommended"
    assert any("blur" in f for f in res.summary["flags"])

    bright_glare = _make_jpeg_bytes(800, 500, textured=False, brightness=254)
    res_glare = analyze_id_and_selfie(id_card_bytes=bright_glare, selfie_bytes=selfie, liveness_confirmed=True)
    assert res_glare.auto_decision == "retake_recommended"
    assert any("glare" in f for f in res_glare.summary["flags"])

    sharp = _make_jpeg_bytes(800, 500, textured=True, brightness=120)
    res_nolive = analyze_id_and_selfie(id_card_bytes=sharp, selfie_bytes=selfie, liveness_confirmed=False)
    assert res_nolive.auto_decision == "retake_recommended"
    assert "liveness_prompt_not_confirmed" in res_nolive.summary["flags"]


def test_schema_validation_for_other_stream_and_designation():
    with pytest.raises(ValidationError):
        StudentRegisterRequest(
            name="Test Student",
            email="test@snuchennai.edu.in",
            password="StrongPassword1",
            reg_number="REG123",
            batch="2024-2028",
            grad_year=2028,
            stream="Other",
            stream_other_text=None,
        )

    with pytest.raises(ValidationError):
        FacultyRegisterRequest(
            name="Test Faculty",
            email="fac@snuchennai.edu.in",
            password="StrongPassword1",
            employee_id="EMP123",
            kind="faculty",
            department="CSE",
            designation="Other",
            designation_other_text="   ",
        )


def test_founder_id_decision_requires_reason_on_reject_or_retake():
    assert IDDecisionRequest(decision="approve").decision == "approve"
    with pytest.raises(ValidationError):
        IDDecisionRequest(decision="reject")
    with pytest.raises(ValidationError):
        IDDecisionRequest(decision="retake", reason="")
    assert IDDecisionRequest(decision="reject", reason="Blurry card text").reason == "Blurry card text"
