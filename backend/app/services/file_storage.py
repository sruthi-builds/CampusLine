"""Encrypted private file storage using AES-256-GCM at rest."""

from __future__ import annotations

import hashlib
import uuid
from pathlib import Path
from uuid import UUID

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.encryption import decrypt_bytes, encrypt_bytes, get_file_key
from app.models.stage1 import EncryptedFile, IDFileAccessLog

ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB


def _safe_storage_path(storage_key: str) -> Path:
    base = get_settings().storage_path.resolve()
    target = (base / storage_key).resolve()
    if not str(target).startswith(str(base)):
        raise ValueError("Invalid storage path traversal attempt")
    return target


def store_encrypted_file(
    db: Session,
    *,
    college_id: UUID,
    owner_user_id: UUID,
    purpose: str,
    content_type: str,
    raw_bytes: bytes,
    is_private: bool = True,
) -> EncryptedFile:
    if content_type not in ALLOWED_IMAGE_TYPES:
        raise ValueError(f"Unsupported image content type: {content_type}")
    if len(raw_bytes) == 0 or len(raw_bytes) > MAX_IMAGE_BYTES:
        raise ValueError("Image size must be between 1 byte and 10 MB")

    file_id = uuid.uuid4()
    storage_key = f"{purpose}_{file_id.hex}.enc"
    aad = f"{college_id}:{owner_user_id}:{purpose}".encode()
    blob = encrypt_bytes(raw_bytes, get_file_key(), aad=aad)

    target = _safe_storage_path(storage_key)
    target.write_bytes(blob.ciphertext)

    record = EncryptedFile(
        id=file_id,
        college_id=college_id,
        owner_user_id=owner_user_id,
        purpose=purpose,
        storage_key=storage_key,
        nonce_b64=blob.nonce_b64,
        content_type=content_type,
        byte_size=len(raw_bytes),
        sha256_ciphertext=hashlib.sha256(blob.ciphertext).hexdigest(),
        is_private=is_private,
    )
    db.add(record)
    db.flush()
    return record


def read_encrypted_file_with_audit(
    db: Session,
    *,
    file_record: EncryptedFile,
    viewer_user_id: UUID,
    reason: str,
    ip_address: str | None = None,
) -> bytes:
    """Decrypt a private file and ALWAYS record an append-only access log row."""
    target = _safe_storage_path(file_record.storage_key)
    if not target.exists():
        raise FileNotFoundError(f"Encrypted blob missing for file {file_record.id}")

    ciphertext = target.read_bytes()
    aad = f"{file_record.college_id}:{file_record.owner_user_id}:{file_record.purpose}".encode()
    plaintext = decrypt_bytes(ciphertext, file_record.nonce_b64, get_file_key(), aad=aad)

    if file_record.purpose in ("id_card", "selfie"):
        db.add(
            IDFileAccessLog(
                college_id=file_record.college_id,
                file_id=file_record.id,
                viewer_user_id=viewer_user_id,
                reason=reason[:160],
                ip_address=ip_address,
            )
        )
        db.flush()

    return plaintext
