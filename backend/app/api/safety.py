"""College-scoped directory (for reporting/lookup), account reports, and in-app notifications."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, require_active_user
from app.core.database import get_db
from app.models.stage1 import Notification, Report, User
from app.models.stage4 import (
    ChatMessage,
    DmThread,
    Forum,
    ForumMember,
    NotificationPreference,
    PushToken,
)
from app.schemas.stage1 import AccountReportRequest
from app.services.audit import notify_all_founders, write_audit
from app.services.club_authz import get_active_roles

router = APIRouter(tags=["safety"])


class PushTokenRequest(BaseModel):
    token: str = Field(min_length=10, max_length=255)
    platform: str = Field(default="android", pattern="^(android|ios|web)$")


class MessageReportRequest(BaseModel):
    message_id: UUID
    reason: str = Field(min_length=3, max_length=120)
    details: str | None = Field(default=None, max_length=1000)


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


@router.post("/reports/message", status_code=status.HTTP_201_CREATED)
def report_message(
    body: MessageReportRequest,
    user: User = Depends(require_active_user),
    db: Session = Depends(get_db),
):
    """Report a specific forum or DM message, snapshotting its content for founder review.

    Founders NEVER gain access to unreported private messages — only the snapshot captured here.
    """
    if user.role == "founder" or user.college_id is None:
        raise HTTPException(status_code=400, detail="Only college members can report messages.")

    msg = (
        db.query(ChatMessage)
        .filter(ChatMessage.id == body.message_id, ChatMessage.college_id == user.college_id)
        .first()
    )
    if msg is None:
        raise HTTPException(status_code=404, detail="Message not found in your college.")

    # Verify caller actually has access to the forum or DM thread containing this message.
    target_type = "forum_message" if msg.forum_id else "chat_message"
    if msg.forum_id is not None:
        forum = db.query(Forum).filter(Forum.id == msg.forum_id, Forum.college_id == user.college_id).first()
        if forum is None:
            raise HTTPException(status_code=404, detail="Forum not found.")
        if forum.visibility != "public":
            is_member = (
                db.query(ForumMember.user_id)
                .filter(
                    ForumMember.forum_id == forum.id,
                    ForumMember.user_id == user.id,
                    ForumMember.college_id == user.college_id,
                )
                .first()
                is not None
            )
            roles = get_active_roles(db, forum.club_id, forum.college_id, user.id, user_role=user.role)
            if not is_member and not (roles & {"faculty_coordinator", "student_coordinator"}):
                raise HTTPException(status_code=404, detail="Message not found.")
    elif msg.dm_thread_id is not None:
        thread = (
            db.query(DmThread)
            .filter(DmThread.id == msg.dm_thread_id, DmThread.college_id == user.college_id)
            .first()
        )
        if thread is None or user.id not in (thread.user_low_id, thread.user_high_id):
            raise HTTPException(status_code=404, detail="Message not found.")

    if msg.sender_user_id == user.id:
        raise HTTPException(status_code=400, detail="You cannot report your own message.")

    sender = db.query(User).filter(User.id == msg.sender_user_id).first()
    snapshot = {
        "message_id": str(msg.id),
        "sender_user_id": str(msg.sender_user_id),
        "sender_name": sender.name if sender else "Unknown",
        "body": msg.body,
        "forum_id": str(msg.forum_id) if msg.forum_id else None,
        "dm_thread_id": str(msg.dm_thread_id) if msg.dm_thread_id else None,
        "created_at": msg.created_at.isoformat(),
    }
    report = Report(
        college_id=user.college_id,
        reporter_user_id=user.id,
        target_type=target_type,
        target_id=msg.id,
        reason=body.reason.strip(),
        details=body.details.strip() if body.details else None,
        reported_message_snapshot=snapshot,
        status="open",
    )
    db.add(report)
    db.flush()

    write_audit(
        db,
        action="report.message_created",
        entity_type="report",
        entity_id=report.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"target_type": target_type, "message_id": str(msg.id), "reason": report.reason},
    )
    notify_all_founders(
        db,
        college_id=user.college_id,
        category="message_report",
        title="Message Reported for Review",
        body=f"A {target_type.replace('_', ' ')} was reported: {report.reason}",
        data={"report_id": str(report.id), "target_type": target_type},
    )
    db.commit()
    return {"id": str(report.id), "status": report.status, "message": "Message reported with snapshot to founders."}


@router.get("/notifications")
def list_my_notifications(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    unread_only: bool = Query(default=False),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = db.query(Notification).filter(Notification.user_id == user.id)
    if unread_only:
        q = q.filter(Notification.read_at.is_(None))
    rows = q.order_by(Notification.created_at.desc()).offset(offset).limit(limit).all()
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


@router.get("/notifications/unread-count")
def get_unread_notification_count(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    count = (
        db.query(Notification.id)
        .filter(Notification.user_id == user.id, Notification.read_at.is_(None))
        .count()
    )
    return {"unread_count": count}


@router.post("/notifications/{notification_id}/read")
def mark_notification_read(
    notification_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    note = (
        db.query(Notification)
        .filter(Notification.id == notification_id, Notification.user_id == user.id)
        .with_for_update()
        .first()
    )
    if note is None:
        raise HTTPException(status_code=404, detail="Notification not found")
    if note.read_at is None:
        note.read_at = datetime.now(UTC)
        db.commit()
    unread_count = (
        db.query(Notification.id)
        .filter(Notification.user_id == user.id, Notification.read_at.is_(None))
        .count()
    )
    return {
        "id": str(note.id),
        "read_at": note.read_at.isoformat(),
        "unread_count": unread_count,
    }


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
    return {"marked_read": updated, "unread_count": 0}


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


@router.post("/notifications/push-token", status_code=status.HTTP_201_CREATED)
def register_push_token(
    body: PushTokenRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    tok = body.token.strip()
    existing = db.query(PushToken).filter(PushToken.token == tok).first()
    if existing is not None:
        existing.user_id = user.id
        existing.college_id = user.college_id
        existing.platform = body.platform
        existing.is_active = True
    else:
        db.add(PushToken(college_id=user.college_id, user_id=user.id, token=tok, platform=body.platform, is_active=True))
    db.commit()
    return {"registered": True, "platform": body.platform}


@router.delete("/notifications/push-token")
def deactivate_push_token(
    token: str = Query(..., min_length=10, max_length=255),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    db.query(PushToken).filter(PushToken.user_id == user.id, PushToken.token == token.strip()).update({"is_active": False})
    db.commit()
    return {"registered": False}
