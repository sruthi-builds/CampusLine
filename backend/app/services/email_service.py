"""Email delivery service with local file outbox (dev), SMTP, and Resend HTTPS adapter."""

from __future__ import annotations

import json
import logging
import smtplib
import ssl
import urllib.error
import urllib.request
import uuid
from datetime import UTC, datetime
from email.message import EmailMessage

from app.core.config import get_settings

logger = logging.getLogger(__name__)


class EmailDeliveryError(RuntimeError):
    """Raised when an email provider fails to deliver a message."""


def _send_via_resend(
    *,
    api_key: str,
    from_email: str,
    to_email: str,
    subject: str,
    body_text: str,
    body_html: str | None,
) -> dict:
    payload: dict[str, object] = {
        "from": from_email,
        "to": [to_email],
        "subject": subject,
        "text": body_text,
    }
    if body_html:
        payload["html"] = body_html

    req = urllib.request.Request(
        "https://api.resend.com/emails",
        data=json.dumps(payload).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "CampusLine-API/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            status_code = getattr(resp, "status", 200)
            resp_body = resp.read().decode("utf-8", errors="replace")
            parsed = json.loads(resp_body) if resp_body.strip() else {}
            return {
                "backend": "resend",
                "status": status_code,
                "message_id": parsed.get("id") if isinstance(parsed, dict) else None,
            }
    except urllib.error.HTTPError as exc:
        logger.warning("Resend API delivery failed with HTTP status %s", exc.code)
        raise EmailDeliveryError(f"Resend HTTP {exc.code}") from None
    except (urllib.error.URLError, OSError, TimeoutError) as exc:
        logger.warning("Resend API network error (%s)", type(exc).__name__)
        raise EmailDeliveryError(f"Resend network error: {type(exc).__name__}") from None


def send_email(
    *,
    to_email: str,
    subject: str,
    body_text: str,
    body_html: str | None = None,
    action_url: str | None = None,
) -> dict:
    settings = get_settings()
    timestamp = datetime.now(UTC).isoformat()
    backend = settings.email_backend.strip().lower() or "local_file"

    if backend == "resend":
        api_key = settings.resend_api_key.strip()
        if not api_key or api_key.startswith("CHANGE_ME"):
            logger.error("EMAIL_BACKEND=resend configured without RESEND_API_KEY")
            raise EmailDeliveryError("RESEND_API_KEY is not configured")
        res = _send_via_resend(
            api_key=api_key,
            from_email=settings.email_from,
            to_email=to_email,
            subject=subject,
            body_text=body_text,
            body_html=body_html,
        )
        res["sent_at"] = timestamp
        return res

    if backend == "smtp":
        if not settings.smtp_host.strip():
            logger.error("EMAIL_BACKEND=smtp configured without SMTP_HOST")
            raise EmailDeliveryError("SMTP_HOST is not configured")
        msg = EmailMessage()
        msg["From"] = settings.email_from
        msg["To"] = to_email
        msg["Subject"] = subject
        msg.set_content(body_text)
        if body_html:
            msg.add_alternative(body_html, subtype="html")

        tls_ctx = ssl.create_default_context()
        if settings.smtp_use_tls and settings.smtp_port == 465:
            with smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port, timeout=15, context=tls_ctx) as server:
                if settings.smtp_user:
                    server.login(settings.smtp_user, settings.smtp_password)
                server.send_message(msg)
        else:
            with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as server:
                if settings.smtp_use_tls:
                    server.starttls(context=tls_ctx)
                if settings.smtp_user:
                    server.login(settings.smtp_user, settings.smtp_password)
                server.send_message(msg)
        return {"backend": "smtp", "sent_at": timestamp}

    if settings.is_strict_env:
        logger.warning("EMAIL_BACKEND=local_file active in %s; emails are written locally only", settings.app_env)

    # Zero-credential local development outbox: writes JSON file so tests & devs can inspect links.
    outbox = settings.mail_outbox_path
    filename = f"{datetime.now(UTC).strftime('%Y%m%dT%H%M%SZ')}_{uuid.uuid4().hex[:8]}.json"
    record = {
        "backend": "local_file",
        "from": settings.email_from,
        "to": to_email,
        "subject": subject,
        "body_text": body_text,
        "body_html": body_html,
        "action_url": action_url,
        "sent_at": timestamp,
    }
    (outbox / filename).write_text(json.dumps(record, indent=2), encoding="utf-8")
    return {"backend": "local_file", "file": filename, "to": to_email, "sent_at": timestamp}
