"""Encrypted private & sanitized media file storage (local AES-256-GCM + S3/B2 adapter)."""

from __future__ import annotations

import binascii
import hashlib
import hmac
import io
import logging
import threading
import uuid
from pathlib import Path
from typing import Any
from uuid import UUID

from cryptography.exceptions import InvalidTag
from fastapi import HTTPException, status
from PIL import Image, ImageOps
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.encryption import decrypt_bytes, encrypt_bytes, get_file_key
from app.models.stage1 import EncryptedFile, IDFileAccessLog

logger = logging.getLogger(__name__)

ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB
MAX_MEDIA_DIMENSION = 1600

_S3_CLIENT_LOCK = threading.Lock()
_S3_CLIENT_CACHE: tuple[tuple[str, str, str, str], Any] | None = None


def reset_s3_client_cache() -> None:
    """Clear the cached S3 client (used in tests when switching storage config)."""
    global _S3_CLIENT_CACHE
    with _S3_CLIENT_LOCK:
        _S3_CLIENT_CACHE = None


def _get_s3_client() -> Any:
    """Return a thread-safe, reusable S3-compatible client tuned for Backblaze B2 / S3."""
    global _S3_CLIENT_CACHE
    s = get_settings()
    endpoint = s.s3_endpoint_url.strip()
    region = s.s3_region.strip()
    access_key = s.s3_access_key_id.strip()
    secret_key = s.s3_secret_access_key.strip()
    cache_key = (endpoint, region, access_key, secret_key)

    with _S3_CLIENT_LOCK:
        if _S3_CLIENT_CACHE is not None and _S3_CLIENT_CACHE[0] == cache_key:
            return _S3_CLIENT_CACHE[1]

        try:
            import boto3  # type: ignore[import-not-found]
            from botocore.config import Config  # type: ignore[import-not-found]
        except ImportError:
            logger.error("boto3 is not installed for S3-compatible storage")
            raise EncryptedFileStorageError("Object storage dependency is unavailable.") from None

        client_kwargs: dict[str, Any] = {
            "region_name": region or None,
            "endpoint_url": endpoint or None,
            "config": Config(
                s3={"addressing_style": "path"},
                request_checksum_calculation="when_required",
                response_checksum_validation="when_required",
                connect_timeout=5,
                read_timeout=15,
                retries={"max_attempts": 3, "mode": "standard"},
            ),
        }
        # Only override boto3's standard AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY env chain
        # when explicit S3_* credentials are provided in Settings.
        if access_key or secret_key:
            client_kwargs["aws_access_key_id"] = access_key or None
            client_kwargs["aws_secret_access_key"] = secret_key or None

        client = boto3.client("s3", **client_kwargs)
        _S3_CLIENT_CACHE = (cache_key, client)
        return client


def _get_botocore_errors() -> tuple[type[BaseException], ...]:
    try:
        from botocore.exceptions import BotoCoreError, ClientError  # type: ignore[import-not-found]

        return (ClientError, BotoCoreError, OSError, RuntimeError)
    except ImportError:
        return (OSError, RuntimeError)


def _extract_s3_error_code(exc: BaseException) -> str:
    response = getattr(exc, "response", None)
    if isinstance(response, dict):
        return str((response.get("Error") or {}).get("Code") or "")
    return ""


class EncryptedFileNotFoundError(FileNotFoundError):
    """Raised when an encrypted file blob is missing from the configured storage backend."""


class EncryptedFileCorruptionError(RuntimeError):
    """Raised when encrypted file metadata is invalid, integrity fails, or decryption fails."""


class EncryptedFileStorageError(RuntimeError):
    """Raised when the storage backend or encryption configuration is unavailable."""


def encrypted_file_http_error(exc: Exception) -> HTTPException:
    """Convert storage/decryption exceptions into safe HTTP responses with no internal leakage."""
    if isinstance(exc, EncryptedFileNotFoundError):
        return HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Encrypted file content not found.",
        )
    if isinstance(exc, EncryptedFileCorruptionError):
        return HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Encrypted file is unavailable or failed integrity verification.",
        )
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Encrypted file storage is temporarily unavailable.",
    )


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
    if not storage_key or "/" in storage_key or "\\" in storage_key or ".." in storage_key:
        raise ValueError("Invalid storage key")
    base = get_settings().storage_path.resolve()
    target = (base / storage_key).resolve()
    try:
        target.relative_to(base)
    except ValueError as exc:
        raise ValueError("Invalid storage path traversal attempt") from exc
    return target


def _write_blob(storage_key: str, ciphertext: bytes) -> None:
    s = get_settings()
    if s.storage_backend.strip().lower() == "s3":
        bucket = s.s3_bucket.strip()
        if not bucket or bucket.startswith("CHANGE_ME"):
            logger.error("S3 storage upload requested without S3_BUCKET configured")
            raise EncryptedFileStorageError("Object storage is not configured.")
        client = _get_s3_client()
        try:
            client.put_object(
                Bucket=bucket,
                Key=storage_key,
                Body=ciphertext,
                ContentType="application/octet-stream",
            )
        except _get_botocore_errors() as exc:
            err_code = _extract_s3_error_code(exc) or type(exc).__name__
            logger.warning("Encrypted blob upload failed in S3 (error=%s)", err_code)
            raise EncryptedFileStorageError("Failed to store encrypted file.") from None
        return

    try:
        target = _safe_storage_path(storage_key)
    except ValueError:
        logger.warning("Invalid storage key rejected during local write")
        raise EncryptedFileCorruptionError("Invalid encrypted file metadata.") from None

    try:
        target.write_bytes(ciphertext)
    except OSError as exc:
        logger.warning("Encrypted blob write failed on local storage (error=%s)", type(exc).__name__)
        raise EncryptedFileStorageError("Failed to store encrypted file.") from None


def _read_blob(storage_key: str, file_id: UUID) -> bytes:
    s = get_settings()
    if s.storage_backend.strip().lower() == "s3":
        bucket = s.s3_bucket.strip()
        if not bucket or bucket.startswith("CHANGE_ME"):
            logger.error("S3 storage requested without S3_BUCKET configured (file_id=%s)", file_id)
            raise EncryptedFileStorageError("Object storage is not configured.")
        client = _get_s3_client()
        try:
            resp = client.get_object(Bucket=bucket, Key=storage_key)
            return resp["Body"].read()
        except _get_botocore_errors() as exc:
            err_code = _extract_s3_error_code(exc)
            if err_code in ("NoSuchKey", "404", "NotFound"):
                logger.warning("Encrypted blob missing in S3 (file_id=%s)", file_id)
                raise EncryptedFileNotFoundError("Encrypted blob missing.") from None
            logger.warning(
                "Encrypted blob read failed in S3 (file_id=%s, error=%s)",
                file_id,
                err_code or type(exc).__name__,
            )
            raise EncryptedFileStorageError("Failed to read encrypted blob from storage.") from None

    try:
        target = _safe_storage_path(storage_key)
    except ValueError:
        logger.warning("Invalid encrypted storage key metadata (file_id=%s)", file_id)
        raise EncryptedFileCorruptionError("Invalid encrypted file metadata.") from None

    if not target.is_file():
        logger.warning("Encrypted blob missing on local storage (file_id=%s)", file_id)
        raise EncryptedFileNotFoundError("Encrypted blob missing.")
    try:
        return target.read_bytes()
    except OSError as exc:
        logger.warning(
            "Encrypted blob unreadable on local storage (file_id=%s, error=%s)",
            file_id,
            type(exc).__name__,
        )
        raise EncryptedFileStorageError("Encrypted blob could not be read.") from None


def decrypt_encrypted_blob(
    *,
    file_id: UUID,
    storage_key: str,
    nonce_b64: str,
    aad: bytes,
    expected_sha256: str | None = None,
    purpose: str = "file",
) -> bytes:
    """Read, integrity-check, and AES-GCM decrypt an encrypted blob with safe diagnostics."""
    ciphertext = _read_blob(storage_key, file_id)
    if expected_sha256:
        actual_sha256 = hashlib.sha256(ciphertext).hexdigest()
        if not hmac.compare_digest(actual_sha256, expected_sha256):
            logger.warning(
                "Encrypted blob ciphertext checksum mismatch (file_id=%s, purpose=%s)",
                file_id,
                purpose,
            )
            raise EncryptedFileCorruptionError("Encrypted file integrity verification failed.")
    try:
        key = get_file_key()
    except (ValueError, RuntimeError) as exc:
        logger.error(
            "File encryption key unavailable (file_id=%s, error=%s)",
            file_id,
            type(exc).__name__,
        )
        raise EncryptedFileStorageError("Encrypted file decryption is unavailable.") from None

    try:
        return decrypt_bytes(ciphertext, nonce_b64, key, aad=aad)
    except (InvalidTag, binascii.Error, ValueError) as exc:
        logger.warning(
            "Encrypted blob decryption failed (file_id=%s, purpose=%s, error=%s)",
            file_id,
            purpose,
            type(exc).__name__,
        )
        raise EncryptedFileCorruptionError("Encrypted file could not be decrypted.") from None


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
    if not file_record.storage_key or not file_record.nonce_b64:
        logger.warning(
            "Encrypted file record missing storage metadata (file_id=%s, purpose=%s)",
            file_record.id,
            file_record.purpose,
        )
        raise EncryptedFileCorruptionError("Invalid encrypted file metadata.")

    aad = f"{file_record.college_id}:{file_record.owner_user_id}:{file_record.purpose}".encode()
    plaintext = decrypt_encrypted_blob(
        file_id=file_record.id,
        storage_key=file_record.storage_key,
        nonce_b64=file_record.nonce_b64,
        aad=aad,
        expected_sha256=file_record.sha256_ciphertext,
        purpose=file_record.purpose,
    )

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
