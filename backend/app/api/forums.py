"""Stage 4 API: Club forums (public/private_visible/private_hidden), invites, WebSocket chat, DMs & blocks."""

from __future__ import annotations

import secrets
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect, status
from pydantic import BaseModel, Field
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import require_college_member, require_student
from app.core.database import get_db, set_rls_context
from app.core.security import decode_access_token
from app.models.stage1 import User
from app.models.stage4 import (
    ChatMessage,
    ChatReadCursor,
    DmThread,
    Forum,
    ForumInvite,
    ForumMember,
    UserBlock,
)
from app.services.audit import write_audit
from app.services.club_authz import ClubCapability, get_active_roles, require_club_capability

router = APIRouter(tags=["forums-chat"])


class _RoomHub:
    def __init__(self) -> None:
        self.rooms: dict[str, dict[WebSocket, UUID | None]] = defaultdict(dict)

    async def connect(self, room: str, ws: WebSocket, user_id: UUID | None = None) -> None:
        await ws.accept()
        self.rooms[room][ws] = user_id

    def disconnect(self, room: str, ws: WebSocket) -> None:
        self.rooms[room].pop(ws, None)

    async def disconnect_user(self, room: str, user_id: UUID) -> None:
        targets = [ws for ws, uid in list(self.rooms.get(room, {}).items()) if uid == user_id]
        for ws in targets:
            self.rooms[room].pop(ws, None)
            try:
                await ws.close(code=4403)
            except (OSError, RuntimeError, WebSocketDisconnect):
                pass

    async def broadcast(self, room: str, data: dict) -> None:
        dead: list[WebSocket] = []
        for ws in list(self.rooms.get(room, {}).keys()):
            try:
                await ws.send_json(data)
            except (OSError, RuntimeError, WebSocketDisconnect):
                dead.append(ws)
        for ws in dead:
            self.rooms[room].pop(ws, None)


hub = _RoomHub()


class ForumCreateRequest(BaseModel):
    club_id: UUID
    name: str = Field(min_length=2, max_length=120)
    description: str = Field(default="", max_length=1000)
    visibility: str = Field(default="public", pattern="^(public|private_visible|private_hidden)$")
    posting_policy: str = Field(default="everyone", pattern="^(everyone|admins_only)$")


class InviteCreateRequest(BaseModel):
    ttl_hours: int = Field(default=24, ge=1, le=720)


class MessageCreateRequest(BaseModel):
    body: str = Field(min_length=1, max_length=2000)
    client_msg_id: str | None = Field(default=None, max_length=80)


class DmStartRequest(BaseModel):
    target_user_id: UUID


def _is_forum_member(db: Session, forum: Forum, user: User) -> ForumMember | None:
    return (
        db.query(ForumMember)
        .filter(ForumMember.college_id == forum.college_id, ForumMember.forum_id == forum.id, ForumMember.user_id == user.id)
        .first()
    )


def _is_club_admin(db: Session, forum: Forum, user: User) -> bool:
    if forum.forum_type == "college_faculty" or forum.club_id is None:
        return user.role == "faculty_mgmt" and user.is_college_admin
    roles = get_active_roles(db, forum.club_id, forum.college_id, user.id, user_role=user.role)
    if forum.forum_type == "faculty_coordinators":
        return "faculty_coordinator" in roles and user.role == "faculty_mgmt"
    return bool(roles & {"faculty_coordinator", "student_coordinator"})


def _can_access_forum_type(forum: Forum, user: User) -> bool:
    if forum.forum_type == "college_faculty":
        return user.role == "faculty_mgmt"
    if forum.forum_type == "faculty_coordinators":
        return user.role == "faculty_mgmt"
    return True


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


@router.get("/forums")
def list_forums(
    club_id: UUID = Query(...),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    rows = db.query(Forum).filter(Forum.college_id == user.college_id, Forum.club_id == club_id).order_by(Forum.created_at.asc()).all()
    out = []
    for f in rows:
        if not _can_access_forum_type(f, user):
            continue
        mem = _is_forum_member(db, f, user)
        admin = _is_club_admin(db, f, user)
        if f.visibility == "private_hidden" and mem is None and not admin:
            continue
        cursor = (
            db.query(ChatReadCursor.last_read_at)
            .filter(ChatReadCursor.user_id == user.id, ChatReadCursor.scope_type == "forum", ChatReadCursor.scope_id == f.id)
            .scalar()
        )
        unread_q = db.query(ChatMessage.id).filter(
            ChatMessage.college_id == user.college_id,
            ChatMessage.forum_id == f.id,
            ChatMessage.is_deleted.is_(False),
            ChatMessage.sender_user_id != user.id,
        )
        if cursor is not None:
            unread_q = unread_q.filter(ChatMessage.created_at > cursor)
        out.append(
            {
                "id": str(f.id),
                "club_id": str(f.club_id) if f.club_id else None,
                "name": f.name,
                "description": f.description,
                "visibility": f.visibility,
                "posting_policy": f.posting_policy,
                "forum_type": f.forum_type,
                "is_member": mem is not None or admin,
                "is_admin": admin or (mem is not None and mem.role == "admin"),
                "unread_count": unread_q.count() if (mem is not None or admin) else 0,
            }
        )
    return out


@router.post("/forums", status_code=status.HTTP_201_CREATED)
def create_forum(body: ForumCreateRequest, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    club, _ = require_club_capability(db, body.club_id, user, ClubCapability.MANAGE_FORUMS)
    f = Forum(
        college_id=club.college_id,
        club_id=club.id,
        name=body.name.strip(),
        description=body.description,
        visibility=body.visibility,
        posting_policy=body.posting_policy,
        created_by_user_id=user.id,
    )
    db.add(f)
    db.flush()
    db.add(ForumMember(college_id=club.college_id, forum_id=f.id, user_id=user.id, role="admin"))
    write_audit(db, action="forum.created", entity_type="forum", entity_id=f.id, actor_user_id=user.id, college_id=club.college_id)
    out = {"id": str(f.id), "club_id": str(f.club_id), "name": f.name, "visibility": f.visibility, "posting_policy": f.posting_policy}
    db.commit()
    return out


@router.post("/forums/{forum_id}/join")
def join_public_forum(forum_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(f, user) or (f.visibility == "private_hidden" and not _is_club_admin(db, f, user)):
        raise HTTPException(status_code=404, detail="Forum not found")
    if f.visibility != "public" and not _is_club_admin(db, f, user):
        raise HTTPException(status_code=403, detail="Invite link required to join this private forum.")
    if _is_forum_member(db, f, user) is None:
        db.add(ForumMember(college_id=f.college_id, forum_id=f.id, user_id=user.id, role="member"))
        db.commit()
    return {"forum_id": str(forum_id), "joined": True}


@router.post("/forums/{forum_id}/invites", status_code=status.HTTP_201_CREATED)
def create_invite(forum_id: UUID, body: InviteCreateRequest, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    if not _is_club_admin(db, f, user):
        raise HTTPException(status_code=403, detail="Forum admin access required.")
    inv = ForumInvite(
        college_id=f.college_id,
        forum_id=f.id,
        code=secrets.token_urlsafe(9),
        expires_at=datetime.now(UTC) + timedelta(hours=body.ttl_hours),
        created_by_user_id=user.id,
    )
    db.add(inv)
    db.flush()
    out = {"id": str(inv.id), "code": inv.code, "expires_at": inv.expires_at.isoformat()}
    db.commit()
    return out


@router.post("/forums/invites/{invite_id}/revoke")
def revoke_invite(invite_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    inv = db.query(ForumInvite).filter(ForumInvite.id == invite_id, ForumInvite.college_id == user.college_id).first()
    if inv is None:
        raise HTTPException(status_code=404, detail="Invite not found")
    f = db.query(Forum).filter(Forum.id == inv.forum_id).one()
    if not _can_access_forum_type(f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    if not _is_club_admin(db, f, user):
        raise HTTPException(status_code=403, detail="Forum admin access required.")
    inv.is_revoked = True
    db.commit()
    return {"id": str(invite_id), "is_revoked": True}


@router.post("/forums/join-by-invite")
def join_by_invite(code: str = Query(..., min_length=4), user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    inv = db.query(ForumInvite).filter(ForumInvite.code == code.strip(), ForumInvite.college_id == user.college_id).first()
    if inv is None or inv.is_revoked:
        raise HTTPException(status_code=404, detail="Invite link is invalid or revoked.")
    exp = inv.expires_at.replace(tzinfo=UTC) if inv.expires_at.tzinfo is None else inv.expires_at
    if exp <= datetime.now(UTC):
        raise HTTPException(status_code=409, detail="Invite link has expired.")
    f = db.query(Forum).filter(Forum.id == inv.forum_id).one()
    if not _can_access_forum_type(f, user):
        raise HTTPException(status_code=403, detail="You are not eligible for this forum.")
    if _is_forum_member(db, f, user) is None:
        db.add(ForumMember(college_id=f.college_id, forum_id=f.id, user_id=user.id, role="member"))
        db.commit()
    return {"forum_id": str(f.id), "name": f.name, "joined": True}


@router.delete("/forums/{forum_id}/members/{member_user_id}")
async def remove_forum_member(forum_id: UUID, member_user_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    if not _is_club_admin(db, f, user):
        raise HTTPException(status_code=403, detail="Forum admin access required.")
    db.query(ForumMember).filter(ForumMember.forum_id == f.id, ForumMember.user_id == member_user_id).delete()
    db.commit()
    await hub.disconnect_user(f"forum:{f.id}", member_user_id)
    return {"removed": True}


@router.post("/forums/{forum_id}/read")
def mark_forum_read(forum_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    assert user.college_id is not None
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    mem = _is_forum_member(db, f, user)
    admin = _is_club_admin(db, f, user)
    if f.visibility != "public" and mem is None and not admin:
        raise HTTPException(status_code=404 if f.visibility == "private_hidden" else 403, detail="Access denied to forum.")
    now = datetime.now(UTC)
    cur = db.query(ChatReadCursor).filter(ChatReadCursor.user_id == user.id, ChatReadCursor.scope_type == "forum", ChatReadCursor.scope_id == f.id).first()
    if cur is None:
        db.add(ChatReadCursor(user_id=user.id, scope_type="forum", scope_id=f.id, college_id=user.college_id, last_read_at=now))
    else:
        cur.last_read_at = now
    db.commit()
    return {"forum_id": str(forum_id), "last_read_at": now.isoformat()}


@router.get("/forums/{forum_id}/members")
def list_forum_members(forum_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    mem = _is_forum_member(db, f, user)
    admin = _is_club_admin(db, f, user)
    if f.visibility == "private_hidden" and mem is None and not admin:
        raise HTTPException(status_code=404, detail="Forum not found")
    if not admin and mem is None:
        raise HTTPException(status_code=403, detail="Forum membership required.")
    rows = (
        db.query(ForumMember, User.name, User.email)
        .join(User, User.id == ForumMember.user_id)
        .filter(ForumMember.forum_id == f.id, ForumMember.college_id == user.college_id)
        .order_by(ForumMember.joined_at.asc())
        .all()
    )
    return [
        {"user_id": str(m.user_id), "name": n, "email": e, "role": m.role, "joined_at": m.joined_at.isoformat()}
        for m, n, e in rows
    ]


@router.get("/forums/{forum_id}/invites")
def list_forum_invites(forum_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    if not _is_club_admin(db, f, user):
        raise HTTPException(status_code=403, detail="Forum admin access required.")
    rows = (
        db.query(ForumInvite)
        .filter(ForumInvite.forum_id == f.id, ForumInvite.college_id == user.college_id)
        .order_by(ForumInvite.created_at.desc())
        .all()
    )
    now = datetime.now(UTC)
    return [
        {
            "id": str(inv.id),
            "code": inv.code,
            "expires_at": inv.expires_at.isoformat(),
            "is_revoked": inv.is_revoked,
            "is_expired": (inv.expires_at.replace(tzinfo=UTC) if inv.expires_at.tzinfo is None else inv.expires_at) <= now,
            "created_at": inv.created_at.isoformat(),
        }
        for inv in rows
    ]


@router.get("/forums/{forum_id}/messages")
def list_forum_messages(forum_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    mem = _is_forum_member(db, f, user)
    admin = _is_club_admin(db, f, user)
    if f.visibility != "public" and mem is None and not admin:
        raise HTTPException(status_code=404 if f.visibility == "private_hidden" else 403, detail="Access denied to forum.")
    blocked_ids = {
        r[0]
        for r in db.query(UserBlock.blocked_user_id).filter(UserBlock.college_id == user.college_id, UserBlock.blocker_user_id == user.id).all()
    }
    rows = (
        db.query(ChatMessage, User.name)
        .join(User, User.id == ChatMessage.sender_user_id)
        .filter(ChatMessage.college_id == user.college_id, ChatMessage.forum_id == f.id, ChatMessage.is_deleted.is_(False))
        .order_by(ChatMessage.created_at.asc())
        .limit(200)
        .all()
    )
    return [
        {"id": str(m.id), "sender_user_id": str(m.sender_user_id), "sender_name": uname, "body": m.body, "created_at": m.created_at.isoformat()}
        for m, uname in rows
        if m.sender_user_id not in blocked_ids
    ]


@router.post("/forums/{forum_id}/messages", status_code=status.HTTP_201_CREATED)
async def post_forum_message(forum_id: UUID, body: MessageCreateRequest, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    mem = _is_forum_member(db, f, user)
    admin = _is_club_admin(db, f, user)
    if f.visibility != "public" and mem is None and not admin:
        raise HTTPException(status_code=404 if f.visibility == "private_hidden" else 403, detail="Access denied to forum.")
    if f.posting_policy == "admins_only" and not admin and not (mem and mem.role == "admin"):
        raise HTTPException(status_code=403, detail="Only forum admins can post in this forum.")

    if body.client_msg_id:
        existing = db.query(ChatMessage).filter(
            ChatMessage.sender_user_id == user.id, ChatMessage.client_msg_id == body.client_msg_id
        ).first()
        if existing is not None:
            return {"id": str(existing.id), "sender_user_id": str(user.id), "sender_name": user.name, "body": existing.body, "created_at": existing.created_at.isoformat(), "deduplicated": True}

    msg = ChatMessage(college_id=f.college_id, forum_id=f.id, sender_user_id=user.id, client_msg_id=body.client_msg_id, body=body.body.strip())
    try:
        with db.begin_nested():
            db.add(msg)
            db.flush()
    except IntegrityError:
        existing = db.query(ChatMessage).filter(ChatMessage.sender_user_id == user.id, ChatMessage.client_msg_id == body.client_msg_id).one()
        return {"id": str(existing.id), "sender_user_id": str(user.id), "sender_name": user.name, "body": existing.body, "created_at": existing.created_at.isoformat(), "deduplicated": True}

    out = {"id": str(msg.id), "sender_user_id": str(user.id), "sender_name": user.name, "body": msg.body, "created_at": msg.created_at.isoformat()}
    db.commit()
    await hub.broadcast(f"forum:{forum_id}", out)
    return out


@router.websocket("/ws/forums/{forum_id}")
async def forum_websocket(ws: WebSocket, forum_id: UUID, token: str = Query(...), db: Session = Depends(get_db)):
    try:
        claims = decode_access_token(token)
        uid = UUID(claims["sub"])
        cid = UUID(claims["college_id"])
        role = str(claims.get("role", ""))
    except (jwt.PyJWTError, KeyError, ValueError, TypeError):
        await ws.close(code=4401)
        return
    if role not in ("student", "faculty_mgmt"):
        await ws.close(code=4403)
        return
    set_rls_context(db, college_id=cid, current_user_id=uid)
    user = db.query(User).filter(User.id == uid, User.college_id == cid, User.status == "active").first()
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == cid).first()
    if user is None or f is None or not _can_access_forum_type(f, user):
        await ws.close(code=4404)
        return
    if f.visibility != "public" and _is_forum_member(db, f, user) is None and not _is_club_admin(db, f, user):
        await ws.close(code=4403)
        return
    room = f"forum:{forum_id}"
    await hub.connect(room, ws, user_id=uid)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        hub.disconnect(room, ws)


# --- DMs & User Blocking ---
@router.post("/social/blocks/{target_user_id}")
def block_user(target_user_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    if target_user_id == user.id:
        raise HTTPException(status_code=409, detail="Cannot block yourself.")
    if db.query(UserBlock).filter(UserBlock.blocker_user_id == user.id, UserBlock.blocked_user_id == target_user_id).first() is None:
        db.add(UserBlock(college_id=user.college_id, blocker_user_id=user.id, blocked_user_id=target_user_id))
        db.commit()
    return {"blocked": True}


@router.delete("/social/blocks/{target_user_id}")
def unblock_user(target_user_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    db.query(UserBlock).filter(UserBlock.blocker_user_id == user.id, UserBlock.blocked_user_id == target_user_id).delete()
    db.commit()
    return {"blocked": False}


@router.get("/social/blocks")
def list_blocked_users(user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    rows = (
        db.query(UserBlock, User.name, User.email)
        .join(User, User.id == UserBlock.blocked_user_id)
        .filter(UserBlock.college_id == user.college_id, UserBlock.blocker_user_id == user.id)
        .order_by(UserBlock.created_at.desc())
        .all()
    )
    return [
        {"blocked_user_id": str(b.blocked_user_id), "name": n, "email": e, "created_at": b.created_at.isoformat()}
        for b, n, e in rows
    ]


@router.post("/social/dm")
def start_or_get_dm(body: DmStartRequest, user: User = Depends(require_student), db: Session = Depends(get_db)):
    assert user.college_id is not None
    if body.target_user_id == user.id:
        raise HTTPException(status_code=409, detail="Cannot message yourself.")
    if _is_blocked_between(db, user.college_id, user.id, body.target_user_id):
        raise HTTPException(status_code=403, detail="Messaging is blocked between these users.")
    target = (
        db.query(User)
        .filter(
            User.id == body.target_user_id,
            User.college_id == user.college_id,
            User.status == "active",
            User.role == "student",
        )
        .first()
    )
    if target is None:
        raise HTTPException(status_code=404, detail="Student not found in your college.")
    low, high = sorted([user.id, target.id])
    thread = db.query(DmThread).filter(DmThread.college_id == user.college_id, DmThread.user_low_id == low, DmThread.user_high_id == high).first()
    if thread is None:
        thread = DmThread(college_id=user.college_id, user_low_id=low, user_high_id=high)
        db.add(thread)
        db.flush()
    out = {"id": str(thread.id), "peer_id": str(target.id), "peer_name": target.name}
    db.commit()
    return out


@router.get("/social/dm")
def list_dm_threads(user: User = Depends(require_student), db: Session = Depends(get_db)):
    rows = (
        db.query(DmThread)
        .filter(DmThread.college_id == user.college_id, or_(DmThread.user_low_id == user.id, DmThread.user_high_id == user.id))
        .all()
    )
    out = []
    for t in rows:
        peer_id = t.user_high_id if t.user_low_id == user.id else t.user_low_id
        peer = db.query(User.name).filter(User.id == peer_id).scalar()
        cursor = (
            db.query(ChatReadCursor.last_read_at)
            .filter(ChatReadCursor.user_id == user.id, ChatReadCursor.scope_type == "dm", ChatReadCursor.scope_id == t.id)
            .scalar()
        )
        uq = db.query(ChatMessage.id).filter(
            ChatMessage.dm_thread_id == t.id,
            ChatMessage.is_deleted.is_(False),
            ChatMessage.sender_user_id != user.id,
        )
        if cursor is not None:
            uq = uq.filter(ChatMessage.created_at > cursor)
        out.append({"id": str(t.id), "peer_id": str(peer_id), "peer_name": peer, "unread_count": uq.count()})
    return out


@router.post("/social/dm/{thread_id}/read")
def mark_dm_read(thread_id: UUID, user: User = Depends(require_student), db: Session = Depends(get_db)):
    assert user.college_id is not None
    t = db.query(DmThread).filter(DmThread.id == thread_id, DmThread.college_id == user.college_id).first()
    if t is None or user.id not in (t.user_low_id, t.user_high_id):
        raise HTTPException(status_code=404, detail="DM thread not found")
    now = datetime.now(UTC)
    cur = db.query(ChatReadCursor).filter(ChatReadCursor.user_id == user.id, ChatReadCursor.scope_type == "dm", ChatReadCursor.scope_id == t.id).first()
    if cur is None:
        db.add(ChatReadCursor(user_id=user.id, scope_type="dm", scope_id=t.id, college_id=user.college_id, last_read_at=now))
    else:
        cur.last_read_at = now
    db.commit()
    return {"thread_id": str(thread_id), "last_read_at": now.isoformat()}


@router.websocket("/ws/dm/{thread_id}")
async def dm_websocket(ws: WebSocket, thread_id: UUID, token: str = Query(...), db: Session = Depends(get_db)):
    try:
        claims = decode_access_token(token)
        uid = UUID(claims["sub"])
        cid = UUID(claims["college_id"])
        role = str(claims.get("role", ""))
    except (jwt.PyJWTError, KeyError, ValueError, TypeError):
        await ws.close(code=4401)
        return
    if role != "student":
        await ws.close(code=4403)
        return
    set_rls_context(db, college_id=cid, current_user_id=uid)
    t = db.query(DmThread).filter(DmThread.id == thread_id, DmThread.college_id == cid).first()
    if t is None or uid not in (t.user_low_id, t.user_high_id):
        await ws.close(code=4404)
        return
    room = f"dm:{thread_id}"
    await hub.connect(room, ws)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        hub.disconnect(room, ws)


@router.get("/social/dm/{thread_id}/messages")
def list_dm_messages(thread_id: UUID, user: User = Depends(require_student), db: Session = Depends(get_db)):
    t = db.query(DmThread).filter(DmThread.id == thread_id, DmThread.college_id == user.college_id).first()
    if t is None or user.id not in (t.user_low_id, t.user_high_id):
        raise HTTPException(status_code=404, detail="DM thread not found")
    rows = (
        db.query(ChatMessage, User.name)
        .join(User, User.id == ChatMessage.sender_user_id)
        .filter(ChatMessage.dm_thread_id == t.id, ChatMessage.is_deleted.is_(False))
        .order_by(ChatMessage.created_at.asc())
        .all()
    )
    return [{"id": str(m.id), "sender_user_id": str(m.sender_user_id), "sender_name": n, "body": m.body, "created_at": m.created_at.isoformat()} for m, n in rows]


@router.post("/social/dm/{thread_id}/messages", status_code=status.HTTP_201_CREATED)
async def send_dm_message(thread_id: UUID, body: MessageCreateRequest, user: User = Depends(require_student), db: Session = Depends(get_db)):
    assert user.college_id is not None
    t = db.query(DmThread).filter(DmThread.id == thread_id, DmThread.college_id == user.college_id).first()
    if t is None or user.id not in (t.user_low_id, t.user_high_id):
        raise HTTPException(status_code=404, detail="DM thread not found")
    peer_id = t.user_high_id if t.user_low_id == user.id else t.user_low_id
    if _is_blocked_between(db, user.college_id, user.id, peer_id):
        raise HTTPException(status_code=403, detail="Messaging is blocked between these users.")
    if body.client_msg_id:
        existing = db.query(ChatMessage).filter(ChatMessage.sender_user_id == user.id, ChatMessage.client_msg_id == body.client_msg_id).first()
        if existing is not None:
            return {
                "id": str(existing.id),
                "sender_user_id": str(user.id),
                "sender_name": user.name,
                "body": existing.body,
                "created_at": existing.created_at.isoformat(),
                "deduplicated": True,
            }
    msg = ChatMessage(college_id=user.college_id, dm_thread_id=t.id, sender_user_id=user.id, client_msg_id=body.client_msg_id, body=body.body.strip())
    db.add(msg)
    db.flush()
    out = {"id": str(msg.id), "sender_user_id": str(user.id), "sender_name": user.name, "body": msg.body, "created_at": msg.created_at.isoformat()}
    db.commit()
    await hub.broadcast(f"dm:{thread_id}", out)
    return out
