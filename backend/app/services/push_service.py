"""Expo Push Notification dispatch helper (gracefully skips when unconfigured)."""

from __future__ import annotations

import httpx

from app.core.config import get_settings

EXPO_PUSH_ENDPOINT = "https://exp.host/--/api/v2/push/send"


def dispatch_expo_push(tokens: list[str], *, title: str, body: str, data: dict | None = None) -> dict:
    """Send push notifications via Expo Push API. Never fakes delivery if tokens/creds are absent."""
    valid_tokens = [t for t in tokens if t and t.startswith(("ExponentPushToken[", "ExpoPushToken["))]
    if not valid_tokens:
        return {"sent": 0, "skipped": len(tokens), "reason": "no_expo_push_tokens"}

    settings = get_settings()
    if settings.app_env.strip().lower() == "test":
        return {"sent": 0, "skipped": len(valid_tokens), "reason": "skipped_in_test_env"}

    headers = {"Accept": "application/json", "Content-Type": "application/json"}
    if settings.expo_push_access_token.strip():
        headers["Authorization"] = f"Bearer {settings.expo_push_access_token.strip()}"

    messages = [
        {"to": tok, "sound": "default", "title": title[:120], "body": body[:240], "data": data or {}}
        for tok in valid_tokens[:100]
    ]
    try:
        with httpx.Client(timeout=10.0) as client:
            resp = client.post(EXPO_PUSH_ENDPOINT, headers=headers, json=messages)
            resp.raise_for_status()
            return {"sent": len(messages), "skipped": len(tokens) - len(valid_tokens), "status": resp.status_code}
    except (httpx.HTTPError, OSError) as exc:
        return {"sent": 0, "skipped": len(valid_tokens), "error": type(exc).__name__}
