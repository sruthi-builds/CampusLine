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


class RazorpayProviderError(RuntimeError):
    """Safe upstream error for Razorpay API failures/timeouts without leaking sensitive details."""

    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


def _handle_http_error(exc: httpx.HTTPError, operation: str) -> RazorpayProviderError:
    if isinstance(exc, (httpx.TimeoutException, httpx.ConnectError, httpx.NetworkError)):
        return RazorpayProviderError(
            f"Payment provider is temporarily unavailable during {operation}. Please try again.",
            status_code=503,
        )
    if isinstance(exc, httpx.HTTPStatusError):
        upstream_status = exc.response.status_code if exc.response is not None else 0
        if upstream_status >= 500:
            return RazorpayProviderError(
                f"Payment provider is temporarily unavailable during {operation}. Please try again.",
                status_code=503,
            )
        return RazorpayProviderError(
            f"Payment provider could not complete {operation}. Please try again later.",
            status_code=502,
        )
    return RazorpayProviderError(
        f"Payment provider communication failed during {operation}. Please try again.",
        status_code=502,
    )


def get_razorpay_mode() -> str:
    mode = get_settings().razorpay_mode.strip().lower() or "test"
    return mode if mode in {"test", "live"} else "test"


def validate_razorpay_credentials_pairing() -> tuple[bool, str | None]:
    """Validate RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET pairing against RAZORPAY_MODE."""
    s = get_settings()
    key_id = s.razorpay_key_id.strip()
    key_secret = s.razorpay_key_secret.strip()
    has_id = bool(key_id and not key_id.startswith("CHANGE_ME"))
    has_secret = bool(key_secret and not key_secret.startswith("CHANGE_ME"))
    if not has_id and not has_secret:
        return False, "Razorpay credentials are not configured."
    if has_id != has_secret:
        return False, "Razorpay key ID and key secret must both be configured."
    mode = get_razorpay_mode()
    if mode == "test" and not key_id.startswith("rzp_test_"):
        return False, "RAZORPAY_MODE=test requires a test key ID (rzp_test_*)."
    if mode == "live" and not key_id.startswith("rzp_live_"):
        return False, "RAZORPAY_MODE=live requires a live key ID (rzp_live_*)."
    return True, None


def has_live_or_test_credentials() -> bool:
    ok, _ = validate_razorpay_credentials_pairing()
    return ok


def _key_secret() -> bytes:
    s = get_settings()
    secret = s.razorpay_key_secret.strip()
    if secret and not secret.startswith("CHANGE_ME"):
        return secret.encode("utf-8")
    if s.is_strict_env:
        raise RuntimeError(f"RAZORPAY_KEY_SECRET must be set in {s.app_env}.")
    return b"rzp_test_dev_secret_campusline"


def _webhook_secret() -> bytes:
    s = get_settings()
    secret = s.razorpay_webhook_secret.strip()
    if secret and not secret.startswith("CHANGE_ME"):
        return secret.encode("utf-8")
    if s.is_strict_env:
        raise RuntimeError(f"RAZORPAY_WEBHOOK_SECRET must be set in {s.app_env}.")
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
    creds_ok, creds_reason = validate_razorpay_credentials_pairing()
    if creds_ok:
        payload = {
            "amount": amount_paise,
            "currency": currency.upper(),
            "receipt": receipt[:40],
            "notes": notes or {},
        }
        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.post(
                    f"{RAZORPAY_API_BASE}/orders",
                    auth=(s.razorpay_key_id.strip(), s.razorpay_key_secret.strip()),
                    json=payload,
                )
                resp.raise_for_status()
                data = resp.json()
        except httpx.HTTPError as exc:
            raise _handle_http_error(exc, "order creation") from None
        except ValueError:
            raise RazorpayProviderError("Payment provider returned an invalid response during order creation.", status_code=502) from None
        order_id = data.get("id") if isinstance(data, dict) else None
        if not isinstance(order_id, str) or not order_id.strip():
            raise RazorpayProviderError("Payment provider returned an incomplete order response.", status_code=502)
        return {
            "provider": "razorpay_test" if s.razorpay_key_id.startswith("rzp_test_") else "razorpay_live",
            "provider_order_id": order_id,
            "razorpay_key_id": s.razorpay_key_id.strip(),
            "is_mock": False,
        }

    if s.is_strict_env:
        raise RuntimeError(creds_reason or f"Razorpay credentials are not configured in {s.app_env}.")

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
    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.post(
                f"{RAZORPAY_API_BASE}/payment_links",
                auth=(s.razorpay_key_id.strip(), s.razorpay_key_secret.strip()),
                json=payload,
            )
            resp.raise_for_status()
            data = resp.json()
    except httpx.HTTPError as exc:
        raise _handle_http_error(exc, "payment link creation") from None
    except ValueError:
        raise RazorpayProviderError("Payment provider returned an invalid response during payment link creation.", status_code=502) from None
    link_id = data.get("id") if isinstance(data, dict) else None
    short_url = (data.get("short_url") or data.get("url")) if isinstance(data, dict) else None
    if not isinstance(link_id, str) or not link_id.strip() or not isinstance(short_url, str) or not short_url.strip():
        raise RazorpayProviderError("Payment provider returned an incomplete payment link response.", status_code=502)
    return {"id": link_id, "short_url": short_url, "status": data.get("status")}


def create_razorpay_refund(
    *,
    payment_id: str,
    amount_paise: int,
    notes: dict[str, str] | None = None,
) -> dict:
    """Issue a refund through Razorpay REST API when configured, or honest dev mock ID in local dev."""
    pid = (payment_id or "").strip()
    if not pid:
        raise ValueError("Refund unavailable: missing provider payment reference.")
    s = get_settings()
    if has_live_or_test_credentials() and not pid.startswith(("pay_test_", "pay_demo_")):
        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.post(
                    f"{RAZORPAY_API_BASE}/payments/{pid}/refund",
                    auth=(s.razorpay_key_id.strip(), s.razorpay_key_secret.strip()),
                    json={"amount": amount_paise, "notes": notes or {}},
                )
                resp.raise_for_status()
                data = resp.json()
        except httpx.HTTPError as exc:
            raise _handle_http_error(exc, "refund processing") from None
        except ValueError:
            raise RazorpayProviderError("Payment provider returned an invalid response during refund processing.", status_code=502) from None
        refund_id = data.get("id") if isinstance(data, dict) else None
        if not isinstance(refund_id, str) or not refund_id.strip():
            raise RazorpayProviderError("Payment provider returned an incomplete refund response.", status_code=502)
        return {"refund_id": refund_id, "status": data.get("status", "processed"), "is_mock": False}

    if s.is_strict_env:
        raise RuntimeError(f"Real Razorpay refund credentials required in {s.app_env}.")

    return {"refund_id": f"rfnd_mock_{uuid.uuid4().hex[:12]}", "status": "mock_processed", "is_mock": True}


def fetch_razorpay_order_payments(order_id: str) -> list[dict]:
    """Fetch payments recorded against a Razorpay order for server-side reconciliation."""
    oid = (order_id or "").strip()
    if not oid or not has_live_or_test_credentials() or oid.startswith("order_test_"):
        return []
    s = get_settings()
    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.get(
                f"{RAZORPAY_API_BASE}/orders/{oid}/payments",
                auth=(s.razorpay_key_id.strip(), s.razorpay_key_secret.strip()),
            )
            resp.raise_for_status()
            data = resp.json()
    except httpx.HTTPError as exc:
        raise _handle_http_error(exc, "payment reconciliation") from None
    except ValueError:
        raise RazorpayProviderError("Payment provider returned an invalid response during reconciliation.", status_code=502) from None
    items = data.get("items") if isinstance(data, dict) else None
    return items if isinstance(items, list) else []


def fetch_razorpay_payment_refunds(payment_id: str) -> list[dict]:
    """Fetch refunds already issued for a Razorpay payment (safe crash/timeout reconciliation)."""
    pid = (payment_id or "").strip()
    if not pid or not has_live_or_test_credentials() or pid.startswith(("pay_test_", "pay_demo_")):
        return []
    s = get_settings()
    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.get(
                f"{RAZORPAY_API_BASE}/payments/{pid}/refunds",
                auth=(s.razorpay_key_id.strip(), s.razorpay_key_secret.strip()),
            )
            resp.raise_for_status()
            data = resp.json()
    except httpx.HTTPError as exc:
        raise _handle_http_error(exc, "refund reconciliation") from None
    except ValueError:
        raise RazorpayProviderError("Payment provider returned an invalid response during refund reconciliation.", status_code=502) from None
    items = data.get("items") if isinstance(data, dict) else None
    return items if isinstance(items, list) else []


def compute_payment_signature(order_id: str, payment_id: str) -> str:
    msg = f"{order_id}|{payment_id}".encode()
    return hmac.new(_key_secret(), msg, hashlib.sha256).hexdigest()


def verify_payment_signature(order_id: str, payment_id: str, signature: str) -> bool:
    expected = compute_payment_signature(order_id, payment_id)
    return hmac.compare_digest(signature.strip(), expected)


def verify_webhook_signature(raw_body: bytes, signature: str) -> bool:
    expected = hmac.new(_webhook_secret(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(signature.strip(), expected)
