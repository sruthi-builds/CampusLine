"""Audit logging and notification helpers."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.orm import Session

from app.core.database import temporary_system_rls_context
from app.models.stage1 import AuditLog, Notification, User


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
