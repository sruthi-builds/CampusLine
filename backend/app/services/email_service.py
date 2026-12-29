"""Email delivery service with local file outbox (dev) and SMTP adapter (staging/prod)."""

from __future__ import annotations

import json
import smtplib
import ssl
import uuid
from datetime import UTC, datetime
from email.message import EmailMessage

from app.core.config import get_settings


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

    if settings.email_backend == "smtp" and settings.smtp_host:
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
        return {"backend": "smtp", "to": to_email, "sent_at": timestamp}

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
