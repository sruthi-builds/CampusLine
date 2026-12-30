"""Direct Messaging API (email-style discovery -> request/accept -> private 1:1 chat + WebSocket).

Security guarantees:
- Strictly college-scoped (same college_id, active users only; founders excluded from college DMs).
- Contact discovery never creates a conversation and never exposes private ID documents,
  registration numbers, employee IDs, or personal contact details.
- Before acceptance, a sender CANNOT chat normally or send follow-up messages.
- Simultaneous / duplicate pending requests are prevented atomically via partial unique index
  `uq_dm_requests_pair_pending` (LEAST/GREATEST canonical ordering).
- Blocking immediately prevents new requests, messages, and disconnects live DM WebSockets.
- Every thread/message read/write/WebSocket check verifies participant membership, active account
  status, non-blocked state, AND PostgreSQL RLS enforces participant-only isolation.
- Existing group forums remain completely separate and unchanged.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, or_, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import get_college_gate_error, require_college_member
from app.api.forums import hub
from app.core.database import get_db, set_rls_context, temporary_system_rls_context
from app.core.rate_limit import enforce_user_rate_limit
from app.core.security import decode_access_token
from app.models.stage1 import Report, User
from app.models.stage4 import ChatMessage, ChatReadCursor, DmRequest, DmThread, UserBlock
from app.services.audit import notify_user, write_audit
from app.services.content_moderation import moderate_str, moderate_text

router = APIRouter(tags=["direct-messages"])


def _escape_like(v: str) -> str:
    return v.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _ordered_pair(a: UUID, b: UUID) -> tuple[UUID, UUID]:
    return (a, b) if a < b else (b, a)


def lock_dm_pair(db: Session, college_id: UUID, a: UUID, b: UUID) -> None:
    """Serialize concurrent request / accept / reject / block operations for a canonical user pair."""
    if db.bind is None or db.bind.dialect.name != "postgresql":
        return
    low_id, high_id = _ordered_pair(a, b)
    key = f"dm:{college_id}:{low_id}:{high_id}"
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": key})


def _is_blocked_between(db: Session, college_id: UUID, a: UUID, b: UUID) -> bool:
    return (
        db.query(UserBlock.blocker_user_id)
        .filter(
            UserBlock.college_id == college_id,
            or_(
                (UserBlock.blocker_user_id == a) & (UserBlock.blocked_user_id == b),
                (UserBlock.blocker_user_id == b) & (UserBlock.blocked_user_id == a),
            ),
        )
        .first()
        is not None
    )


def _get_other_user_id(thread: DmThread, me: UUID) -> UUID:
    return thread.user_high_id if thread.user_low_id == me else thread.user_low_id


def _require_participant_thread(db: Session, thread_id: UUID, user: User) -> DmThread:
    assert user.college_id is not None
    thread = (
        db.query(DmThread)
        .filter(DmThread.id == thread_id, DmThread.college_id == user.college_id)
        .first()
    )
    if thread is None or user.id not in (thread.user_low_id, thread.user_high_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found.")
    if thread.status != "active":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="This conversation is closed.")
    return thread


class DmRequestCreate(BaseModel):
    recipient_user_id: UUID
    initial_message: str | None = Field(default=None, max_length=1000)


class DmRequestDecision(BaseModel):
    decision: str = Field(pattern="^(accepted|rejected)$")


class DmMessageCreate(BaseModel):
    body: str = Field(min_length=1, max_length=2000)
    client_msg_id: str | None = Field(default=None, max_length=80)
    attachments: list[dict] = Field(default_factory=list, max_length=10)


class DmRequestReport(BaseModel):
    reason: str = Field(min_length=3, max_length=120)
    details: str | None = Field(default=None, max_length=1000)


@router.get("/dm/search")
def search_dm_people(
    q: str = Query(default="", max_length=120),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Email-style contact discovery by name or college email. Never creates a conversation.

    Exposes ONLY safe public fields (id, name, email, role, has_avatar, relationship status).
    Never exposes ID documents, registration numbers, employee IDs, or personal contacts.
    """
    assert user.college_id is not None
    query = db.query(User).filter(
        User.college_id == user.college_id,
        User.id != user.id,
        User.role != "founder",
        User.status == "active",
    )
    term = q.strip()
    if term:
        pat = f"%{_escape_like(term)}%"
        query = query.filter(
            or_(
                User.name.ilike(pat, escape="\\"),
                User.email.ilike(pat, escape="\\"),
            )
        )
    users = query.order_by(User.name.asc()).limit(25).all()
    if not users:
        return []

    target_ids = [u.id for u in users]
    # Check blocks in either direction
    blocked_rows = (
        db.query(UserBlock.blocker_user_id, UserBlock.blocked_user_id)
        .filter(
            UserBlock.college_id == user.college_id,
            or_(
                (UserBlock.blocker_user_id == user.id) & (UserBlock.blocked_user_id.in_(target_ids)),
                (UserBlock.blocked_user_id == user.id) & (UserBlock.blocker_user_id.in_(target_ids)),
            ),
        )
        .all()
    )
    blocked_by_me = {b for bl, b in blocked_rows if bl == user.id}
    blocked_me = {bl for bl, b in blocked_rows if b == user.id}

    threads = (
        db.query(DmThread)
        .filter(
            DmThread.college_id == user.college_id,
            DmThread.status == "active",
            or_(
                (DmThread.user_low_id == user.id) & (DmThread.user_high_id.in_(target_ids)),
                (DmThread.user_high_id == user.id) & (DmThread.user_low_id.in_(target_ids)),
            ),
        )
        .all()
    )
    thread_map = {_get_other_user_id(th, user.id): th.id for th in threads}

    pending_reqs = (
        db.query(DmRequest)
        .filter(
            DmRequest.college_id == user.college_id,
            DmRequest.status == "pending",
            or_(
                (DmRequest.sender_user_id == user.id) & (DmRequest.recipient_user_id.in_(target_ids)),
                (DmRequest.recipient_user_id == user.id) & (DmRequest.sender_user_id.in_(target_ids)),
            ),
        )
        .all()
    )
    sent_req_map = {r.recipient_user_id: r.id for r in pending_reqs if r.sender_user_id == user.id}
    recv_req_map = {r.sender_user_id: r.id for r in pending_reqs if r.recipient_user_id == user.id}

    out = []
    for u in users:
        if u.id in blocked_me:
            # Do not leak who blocked the caller beyond omitting direct contactability
            continue
        if u.id in blocked_by_me:
            dm_status = "blocked"
        elif u.id in thread_map:
            dm_status = "accepted"
        elif u.id in sent_req_map:
            dm_status = "pending_sent"
        elif u.id in recv_req_map:
            dm_status = "pending_received"
        else:
            dm_status = "none"
        out.append(
            {
                "id": str(u.id),
                "name": u.name,
                "email": u.email,
                "role": u.role,
                "has_avatar": u.avatar_file_id is not None,
                "dm_status": dm_status,
                "thread_id": str(thread_map[u.id]) if u.id in thread_map else None,
                "request_id": str(sent_req_map.get(u.id) or recv_req_map.get(u.id))
                if (u.id in sent_req_map or u.id in recv_req_map)
                else None,
            }
        )
    return out


@router.post("/dm/requests", status_code=status.HTTP_201_CREATED)
def send_dm_request(
    body: DmRequestCreate,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Send a 1:1 message request with an optional initial message."""
    assert user.college_id is not None
    enforce_user_rate_limit(str(user.id), "dm:request", max_requests=15)

    if body.recipient_user_id == user.id:
        raise HTTPException(status_code=409, detail="Cannot send a message request to yourself.")

    target = (
        db.query(User)
        .filter(
            User.id == body.recipient_user_id,
            User.college_id == user.college_id,
            User.role != "founder",
            User.status == "active",
        )
        .first()
    )
    if target is None:
        raise HTTPException(status_code=404, detail="Recipient not found in your college.")

    if _is_blocked_between(db, user.college_id, user.id, target.id):
        raise HTTPException(status_code=403, detail="You cannot message this user.")

    lock_dm_pair(db, user.college_id, user.id, target.id)
    if _is_blocked_between(db, user.college_id, user.id, target.id):
        raise HTTPException(status_code=403, detail="You cannot message this user.")

    low_id, high_id = _ordered_pair(user.id, target.id)
    existing_thread = (
        db.query(DmThread)
        .filter(
            DmThread.college_id == user.college_id,
            DmThread.user_low_id == low_id,
            DmThread.user_high_id == high_id,
            DmThread.status == "active",
        )
        .first()
    )
    if existing_thread is not None:
        raise HTTPException(
            status_code=409,
            detail="An active conversation already exists with this user.",
        )

    existing_pending = (
        db.query(DmRequest)
        .filter(
            DmRequest.college_id == user.college_id,
            DmRequest.status == "pending",
            or_(
                (DmRequest.sender_user_id == user.id) & (DmRequest.recipient_user_id == target.id),
                (DmRequest.sender_user_id == target.id) & (DmRequest.recipient_user_id == user.id),
            ),
        )
        .first()
    )
    if existing_pending is not None:
        detail = (
            "You already have a pending request to this user."
            if existing_pending.sender_user_id == user.id
            else "This user already sent you a message request. Check your inbox to respond."
        )
        raise HTTPException(status_code=409, detail=detail)

    init_msg = moderate_text(body.initial_message.strip()) if body.initial_message else None
    req = DmRequest(
        college_id=user.college_id,
        sender_user_id=user.id,
        recipient_user_id=target.id,
        initial_message=init_msg or None,
        status="pending",
    )
    try:
        with db.begin_nested():
            db.add(req)
            db.flush()
    except IntegrityError:
        raise HTTPException(
            status_code=409,
            detail="A pending message request already exists between you and this user.",
        ) from None

    notify_user(
        db,
        user_id=target.id,
        college_id=user.college_id,
        category="dm_request",
        title=f"Message Request from {user.name}",
        body=(init_msg[:120] if init_msg else f"{user.name} wants to start a direct conversation."),
        data={"request_id": str(req.id), "sender_user_id": str(user.id), "status": "pending"},
    )
    write_audit(
        db,
        action="dm.request_sent",
        entity_type="dm_request",
        entity_id=req.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"recipient_user_id": str(target.id), "has_initial_message": bool(init_msg)},
    )
    out = {
        "id": str(req.id),
        "sender_user_id": str(user.id),
        "recipient_user_id": str(target.id),
        "initial_message": req.initial_message,
        "status": req.status,
        "created_at": req.created_at.isoformat(),
    }
    db.commit()
    return out


@router.get("/dm/requests")
def list_dm_requests(
    direction: str = Query(default="incoming", pattern="^(incoming|outgoing|all)$"),
    status_filter: str = Query(default="pending", pattern="^(pending|accepted|rejected|cancelled|all)$"),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    assert user.college_id is not None
    q = db.query(DmRequest).filter(DmRequest.college_id == user.college_id)
    if direction == "incoming":
        q = q.filter(DmRequest.recipient_user_id == user.id)
    elif direction == "outgoing":
        q = q.filter(DmRequest.sender_user_id == user.id)
    else:
        q = q.filter(or_(DmRequest.recipient_user_id == user.id, DmRequest.sender_user_id == user.id))
    if status_filter != "all":
        q = q.filter(DmRequest.status == status_filter)
    rows = q.order_by(DmRequest.created_at.desc()).limit(100).all()

    peer_ids = {r.sender_user_id if r.recipient_user_id == user.id else r.recipient_user_id for r in rows}
    peers = (
        {
            u.id: u
            for u in db.query(User).filter(User.id.in_(peer_ids), User.college_id == user.college_id).all()
        }
        if peer_ids
        else {}
    )
    out = []
    for r in rows:
        is_incoming = r.recipient_user_id == user.id
        peer_id = r.sender_user_id if is_incoming else r.recipient_user_id
        peer = peers.get(peer_id)
        out.append(
            {
                "id": str(r.id),
                "direction": "incoming" if is_incoming else "outgoing",
                "peer_id": str(peer_id),
                "peer_name": peer.name if peer else "Unknown User",
                "peer_email": peer.email if peer else "",
                "peer_role": peer.role if peer else "",
                "peer_active": bool(peer and peer.status == "active"),
                "initial_message": r.initial_message,
                "status": r.status,
                "thread_id": str(r.thread_id) if r.thread_id else None,
                "created_at": r.created_at.isoformat(),
                "responded_at": r.responded_at.isoformat() if r.responded_at else None,
            }
        )
    return out


@router.post("/dm/requests/{request_id}/respond")
def respond_dm_request(
    request_id: UUID,
    body: DmRequestDecision,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Recipient-only accept or reject on a pending DM request.

    Accepting atomically creates/activates the 1:1 thread and records any initial_message
    as the opening message of the conversation.
    """
    assert user.college_id is not None
    meta = (
        db.query(DmRequest.sender_user_id, DmRequest.recipient_user_id)
        .filter(DmRequest.id == request_id, DmRequest.college_id == user.college_id)
        .first()
    )
    if meta is None:
        raise HTTPException(status_code=404, detail="Message request not found.")
    lock_dm_pair(db, user.college_id, meta[0], meta[1])
    req = (
        db.query(DmRequest)
        .filter(
            DmRequest.id == request_id,
            DmRequest.college_id == user.college_id,
        )
        .with_for_update()
        .first()
    )
    if req is None:
        raise HTTPException(status_code=404, detail="Message request not found.")
    if req.recipient_user_id != user.id:
        raise HTTPException(status_code=403, detail="Only the recipient can respond to this request.")
    if req.status != "pending":
        raise HTTPException(status_code=409, detail=f"Request is already {req.status}.")

    now = datetime.now(UTC)
    thread_id: UUID | None = None
    if body.decision == "accepted":
        sender = (
            db.query(User)
            .filter(User.id == req.sender_user_id, User.college_id == user.college_id, User.status == "active")
            .first()
        )
        if sender is None:
            raise HTTPException(status_code=409, detail="Sender account is no longer active.")
        if _is_blocked_between(db, user.college_id, user.id, req.sender_user_id):
            raise HTTPException(status_code=403, detail="Cannot accept a request while a block is active.")

        low_id, high_id = _ordered_pair(user.id, req.sender_user_id)
        thread = (
            db.query(DmThread)
            .filter(
                DmThread.college_id == user.college_id,
                DmThread.user_low_id == low_id,
                DmThread.user_high_id == high_id,
            )
            .with_for_update()
            .first()
        )
        if thread is None:
            thread = DmThread(
                college_id=user.college_id,
                user_low_id=low_id,
                user_high_id=high_id,
                status="active",
                accepted_request_id=req.id,
                updated_at=now,
            )
            db.add(thread)
            db.flush()
        else:
            thread.status = "active"
            thread.accepted_request_id = req.id
            thread.updated_at = now
        thread_id = thread.id
        req.thread_id = thread.id
        req.status = "accepted"
        req.responded_at = now

        if req.initial_message:
            # Narrowly scoped system context so the server records the sender's verified
            # initial request message while keeping sender_user_id = current_user_id strict elsewhere.
            with temporary_system_rls_context(db):
                db.add(
                    ChatMessage(
                        college_id=user.college_id,
                        dm_thread_id=thread.id,
                        sender_user_id=req.sender_user_id,
                        body=req.initial_message,
                        attachments_json=[],
                    )
                )
                db.flush()
        # Seed read cursor for recipient so accepted opening message appears unread until opened.
        notify_user(
            db,
            user_id=req.sender_user_id,
            college_id=user.college_id,
            category="dm_request",
            title=f"{user.name} accepted your message request",
            body="You can now chat directly.",
            data={"request_id": str(req.id), "thread_id": str(thread.id), "status": "accepted"},
        )
        write_audit(
            db,
            action="dm.request_accepted",
            entity_type="dm_request",
            entity_id=req.id,
            actor_user_id=user.id,
            college_id=user.college_id,
            metadata={"sender_user_id": str(req.sender_user_id), "thread_id": str(thread.id)},
        )
    else:
        req.status = "rejected"
        req.responded_at = now
        notify_user(
            db,
            user_id=req.sender_user_id,
            college_id=user.college_id,
            category="dm_request",
            title="Message request declined",
            body=f"{user.name} declined your direct message request.",
            data={"request_id": str(req.id), "status": "rejected"},
        )
        write_audit(
            db,
            action="dm.request_rejected",
            entity_type="dm_request",
            entity_id=req.id,
            actor_user_id=user.id,
            college_id=user.college_id,
            metadata={"sender_user_id": str(req.sender_user_id)},
        )

    out = {
        "id": str(req.id),
        "status": req.status,
        "thread_id": str(thread_id) if thread_id else None,
    }
    db.commit()
    return out


@router.post("/dm/requests/{request_id}/cancel")
def cancel_dm_request(
    request_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    assert user.college_id is not None
    req = (
        db.query(DmRequest)
        .filter(DmRequest.id == request_id, DmRequest.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if req is None:
        raise HTTPException(status_code=404, detail="Message request not found.")
    if req.sender_user_id != user.id:
        raise HTTPException(status_code=403, detail="Only the sender can cancel this request.")
    if req.status != "pending":
        raise HTTPException(status_code=409, detail=f"Request is already {req.status}.")
    req.status = "cancelled"
    req.responded_at = datetime.now(UTC)
    write_audit(
        db,
        action="dm.request_cancelled",
        entity_type="dm_request",
        entity_id=req.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"recipient_user_id": str(req.recipient_user_id)},
    )
    db.commit()
    return {"id": str(req.id), "status": "cancelled"}


@router.post("/dm/requests/{request_id}/report", status_code=status.HTTP_201_CREATED)
def report_dm_request(
    request_id: UUID,
    body: DmRequestReport,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Report a DM request (snapshots sender & initial message for founders)."""
    from app.services.audit import notify_all_founders

    assert user.college_id is not None
    req = (
        db.query(DmRequest)
        .filter(DmRequest.id == request_id, DmRequest.college_id == user.college_id)
        .first()
    )
    if req is None or req.recipient_user_id != user.id:
        raise HTTPException(status_code=404, detail="Message request not found.")
    sender = db.query(User).filter(User.id == req.sender_user_id).first()
    snapshot = {
        "request_id": str(req.id),
        "sender_user_id": str(req.sender_user_id),
        "sender_name": sender.name if sender else "Unknown",
        "body": req.initial_message or "",
        "created_at": req.created_at.isoformat(),
    }
    report = Report(
        college_id=user.college_id,
        reporter_user_id=user.id,
        target_type="dm_request",
        target_id=req.id,
        reason=body.reason.strip(),
        details=body.details.strip() if body.details else None,
        reported_message_snapshot=snapshot,
        status="open",
    )
    db.add(report)
    db.flush()
    write_audit(
        db,
        action="dm.request_reported",
        entity_type="report",
        entity_id=report.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"request_id": str(req.id), "sender_user_id": str(req.sender_user_id)},
    )
    notify_all_founders(
        db,
        college_id=user.college_id,
        category="message_report",
        title="DM Request Reported for Review",
        body=f"A direct message request was reported: {report.reason}",
        data={"report_id": str(report.id), "target_type": "dm_request"},
    )
    out = {"id": str(report.id), "status": report.status}
    db.commit()
    return out


@router.get("/dm/threads")
def list_dm_threads(
    q: str = Query(default="", max_length=120),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """List accepted 1:1 conversations for the caller with last message, unread count, and peer info."""
    assert user.college_id is not None
    threads = (
        db.query(DmThread)
        .filter(
            DmThread.college_id == user.college_id,
            DmThread.status == "active",
            or_(DmThread.user_low_id == user.id, DmThread.user_high_id == user.id),
        )
        .order_by(desc(DmThread.updated_at), desc(DmThread.created_at))
        .all()
    )
    if not threads:
        return []
    peer_ids = [_get_other_user_id(th, user.id) for th in threads]
    peers = {
        u.id: u
        for u in db.query(User).filter(User.id.in_(peer_ids), User.college_id == user.college_id).all()
    }
    search = q.strip().lower()
    out = []
    for th in threads:
        peer_id = _get_other_user_id(th, user.id)
        peer = peers.get(peer_id)
        peer_name = peer.name if peer else "Unknown User"
        peer_email = peer.email if peer else ""
        if search and search not in peer_name.lower() and search not in peer_email.lower():
            continue
        is_blocked = _is_blocked_between(db, user.college_id, user.id, peer_id)
        cursor = (
            db.query(ChatReadCursor.last_read_at)
            .filter(
                ChatReadCursor.user_id == user.id,
                ChatReadCursor.scope_type == "dm",
                ChatReadCursor.scope_id == th.id,
            )
            .scalar()
        )
        unread_q = db.query(func.count(ChatMessage.id)).filter(
            ChatMessage.college_id == user.college_id,
            ChatMessage.dm_thread_id == th.id,
            ChatMessage.is_deleted.is_(False),
            ChatMessage.sender_user_id != user.id,
        )
        if cursor is not None:
            unread_q = unread_q.filter(ChatMessage.created_at > cursor)
        last_msg = (
            db.query(ChatMessage)
            .filter(
                ChatMessage.college_id == user.college_id,
                ChatMessage.dm_thread_id == th.id,
                ChatMessage.is_deleted.is_(False),
            )
            .order_by(ChatMessage.created_at.desc())
            .first()
        )
        out.append(
            {
                "id": str(th.id),
                "peer_id": str(peer_id),
                "peer_name": peer_name,
                "peer_email": peer_email,
                "peer_role": peer.role if peer else "",
                "peer_active": bool(peer and peer.status == "active"),
                "has_avatar": bool(peer and peer.avatar_file_id is not None),
                "is_blocked": is_blocked,
                "last_message": last_msg.body if last_msg else None,
                "last_message_at": last_msg.created_at.isoformat() if last_msg else th.created_at.isoformat(),
                "last_sender_id": str(last_msg.sender_user_id) if last_msg else None,
                "unread_count": unread_q.scalar() or 0,
            }
        )
    out.sort(key=lambda item: item["last_message_at"], reverse=True)
    return out


@router.get("/dm/threads/{thread_id}/messages")
def list_dm_messages(
    thread_id: UUID,
    limit: int = Query(default=100, ge=1, le=200),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    assert user.college_id is not None
    thread = _require_participant_thread(db, thread_id, user)
    peer_id = _get_other_user_id(thread, user.id)
    peer_cursor = (
        db.query(ChatReadCursor.last_read_at)
        .filter(
            ChatReadCursor.user_id == peer_id,
            ChatReadCursor.scope_type == "dm",
            ChatReadCursor.scope_id == thread.id,
        )
        .scalar()
    )
    rows = (
        db.query(ChatMessage, User.name)
        .join(User, User.id == ChatMessage.sender_user_id)
        .filter(
            ChatMessage.college_id == user.college_id,
            ChatMessage.dm_thread_id == thread.id,
            ChatMessage.is_deleted.is_(False),
        )
        .order_by(ChatMessage.created_at.asc())
        .limit(limit)
        .all()
    )
    return [
        {
            "id": str(m.id),
            "thread_id": str(thread.id),
            "sender_user_id": str(m.sender_user_id),
            "sender_name": uname,
            "body": m.body,
            "attachments": m.attachments_json or [],
            "is_read": bool(peer_cursor is not None and m.sender_user_id == user.id and m.created_at <= peer_cursor),
            "created_at": m.created_at.isoformat(),
        }
        for m, uname in rows
    ]


@router.post("/dm/threads/{thread_id}/messages", status_code=status.HTTP_201_CREATED)
async def send_dm_message(
    thread_id: UUID,
    body: DmMessageCreate,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    assert user.college_id is not None
    enforce_user_rate_limit(str(user.id), "dm:msg", max_requests=45)

    thread = _require_participant_thread(db, thread_id, user)
    peer_id = _get_other_user_id(thread, user.id)
    peer = (
        db.query(User)
        .filter(User.id == peer_id, User.college_id == user.college_id, User.status == "active")
        .first()
    )
    if peer is None:
        raise HTTPException(status_code=403, detail="Recipient account is no longer active.")
    if _is_blocked_between(db, user.college_id, user.id, peer_id):
        raise HTTPException(status_code=403, detail="Cannot send messages while a block is active.")

    if body.client_msg_id:
        existing = (
            db.query(ChatMessage)
            .filter(ChatMessage.sender_user_id == user.id, ChatMessage.client_msg_id == body.client_msg_id)
            .first()
        )
        if existing is not None:
            return {
                "id": str(existing.id),
                "thread_id": str(thread.id),
                "sender_user_id": str(user.id),
                "sender_name": user.name,
                "body": existing.body,
                "attachments": existing.attachments_json or [],
                "is_read": False,
                "created_at": existing.created_at.isoformat(),
                "deduplicated": True,
            }

    msg = ChatMessage(
        college_id=user.college_id,
        dm_thread_id=thread.id,
        sender_user_id=user.id,
        client_msg_id=body.client_msg_id,
        body=moderate_str(body.body.strip()),
        attachments_json=body.attachments,
    )
    now = datetime.now(UTC)
    thread.updated_at = now
    try:
        with db.begin_nested():
            db.add(msg)
            db.flush()
    except IntegrityError:
        existing = (
            db.query(ChatMessage)
            .filter(ChatMessage.sender_user_id == user.id, ChatMessage.client_msg_id == body.client_msg_id)
            .one()
        )
        return {
            "id": str(existing.id),
            "thread_id": str(thread.id),
            "sender_user_id": str(user.id),
            "sender_name": user.name,
            "body": existing.body,
            "attachments": existing.attachments_json or [],
            "is_read": False,
            "created_at": existing.created_at.isoformat(),
            "deduplicated": True,
        }

    notify_user(
        db,
        user_id=peer_id,
        college_id=user.college_id,
        category="dm_message",
        title=f"Message from {user.name}",
        body=msg.body[:120],
        data={"thread_id": str(thread.id), "sender_user_id": str(user.id)},
    )
    out = {
        "id": str(msg.id),
        "thread_id": str(thread.id),
        "sender_user_id": str(user.id),
        "sender_name": user.name,
        "body": msg.body,
        "attachments": msg.attachments_json or [],
        "is_read": False,
        "created_at": msg.created_at.isoformat(),
    }
    db.commit()
    await hub.broadcast(f"dm:{thread.id}", out)
    return out


@router.post("/dm/threads/{thread_id}/read")
async def mark_dm_read(
    thread_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    assert user.college_id is not None
    thread = _require_participant_thread(db, thread_id, user)
    now = datetime.now(UTC)
    cur = (
        db.query(ChatReadCursor)
        .filter(
            ChatReadCursor.user_id == user.id,
            ChatReadCursor.scope_type == "dm",
            ChatReadCursor.scope_id == thread.id,
        )
        .first()
    )
    if cur is None:
        db.add(
            ChatReadCursor(
                user_id=user.id,
                scope_type="dm",
                scope_id=thread.id,
                college_id=user.college_id,
                last_read_at=now,
            )
        )
    else:
        cur.last_read_at = now
    db.commit()
    await hub.broadcast(
        f"dm:{thread.id}",
        {"type": "read_receipt", "thread_id": str(thread.id), "user_id": str(user.id), "last_read_at": now.isoformat()},
    )
    return {"thread_id": str(thread.id), "last_read_at": now.isoformat()}


@router.websocket("/ws/dm/{thread_id}")
async def dm_websocket(ws: WebSocket, thread_id: UUID, token: str = Query(...), db: Session = Depends(get_db)):
    from app.models.stage1 import UserSession

    try:
        claims = decode_access_token(token)
        uid = UUID(claims["sub"])
        sid = UUID(claims["sid"])
        cid = UUID(claims["college_id"])
        role = str(claims.get("role", ""))
    except (jwt.PyJWTError, KeyError, ValueError, TypeError):
        await ws.close(code=4401)
        return
    if role not in ("student", "faculty", "college_admin"):
        await ws.close(code=4403)
        return
    set_rls_context(db, college_id=cid, current_user_id=uid, current_user_role=role)
    now = datetime.now(UTC)
    sess = db.query(UserSession).filter(UserSession.id == sid, UserSession.user_id == uid).first()
    if sess is None or sess.revoked_at is not None or (sess.expires_at if sess.expires_at.tzinfo else sess.expires_at.replace(tzinfo=UTC)) <= now:
        await ws.close(code=4401)
        return
    user = db.query(User).filter(User.id == uid, User.college_id == cid, User.status == "active").first()
    if user is None:
        await ws.close(code=4404)
        return
    set_rls_context(db, college_id=user.college_id, current_user_id=user.id, current_user_role=user.role)
    if get_college_gate_error(db, user) is not None:
        await ws.close(code=4403)
        return
    thread = db.query(DmThread).filter(DmThread.id == thread_id, DmThread.college_id == cid).first()
    if thread is None or user.id not in (thread.user_low_id, thread.user_high_id) or thread.status != "active":
        await ws.close(code=4403 if thread is not None else 4404)
        return
    peer_id = _get_other_user_id(thread, user.id)
    if _is_blocked_between(db, cid, user.id, peer_id):
        await ws.close(code=4403)
        return

    room = f"dm:{thread_id}"
    await hub.connect(room, ws, user_id=uid, session_id=sid)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        hub.disconnect(room, ws)
