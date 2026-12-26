"""Lightweight sliding-window in-memory rate limiter for auth-sensitive endpoints.

Note: For multi-replica production deployments behind a load balancer, configure
upstream API-gateway rate limiting or Redis-backed counters.
"""

from __future__ import annotations

import time
from collections import defaultdict, deque
from threading import Lock

from fastapi import HTTPException, Request, status

from app.core.config import get_settings

_BUCKETS: dict[str, deque[float]] = defaultdict(deque)
_LOCK = Lock()


def clear_rate_limits() -> None:
    """Clear in-memory buckets (used in tests)."""
    with _LOCK:
        _BUCKETS.clear()


def enforce_rate_limit(request: Request, bucket_prefix: str, max_requests: int | None = None) -> None:
    settings = get_settings()
    if settings.app_env.strip().lower() == "test":
        return
    limit = max_requests if max_requests is not None else settings.auth_rate_limit_per_min
    if limit <= 0:
        return
    client_ip = request.client.host if request.client else "unknown"
    key = f"{bucket_prefix}:{client_ip}"
    now = time.monotonic()
    cutoff = now - 60.0
    with _LOCK:
        dq = _BUCKETS[key]
        while dq and dq[0] <= cutoff:
            dq.popleft()
        if len(dq) >= limit:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many requests. Please wait a minute and try again.",
            )
        dq.append(now)
