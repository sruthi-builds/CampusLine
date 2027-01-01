"""HMAC-SHA256 signed fixed QR ticket payloads with constant-time verification."""

from __future__ import annotations

import hashlib
import hmac
import time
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


def sign_student_identity_qr(
    user_id: UUID,
    college_id: UUID,
    *,
    issued_at_ts: int | None = None,
) -> str:
    """Sign an opaque HMAC-SHA256 student identity QR token with zero PII."""
    ts = int(issued_at_ts if issued_at_ts is not None else time.time())
    msg = f"clid1.{user_id}.{college_id}.{ts}".encode()
    sig = hmac.new(_get_key(), msg, hashlib.sha256).hexdigest()[:32]
    return f"clid1.{user_id}.{college_id}.{ts}.{sig}"


def verify_student_identity_qr(
    payload: str,
    *,
    max_age_seconds: int = 86400 * 7,
) -> tuple[UUID, UUID, int] | None:
    """Verify a student identity QR token in constant time; returns (user_id, college_id, issued_ts) or None."""
    parts = payload.strip().split(".")
    if len(parts) != 5 or parts[0] != "clid1":
        return None
    try:
        user_id = UUID(parts[1])
        college_id = UUID(parts[2])
        issued_ts = int(parts[3])
    except ValueError:
        return None
    now_ts = int(time.time())
    if issued_ts > now_ts + 60 or (now_ts - issued_ts) > max_age_seconds:
        return None
    expected = sign_student_identity_qr(user_id, college_id, issued_at_ts=issued_ts)
    if not hmac.compare_digest(payload.strip(), expected):
        return None
    return user_id, college_id, issued_ts
