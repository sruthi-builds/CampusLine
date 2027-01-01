"""HMAC-SHA256 signed fixed QR ticket payloads with constant-time verification."""

from __future__ import annotations

import hashlib
import hmac
from uuid import UUID

from app.core.config import get_settings


def _get_key() -> bytes:
    s = get_settings()
    raw = s.qr_signing_secret.strip()
    if raw and not raw.startswith("CHANGE_ME"):
        return raw.encode("utf-8")
    if s.is_strict_env:
        raise RuntimeError(f"QR_SIGNING_SECRET must be explicitly set in {s.app_env}.")
    return f"{s.jwt_secret}:campusline-qr-v1".encode()


def sign_ticket_payload(registration_id: UUID, event_id: UUID, user_id: UUID) -> str:
    msg = f"cl1.{registration_id}.{event_id}.{user_id}".encode()
    sig = hmac.new(_get_key(), msg, hashlib.sha256).hexdigest()[:32]
    return f"cl1.{registration_id}.{event_id}.{user_id}.{sig}"


def verify_ticket_payload(payload: str) -> tuple[UUID, UUID, UUID] | None:
    parts = payload.strip().split(".")
    if len(parts) != 5 or parts[0] != "cl1":
        return None
    try:
        reg_id = UUID(parts[1])
        event_id = UUID(parts[2])
        user_id = UUID(parts[3])
    except ValueError:
        return None
    expected = sign_ticket_payload(reg_id, event_id, user_id)
    if not hmac.compare_digest(payload.strip(), expected):
        return None
    return reg_id, event_id, user_id


def sign_fest_pass_payload(purchase_id: UUID, fest_id: UUID, user_id: UUID) -> str:
    """Sign an opaque HMAC-SHA256 QR token bound to a confirmed fest pass purchase."""
    msg = f"clfp1.{purchase_id}.{fest_id}.{user_id}".encode()
    sig = hmac.new(_get_key(), msg, hashlib.sha256).hexdigest()[:32]
    return f"clfp1.{purchase_id}.{fest_id}.{user_id}.{sig}"


def verify_fest_pass_payload(payload: str) -> tuple[UUID, UUID, UUID] | None:
    """Verify a fest pass QR token in constant time; returns (purchase_id, fest_id, user_id) or None."""
    parts = payload.strip().split(".")
    if len(parts) != 5 or parts[0] != "clfp1":
        return None
    try:
        purchase_id = UUID(parts[1])
        fest_id = UUID(parts[2])
        user_id = UUID(parts[3])
    except ValueError:
        return None
    expected = sign_fest_pass_payload(purchase_id, fest_id, user_id)
    if not hmac.compare_digest(payload.strip(), expected):
        return None
    return purchase_id, fest_id, user_id
