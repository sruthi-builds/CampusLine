"""Razorpay REST API & HMAC-SHA256 verification helpers (test & live modes).

Security guarantees:
- Production (`APP_ENV=production`) fails loudly with RuntimeError / HTTP 503 if real
  Razorpay credentials are missing — NEVER falls back to dev secrets or mocks.
- Local development/test without credentials uses clearly labelled `razorpay_mock_dev`
  order/refund IDs while still performing strict HMAC-SHA256 verification.
- Never logs or returns `RAZORPAY_KEY_SECRET` or `RAZORPAY_WEBHOOK_SECRET`.
"""

from __future__ import annotations

import hashlib
import hmac
import uuid

import httpx

from app.core.config import get_settings

RAZORPAY_API_BASE = "https://api.razorpay.com/v1"


def has_live_or_test_credentials() -> bool:
    s = get_settings()
    return bool(
        s.razorpay_key_id.strip()
        and not s.razorpay_key_id.startswith("CHANGE_ME")
        and s.razorpay_key_secret.strip()
        and not s.razorpay_key_secret.startswith("CHANGE_ME")
    )


def _key_secret() -> bytes:
    s = get_settings()
    secret = s.razorpay_key_secret.strip()
    if secret and not secret.startswith("CHANGE_ME"):
        return secret.encode("utf-8")
    if s.app_env.strip().lower() == "production":
        raise RuntimeError("RAZORPAY_KEY_SECRET must be set in production.")
    return b"rzp_test_dev_secret_campusline"


def _webhook_secret() -> bytes:
    s = get_settings()
    secret = s.razorpay_webhook_secret.strip()
    if secret and not secret.startswith("CHANGE_ME"):
        return secret.encode("utf-8")
    if s.app_env.strip().lower() == "production":
        raise RuntimeError("RAZORPAY_WEBHOOK_SECRET must be set in production.")
    return b"rzp_webhook_dev_secret_campusline"


def create_test_order_id() -> str:
    return f"order_test_{uuid.uuid4().hex[:18]}"


def create_razorpay_order(
    *,
    amount_paise: int,
    currency: str = "INR",
    receipt: str,
    notes: dict[str, str] | None = None,
) -> dict:
    """Create a real order via Razorpay REST API when configured, or honest dev mock in local dev."""
    s = get_settings()
    if has_live_or_test_credentials():
        payload = {
            "amount": amount_paise,
            "currency": currency.upper(),
            "receipt": receipt[:40],
            "notes": notes or {},
        }
        with httpx.Client(timeout=15.0) as client:
            resp = client.post(
                f"{RAZORPAY_API_BASE}/orders",
                auth=(s.razorpay_key_id.strip(), s.razorpay_key_secret.strip()),
                json=payload,
            )
            resp.raise_for_status()
            data = resp.json()
            return {
                "provider": "razorpay_test" if s.razorpay_key_id.startswith("rzp_test_") else "razorpay_live",
                "provider_order_id": data["id"],
                "razorpay_key_id": s.razorpay_key_id.strip(),
                "is_mock": False,
            }

    if s.app_env.strip().lower() == "production":
        raise RuntimeError("Razorpay credentials are not configured in production.")

    return {
        "provider": "razorpay_mock_dev",
        "provider_order_id": create_test_order_id(),
        "razorpay_key_id": s.razorpay_key_id or "rzp_test_unconfigured",
        "is_mock": True,
    }


def create_razorpay_payment_link(
    *,
    amount_paise: int,
    currency: str = "INR",
    description: str,
    reference_id: str,
    callback_url: str,
    customer_name: str,
    customer_email: str,
) -> dict:
    """Create a hosted Razorpay Payment Link (used as Expo Go checkout fallback)."""
    s = get_settings()
    if not has_live_or_test_credentials():
        raise RuntimeError("Hosted payment links require RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.")

    payload = {
        "amount": amount_paise,
        "currency": currency.upper(),
        "description": description[:200],
        "reference_id": reference_id[:40],
        "customer": {"name": customer_name[:120], "email": customer_email[:120]},
        "notify": {"email": False, "sms": False},
        "reminder_enable": False,
        "callback_url": callback_url,
        "callback_method": "get",
    }
    with httpx.Client(timeout=15.0) as client:
        resp = client.post(
            f"{RAZORPAY_API_BASE}/payment_links",
            auth=(s.razorpay_key_id.strip(), s.razorpay_key_secret.strip()),
            json=payload,
        )
        resp.raise_for_status()
        data = resp.json()
        return {"id": data["id"], "short_url": data.get("short_url") or data.get("url"), "status": data.get("status")}


def create_razorpay_refund(
    *,
    payment_id: str,
    amount_paise: int,
    notes: dict[str, str] | None = None,
) -> dict:
    """Issue a refund through Razorpay REST API when configured, or honest dev mock ID in local dev."""
    s = get_settings()
    if has_live_or_test_credentials() and not payment_id.startswith(("pay_test_", "pay_demo_")):
        with httpx.Client(timeout=15.0) as client:
            resp = client.post(
                f"{RAZORPAY_API_BASE}/payments/{payment_id}/refund",
                auth=(s.razorpay_key_id.strip(), s.razorpay_key_secret.strip()),
                json={"amount": amount_paise, "notes": notes or {}},
            )
            resp.raise_for_status()
            data = resp.json()
            return {"refund_id": data["id"], "status": data.get("status", "processed"), "is_mock": False}

    if s.app_env.strip().lower() == "production":
        raise RuntimeError("Real Razorpay refund credentials required in production.")

    return {"refund_id": f"rfnd_mock_{uuid.uuid4().hex[:12]}", "status": "mock_processed", "is_mock": True}


def compute_payment_signature(order_id: str, payment_id: str) -> str:
    msg = f"{order_id}|{payment_id}".encode()
    return hmac.new(_key_secret(), msg, hashlib.sha256).hexdigest()


def verify_payment_signature(order_id: str, payment_id: str, signature: str) -> bool:
    expected = compute_payment_signature(order_id, payment_id)
    return hmac.compare_digest(signature.strip(), expected)


def verify_webhook_signature(raw_body: bytes, signature: str) -> bool:
    expected = hmac.new(_webhook_secret(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(signature.strip(), expected)
