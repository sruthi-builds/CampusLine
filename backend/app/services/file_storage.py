"""Encrypted private & sanitized media file storage (local AES-256-GCM + S3 adapter hook)."""

from __future__ import annotations

import hashlib
import io
import uuid
from pathlib import Path
from uuid import UUID

from PIL import Image, ImageOps
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.encryption import decrypt_bytes, encrypt_bytes, get_file_key
from app.models.stage1 import EncryptedFile, IDFileAccessLog

ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB
MAX_MEDIA_DIMENSION = 1600


def sanitize_and_reencode_image(raw_bytes: bytes, content_type: str) -> tuple[bytes, str]:
    """Validate image bytes, apply EXIF orientation, strip metadata, resize, and re-encode safely."""
    if content_type not in ALLOWED_IMAGE_TYPES:
        raise ValueError(f"Unsupported image content type: {content_type}")
    if not raw_bytes or len(raw_bytes) > MAX_IMAGE_BYTES:
        raise ValueError("Image size must be between 1 byte and 10 MB")

    with Image.open(io.BytesIO(raw_bytes)) as img:
        img = ImageOps.exif_transpose(img)
        if content_type == "image/png":
            clean = img.convert("RGBA") if img.mode in ("RGBA", "LA", "P") else img.convert("RGB")
            fmt, out_ct = "PNG", "image/png"
        elif content_type == "image/webp":
            clean = img.convert("RGB")
            fmt, out_ct = "WEBP", "image/webp"
        else:
            clean = img.convert("RGB")
            fmt, out_ct = "JPEG", "image/jpeg"

        clean.thumbnail((MAX_MEDIA_DIMENSION, MAX_MEDIA_DIMENSION))
        buf = io.BytesIO()
        save_kwargs = {"quality": 85} if fmt in ("JPEG", "WEBP") else {"optimize": True}
        # Re-encoding drops EXIF, GPS, comments, and embedded thumbnails automatically.
        clean.save(buf, format=fmt, **save_kwargs)
        return buf.getvalue(), out_ct


def _safe_storage_path(storage_key: str) -> Path:
    base = get_settings().storage_path.resolve()
    target = (base / storage_key).resolve()
    if not str(target).startswith(str(base)):
        raise ValueError("Invalid storage path traversal attempt")
    return target


def _write_blob(storage_key: str, ciphertext: bytes) -> None:
    s = get_settings()
    if s.storage_backend == "s3":
        if not s.s3_bucket:
            raise RuntimeError("S3_BUCKET must be configured when STORAGE_BACKEND=s3.")
        try:
            import boto3  # type: ignore[import-not-found]
        except ImportError as exc:
            raise RuntimeError("Install boto3 to enable S3/R2 object storage backend.") from exc
        client = boto3.client(
            "s3",
            region_name=s.s3_region or None,
            endpoint_url=s.s3_endpoint_url or None,
        )
        client.put_object(Bucket=s.s3_bucket, Key=storage_key, Body=ciphertext)
        return
    target = _safe_storage_path(storage_key)
    target.write_bytes(ciphertext)


def _read_blob(storage_key: str, file_id: UUID) -> bytes:
    s = get_settings()
    if s.storage_backend == "s3":
        if not s.s3_bucket:
            raise RuntimeError("S3_BUCKET must be configured when STORAGE_BACKEND=s3.")
        try:
            import boto3  # type: ignore[import-not-found]
        except ImportError as exc:
            raise RuntimeError("Install boto3 to enable S3/R2 object storage backend.") from exc
        client = boto3.client(
            "s3",
            region_name=s.s3_region or None,
            endpoint_url=s.s3_endpoint_url or None,
        )
        resp = client.get_object(Bucket=s.s3_bucket, Key=storage_key)
        return resp["Body"].read()
    target = _safe_storage_path(storage_key)
    if not target.exists():
        raise FileNotFoundError(f"Encrypted blob missing for file {file_id}")
    return target.read_bytes()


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
    _write_blob(storage_key, blob.ciphertext)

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
    """Decrypt a file and ALWAYS record an append-only access log row for private ID files."""
    ciphertext = _read_blob(file_record.storage_key, file_record.id)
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
