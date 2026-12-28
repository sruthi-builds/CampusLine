"""Audit logging, notifications, and post-commit cross-portal sync invalidation hooks."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import event
from sqlalchemy.orm import Session

from app.core.database import temporary_system_rls_context
from app.models.stage1 import AuditLog, Notification, User
from app.services.sync_hub import emit_sync

_ACTION_DOMAINS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("event.scanner_", ("events", "responsibilities", "notifications")),
    ("event.", ("events", "wallet")),
    ("fest.", ("events", "wallet")),
    ("payment.", ("events", "wallet", "notifications")),
    ("club.role_", ("clubs", "appointments", "responsibilities", "forums")),
    ("club.team_", ("clubs", "responsibilities", "forums")),
    ("club.", ("clubs", "responsibilities", "forums")),
    ("vertical.", ("clubs", "responsibilities", "forums")),
    ("college_admin.", ("appointments", "responsibilities", "clubs")),
    ("forum.", ("forums",)),
    ("dm.", ("dm",)),
    ("user.block", ("dm",)),
    ("user.disabled", ("appointments", "responsibilities", "clubs", "forums")),
    ("user.restored", ("appointments", "responsibilities", "clubs")),
)


def _domains_for_action(action: str) -> tuple[str, ...]:
    low = (action or "").lower()
    for prefix, domains in _ACTION_DOMAINS:
        if low.startswith(prefix):
            return domains
    return ()


def _queue_sync(
    db: Session,
    *,
    college_id: UUID | None,
    domains: tuple[str, ...],
    user_id: UUID | None = None,
) -> None:
    if not domains:
        return
    q: list[tuple[UUID | None, tuple[str, ...], UUID | None]] = db.info.setdefault("_sync_queue", [])
    q.append((college_id, domains, user_id))


@event.listens_for(Session, "after_commit")
def _flush_sync_after_commit(session: Session) -> None:
    queued = session.info.pop("_sync_queue", None)
    if not queued:
        return
    # Coalesce per (college_id, user_id) to avoid duplicate WebSocket frames
    merged: dict[tuple[UUID | None, UUID | None], set[str]] = {}
    for college_id, domains, user_id in queued:
        key = (college_id, user_id)
        merged.setdefault(key, set()).update(domains)
    for (college_id, user_id), domain_set in merged.items():
        emit_sync(
            college_id=college_id,
            domains=domain_set,
            user_ids=(user_id,) if user_id is not None else None,
        )


@event.listens_for(Session, "after_rollback")
def _clear_sync_after_rollback(session: Session) -> None:
    session.info.pop("_sync_queue", None)


def write_audit(
    db: Session,
    *,
    action: str,
    entity_type: str,
    entity_id: str | UUID | None = None,
    actor_user_id: UUID | None = None,
    college_id: UUID | None = None,
    metadata: dict | None = None,
) -> AuditLog:
    entry = AuditLog(
        action=action,
        entity_type=entity_type,
        entity_id=str(entity_id) if entity_id is not None else None,
        actor_user_id=actor_user_id,
        college_id=college_id,
        metadata_json=metadata or {},
    )
    db.add(entry)
    domains = _domains_for_action(action)
    if domains:
        _queue_sync(db, college_id=college_id, domains=domains)
    return entry


def notify_user(
    db: Session,
    *,
    user_id: UUID,
    college_id: UUID | None,
    category: str,
    title: str,
    body: str,
    data: dict | None = None,
) -> Notification:
    note = Notification(
        user_id=user_id,
        college_id=college_id,
        category=category,
        title=title,
        body=body,
        data_json=data or {},
    )
    db.add(note)
    _queue_sync(db, college_id=college_id, domains=("notifications",), user_id=user_id)
    return note


def notify_all_founders(
    db: Session,
    *,
    college_id: UUID | None,
    category: str,
    title: str,
    body: str,
    data: dict | None = None,
) -> int:
    """Create notifications for all active founders using a strictly scoped system RLS context.

    Active founders have `college_id = NULL`, so a college-scoped caller cannot read them
    under FORCE ROW LEVEL SECURITY. We elevate ONLY for the founder ID lookup and flushed
    notification inserts, then immediately restore the caller's exact RLS context.
    """
    with temporary_system_rls_context(db):
        founder_ids = [
            row[0]
            for row in db.query(User.id)
            .filter(User.role == "founder", User.status == "active")
            .all()
        ]
        for founder_id in founder_ids:
            notify_user(
                db,
                user_id=founder_id,
                college_id=college_id,
                category=category,
                title=title,
                body=body,
                data=data,
            )
        if founder_ids:
            db.flush()
    return len(founder_ids)
