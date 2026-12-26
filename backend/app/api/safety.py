"""College-scoped directory (for reporting/lookup), account reports, and in-app notifications."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, require_active_user
from app.core.database import get_db
from app.models.stage1 import Notification, Report, User
from app.models.stage4 import NotificationPreference
from app.schemas.stage1 import AccountReportRequest
from app.services.audit import notify_all_founders, write_audit

router = APIRouter(tags=["safety"])


class NotificationPreferencesUpdate(BaseModel):
    in_app_enabled: bool = True
    email_enabled: bool = True
    event_reminders_enabled: bool = True
    club_updates_enabled: bool = True
    forum_mentions_enabled: bool = True


@router.get("/directory")
def search_college_directory(
    q: str = Query(default="", max_length=120),
    user: User = Depends(require_active_user),
    db: Session = Depends(get_db),
):
    """Search active users strictly within the caller's own college (enforced by API + RLS)."""
    if user.role == "founder":
        raise HTTPException(status_code=400, detail="Use /founder/users for cross-college search")

    query = db.query(User).filter(
        User.college_id == user.college_id,
        User.role != "founder",
        User.status == "active",
    )
    if q.strip():
        pattern = f"%{q.strip()}%"
        query = query.filter((User.name.ilike(pattern)) | (User.email.ilike(pattern)))

    rows = query.order_by(User.name.asc()).limit(50).all()
    return [
        {
            "id": str(u.id),
            "name": u.name,
            "role": u.role,
            "email": u.email,
        }
        for u in rows
    ]


@router.post("/reports", status_code=status.HTTP_201_CREATED)
def report_account(
    body: AccountReportRequest,
    user: User = Depends(require_active_user),
    db: Session = Depends(get_db),
):
    """Report an account suspected of not belonging to the college; alerts all founders."""
    if user.role == "founder":
        raise HTTPException(status_code=400, detail="Founders can disable accounts directly")

    if body.target_user_id == user.id:
        raise HTTPException(status_code=400, detail="You cannot report your own account")

    target = (
        db.query(User)
        .filter(User.id == body.target_user_id, User.college_id == user.college_id, User.role != "founder")
        .first()
    )
    if target is None:
        raise HTTPException(status_code=404, detail="Target user not found in your college")

    report = Report(
        college_id=user.college_id,
        reporter_user_id=user.id,
        target_type="user",
        target_id=target.id,
        reason=body.reason.strip(),
        details=body.details.strip() if body.details else None,
        status="open",
    )
    db.add(report)
    db.flush()

    write_audit(
        db,
        action="report.account_created",
        entity_type="report",
        entity_id=report.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"target_user_id": str(target.id), "reason": report.reason},
    )
    notify_all_founders(
        db,
        college_id=user.college_id,
        category="account_report",
        title="Account Reported for Verification",
        body=f"{target.name} ({target.email}) was reported: {report.reason}",
        data={"report_id": str(report.id), "target_user_id": str(target.id)},
    )
    db.commit()
    return {"id": str(report.id), "status": report.status, "message": "Report submitted to founders."}


@router.get("/notifications")
def list_my_notifications(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(Notification)
        .filter(Notification.user_id == user.id)
        .order_by(Notification.created_at.desc())
        .limit(50)
        .all()
    )
    return [
        {
            "id": str(n.id),
            "category": n.category,
            "title": n.title,
            "body": n.body,
            "data": n.data_json,
            "read_at": n.read_at.isoformat() if n.read_at else None,
            "created_at": n.created_at.isoformat(),
        }
        for n in rows
    ]


@router.post("/notifications/{notification_id}/read")
def mark_notification_read(
    notification_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    note = (
        db.query(Notification)
        .filter(Notification.id == notification_id, Notification.user_id == user.id)
        .first()
    )
    if note is None:
        raise HTTPException(status_code=404, detail="Notification not found")
    note.read_at = datetime.now(UTC)
    db.commit()
    return {"id": str(note.id), "read_at": note.read_at.isoformat()}


@router.post("/notifications/read-all")
def mark_all_notifications_read(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    now = datetime.now(UTC)
    updated = (
        db.query(Notification)
        .filter(Notification.user_id == user.id, Notification.read_at.is_(None))
        .update({"read_at": now})
    )
    db.commit()
    return {"marked_read": updated}


@router.get("/notifications/preferences")
def get_notification_preferences(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    pref = db.query(NotificationPreference).filter(NotificationPreference.user_id == user.id).first()
    if pref is None:
        return {
            "in_app_enabled": True,
            "email_enabled": True,
            "event_reminders_enabled": True,
            "club_updates_enabled": True,
            "forum_mentions_enabled": True,
        }
    return {
        "in_app_enabled": pref.in_app_enabled,
        "email_enabled": pref.email_enabled,
        "event_reminders_enabled": pref.event_reminders_enabled,
        "club_updates_enabled": pref.club_updates_enabled,
        "forum_mentions_enabled": pref.forum_mentions_enabled,
    }


@router.put("/notifications/preferences")
def update_notification_preferences(
    body: NotificationPreferencesUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    pref = db.query(NotificationPreference).filter(NotificationPreference.user_id == user.id).first()
    if pref is None:
        pref = NotificationPreference(user_id=user.id, college_id=user.college_id)
        db.add(pref)
    pref.in_app_enabled = body.in_app_enabled
    pref.email_enabled = body.email_enabled
    pref.event_reminders_enabled = body.event_reminders_enabled
    pref.club_updates_enabled = body.club_updates_enabled
    pref.forum_mentions_enabled = body.forum_mentions_enabled
    db.commit()
    return {
        "in_app_enabled": pref.in_app_enabled,
        "email_enabled": pref.email_enabled,
        "event_reminders_enabled": pref.event_reminders_enabled,
        "club_updates_enabled": pref.club_updates_enabled,
        "forum_mentions_enabled": pref.forum_mentions_enabled,
    }
