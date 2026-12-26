"""Razorpay test-mode payment helpers with HMAC-SHA256 signature verification."""

from __future__ import annotations

import hashlib
import hmac
import uuid

from app.core.config import get_settings


def _key_secret() -> bytes:
    s = get_settings()
    return (s.razorpay_key_secret or "rzp_test_dev_secret_campusline").encode("utf-8")


def _webhook_secret() -> bytes:
    s = get_settings()
    return (s.razorpay_webhook_secret or "rzp_webhook_dev_secret_campusline").encode("utf-8")


def create_test_order_id() -> str:
    return f"order_test_{uuid.uuid4().hex[:18]}"


def compute_payment_signature(order_id: str, payment_id: str) -> str:
    msg = f"{order_id}|{payment_id}".encode()
    return hmac.new(_key_secret(), msg, hashlib.sha256).hexdigest()


def verify_payment_signature(order_id: str, payment_id: str, signature: str) -> bool:
    expected = compute_payment_signature(order_id, payment_id)
    return hmac.compare_digest(signature.strip(), expected)


def verify_webhook_signature(raw_body: bytes, signature: str) -> bool:
    expected = hmac.new(_webhook_secret(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(signature.strip(), expected)
