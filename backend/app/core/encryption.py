"""AES-256-GCM authenticated encryption helpers for private ID images & pending email payloads."""

from __future__ import annotations

import base64
import hashlib
import os
from dataclasses import dataclass

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.core.config import get_settings

NONCE_SIZE = 12  # 96-bit standard GCM nonce


@dataclass(frozen=True)
class EncryptedBlob:
    ciphertext: bytes
    nonce_b64: str


def _derive_key(raw_key: str, purpose: str) -> bytes:
    """Decode a base64 32-byte key from env, or fail loudly in production."""
    if raw_key and not raw_key.startswith("CHANGE_ME"):
        try:
            decoded = base64.b64decode(raw_key)
            if len(decoded) == 32:
                return decoded
        except Exception as exc:  # pragma: no cover
            raise ValueError(f"Invalid base64 key configured for {purpose}") from exc
        raise ValueError(f"{purpose} must decode to exactly 32 bytes (AES-256)")

    settings = get_settings()
    if settings.app_env == "production":
        raise RuntimeError(f"{purpose} must be explicitly set in production")

    # Deterministic dev-only fallback derived from jwt_secret + purpose so local runs work seamlessly.
    return hashlib.sha256(f"dev-only:{purpose}:{settings.jwt_secret}".encode()).digest()


def get_file_key() -> bytes:
    return _derive_key(get_settings().file_encryption_key, "FILE_ENCRYPTION_KEY")


def get_email_payload_key() -> bytes:
    return _derive_key(get_settings().email_payload_encryption_key, "EMAIL_PAYLOAD_ENCRYPTION_KEY")


def encrypt_bytes(plaintext: bytes, key: bytes, aad: bytes | None = None) -> EncryptedBlob:
    nonce = os.urandom(NONCE_SIZE)
    aesgcm = AESGCM(key)
    ciphertext = aesgcm.encrypt(nonce, plaintext, aad)
    return EncryptedBlob(ciphertext=ciphertext, nonce_b64=base64.b64encode(nonce).decode("ascii"))


def decrypt_bytes(ciphertext: bytes, nonce_b64: str, key: bytes, aad: bytes | None = None) -> bytes:
    nonce = base64.b64decode(nonce_b64)
    aesgcm = AESGCM(key)
    return aesgcm.decrypt(nonce, ciphertext, aad)
