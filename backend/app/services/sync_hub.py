"""Lightweight post-commit cross-portal invalidation hub over WebSockets.

Only sends minimal invalidation hints (`type`, `domains`, optional IDs) — NEVER sensitive
data payloads. Clients always re-fetch through their own authenticated, RLS-enforced REST APIs.
"""

from __future__ import annotations

import asyncio
import json
import threading
from collections.abc import Iterable
from dataclasses import dataclass
from uuid import UUID

from fastapi import WebSocket


@dataclass(eq=False)
class _Subscriber:
    ws: WebSocket
    college_id: str | None
    user_id: str
    session_id: str | None
    loop: asyncio.AbstractEventLoop


class SyncHub:
    """Thread-safe in-process pub/sub keyed by college, user, and session."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subs: set[_Subscriber] = set()

    def subscribe(
        self,
        ws: WebSocket,
        *,
        college_id: UUID | None,
        user_id: UUID,
        session_id: UUID | None = None,
    ) -> _Subscriber:
        loop = asyncio.get_running_loop()
        sub = _Subscriber(
            ws=ws,
            college_id=str(college_id) if college_id is not None else None,
            user_id=str(user_id),
            session_id=str(session_id) if session_id is not None else None,
            loop=loop,
        )
        with self._lock:
            self._subs.add(sub)
        return sub

    def disconnect_session(self, session_id: UUID | str, *, code: int = 4401) -> None:
        sid_str = str(session_id)
        with self._lock:
            targets = [s for s in self._subs if s.session_id == sid_str]
        for sub in targets:
            self.unsubscribe(sub)
            try:
                sub.loop.call_soon_threadsafe(asyncio.create_task, self._safe_close(sub, code))
            except RuntimeError:
                pass

    def disconnect_user(self, user_id: UUID | str, *, code: int = 4401) -> None:
        uid_str = str(user_id)
        with self._lock:
            targets = [s for s in self._subs if s.user_id == uid_str]
        for sub in targets:
            self.unsubscribe(sub)
            try:
                sub.loop.call_soon_threadsafe(asyncio.create_task, self._safe_close(sub, code))
            except RuntimeError:
                pass

    async def _safe_close(self, sub: _Subscriber, code: int) -> None:
        try:
            await sub.ws.close(code=code)
        except (RuntimeError, OSError):
            pass

    def unsubscribe(self, sub: _Subscriber) -> None:
        with self._lock:
            self._subs.discard(sub)

    def publish(
        self,
        *,
        college_id: UUID | None,
        domains: Iterable[str],
        user_ids: Iterable[UUID] | None = None,
        club_id: UUID | None = None,
        event_id: UUID | None = None,
    ) -> None:
        domain_list = sorted({d for d in domains if d})
        if not domain_list:
            return
        cid_str = str(college_id) if college_id is not None else None
        target_users = {str(u) for u in user_ids} if user_ids is not None else None
        payload = json.dumps(
            {
                "type": "sync",
                "domains": domain_list,
                "club_id": str(club_id) if club_id is not None else None,
                "event_id": str(event_id) if event_id is not None else None,
            }
        )
        with self._lock:
            snapshot = list(self._subs)
        for sub in snapshot:
            if target_users is not None:
                if sub.user_id not in target_users:
                    continue
            elif cid_str is not None and sub.college_id != cid_str:
                continue
            try:
                sub.loop.call_soon_threadsafe(asyncio.create_task, self._safe_send(sub, payload))
            except RuntimeError:
                self.unsubscribe(sub)

    async def _safe_send(self, sub: _Subscriber, payload: str) -> None:
        try:
            await sub.ws.send_text(payload)
        except (RuntimeError, OSError):
            self.unsubscribe(sub)


sync_hub = SyncHub()


def emit_sync(
    *,
    college_id: UUID | None,
    domains: Iterable[str],
    user_ids: Iterable[UUID] | None = None,
    club_id: UUID | None = None,
    event_id: UUID | None = None,
) -> None:
    """Best-effort post-commit invalidation signal (safe in sync routes and tests)."""
    try:
        sync_hub.publish(
            college_id=college_id,
            domains=domains,
            user_ids=user_ids,
            club_id=club_id,
            event_id=event_id,
        )
    except RuntimeError:
        # Never fail a committed HTTP transaction due to best-effort notification fan-out.
        return
