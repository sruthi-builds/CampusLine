"""Stage 4 API: Club forums (public/private_visible/private_hidden), recipient invites, moderators, WebSocket chat & blocks."""

from __future__ import annotations

import asyncio
import secrets
import threading
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect, status
from pydantic import BaseModel, Field
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import require_college_member
from app.core.database import get_db, set_rls_context
from app.core.security import decode_access_token
from app.models.stage1 import User
from app.models.stage2 import ClubRole
from app.models.stage4 import (
    ChatMessage,
    ChatReadCursor,
    Forum,
    ForumInvite,
    ForumMember,
    ForumModerator,
    UserBlock,
)
from app.services.audit import notify_user, write_audit
from app.services.club_authz import (
    ClubCapability,
    get_active_roles,
    get_club_in_college,
    is_college_admin_for_college,
    require_club_capability,
)
from app.services.content_moderation import moderate_str
from app.services.sync_hub import emit_sync

router = APIRouter(tags=["forums-chat"])


class _RoomHub:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.rooms: dict[str, dict[WebSocket, tuple[UUID | None, UUID | None, asyncio.AbstractEventLoop | None]]] = defaultdict(dict)

    async def connect(
        self,
        room: str,
        ws: WebSocket,
        user_id: UUID | None = None,
        session_id: UUID | None = None,
    ) -> None:
        await ws.accept()
        loop = asyncio.get_running_loop()
        with self._lock:
            self.rooms[room][ws] = (user_id, session_id, loop)

    def disconnect(self, room: str, ws: WebSocket) -> None:
        with self._lock:
            self.rooms[room].pop(ws, None)

    async def _safe_close(self, ws: WebSocket, code: int) -> None:
        try:
            await ws.close(code=code)
        except (OSError, RuntimeError, WebSocketDisconnect):
            pass

    def disconnect_user_sync(self, user_id: UUID, *, code: int = 4403) -> None:
        """Thread-safe disconnect callable from synchronous FastAPI threadpool routes."""
        targets: list[tuple[WebSocket, asyncio.AbstractEventLoop | None]] = []
        with self._lock:
            for room in list(self.rooms.keys()):
                for ws, (uid, _sid, loop) in list(self.rooms.get(room, {}).items()):
                    if uid == user_id:
                        self.rooms[room].pop(ws, None)
                        targets.append((ws, loop))
        for ws, loop in targets:
            if loop is not None:
                try:
                    loop.call_soon_threadsafe(asyncio.create_task, self._safe_close(ws, code))
                except RuntimeError:
                    pass

    def disconnect_session_sync(self, session_id: UUID, *, code: int = 4401) -> None:
        """Thread-safe session disconnect callable from synchronous FastAPI threadpool routes."""
        targets: list[tuple[WebSocket, asyncio.AbstractEventLoop | None]] = []
        with self._lock:
            for room in list(self.rooms.keys()):
                for ws, (_uid, sid, loop) in list(self.rooms.get(room, {}).items()):
                    if sid == session_id:
                        self.rooms[room].pop(ws, None)
                        targets.append((ws, loop))
        for ws, loop in targets:
            if loop is not None:
                try:
                    loop.call_soon_threadsafe(asyncio.create_task, self._safe_close(ws, code))
                except RuntimeError:
                    pass

    async def disconnect_user(self, room: str, user_id: UUID) -> None:
        targets: list[WebSocket] = []
        with self._lock:
            for ws, (uid, _sid, _loop) in list(self.rooms.get(room, {}).items()):
                if uid == user_id:
                    self.rooms[room].pop(ws, None)
                    targets.append(ws)
        for ws in targets:
            await self._safe_close(ws, 4403)

    async def disconnect_user_all(self, user_id: UUID) -> None:
        for room in list(self.rooms.keys()):
            await self.disconnect_user(room, user_id)

    async def disconnect_session(self, session_id: UUID, *, code: int = 4401) -> None:
        targets: list[WebSocket] = []
        with self._lock:
            for room in list(self.rooms.keys()):
                for ws, (_uid, sid, _loop) in list(self.rooms.get(room, {}).items()):
                    if sid == session_id:
                        self.rooms[room].pop(ws, None)
                        targets.append(ws)
        for ws in targets:
            await self._safe_close(ws, code)

    async def broadcast(self, room: str, data: dict) -> None:
        with self._lock:
            sockets = list(self.rooms.get(room, {}).keys())
        dead: list[WebSocket] = []
        for ws in sockets:
            try:
                await ws.send_json(data)
            except (OSError, RuntimeError, WebSocketDisconnect):
                dead.append(ws)
        if dead:
            with self._lock:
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


class ForumInvitationCreateRequest(BaseModel):
    target_user_id: UUID
    ttl_hours: int = Field(default=72, ge=1, le=720)
    vertical_id: UUID | None = None


class ForumInvitationRespondRequest(BaseModel):
    decision: str = Field(pattern="^(accepted|declined)$")


class ForumModeratorGrantRequest(BaseModel):
    user_id: UUID
    reason: str = Field(default="", max_length=300)


class MessageCreateRequest(BaseModel):
    body: str = Field(min_length=1, max_length=2000)
    client_msg_id: str | None = Field(default=None, max_length=80)


def _is_forum_member(db: Session, forum: Forum, user: User) -> ForumMember | None:
    return (
        db.query(ForumMember)
        .filter(ForumMember.college_id == forum.college_id, ForumMember.forum_id == forum.id, ForumMember.user_id == user.id)
        .first()
    )


def _is_open_club_forum(forum: Forum) -> bool:
    return forum.visibility == "public" and forum.forum_type == "general"


def _is_forum_moderator(db: Session, forum: Forum, user_id: UUID) -> bool:
    return (
        db.query(ForumModerator.user_id)
        .filter(
            ForumModerator.college_id == forum.college_id,
            ForumModerator.forum_id == forum.id,
            ForumModerator.user_id == user_id,
            ForumModerator.revoked_at.is_(None),
        )
        .first()
        is not None
    )


def _has_any_active_faculty_coordinator_appointment(db: Session, college_id: UUID, user_id: UUID) -> bool:
    from app.models.stage2 import ClubRole

    return (
        db.query(ClubRole.id)
        .filter(
            ClubRole.college_id == college_id,
            ClubRole.user_id == user_id,
            ClubRole.role == "faculty_coordinator",
            ClubRole.removed_at.is_(None),
        )
        .first()
        is not None
    )


def _is_club_admin(db: Session, forum: Forum, user: User) -> bool:
    if forum.forum_type == "college_faculty" or forum.club_id is None:
        return user.role == "college_admin"
    if _is_open_club_forum(forum):
        # Open Club Forums are strictly student-only: faculty & college_admin cannot view, post, or moderate.
        if user.role in ("faculty", "college_admin"):
            return False
        roles = get_active_roles(db, forum.club_id, forum.college_id, user.id, user_role=user.role)
        return "club_head" in roles or _is_forum_moderator(db, forum, user.id)
    roles = get_active_roles(db, forum.club_id, forum.college_id, user.id, user_role=user.role)
    if forum.forum_type in ("faculty_coordinators", "faculty_advisors"):
        return "faculty_coordinator" in roles and user.role in ("faculty", "college_admin")
    has_active_coord = (
        db.query(ClubRole.id)
        .filter(
            ClubRole.club_id == forum.club_id,
            ClubRole.college_id == forum.college_id,
            ClubRole.role == "faculty_coordinator",
            ClubRole.removed_at.is_(None),
        )
        .first()
        is not None
    )
    if has_active_coord:
        return "faculty_coordinator" in roles
    return "club_head" in roles


def _can_access_forum_type(db: Session, forum: Forum, user: User) -> bool:
    if _is_open_club_forum(forum):
        # Every eligible student from the same college may access the Open Club Forum;
        # faculty and college_admin may NEVER discover, view, or participate in it.
        return user.role == "student"
    if forum.forum_type == "college_faculty":
        if user.role == "college_admin":
            return True
        if user.role == "faculty":
            return _has_any_active_faculty_coordinator_appointment(db, forum.college_id, user.id)
        return False
    if forum.forum_type == "faculty_advisors":
        if forum.club_id is None or user.role not in ("faculty", "college_admin"):
            return False
        roles = get_active_roles(db, forum.club_id, forum.college_id, user.id, user_role=user.role)
        return bool(roles & {"faculty_coordinator", "faculty_advisor"})
    if forum.forum_type == "faculty_coordinators":
        if forum.club_id is None:
            return False
        if user.role in ("faculty", "college_admin"):
            roles = get_active_roles(db, forum.club_id, forum.college_id, user.id, user_role=user.role)
            return bool(roles & {"faculty_coordinator", "faculty_advisor"})
        if user.role == "student":
            roles = get_active_roles(db, forum.club_id, forum.college_id, user.id, user_role=user.role)
            return "club_head" in roles
        return False
    if forum.forum_type == "club_members":
        if forum.club_id is None:
            return False
        roles = get_active_roles(db, forum.club_id, forum.college_id, user.id, user_role=user.role)
        return bool(roles)
    return True


def _require_forum_participant(
    db: Session,
    forum: Forum,
    user: User,
) -> tuple[ForumMember | None, bool]:
    mem = _is_forum_member(db, forum, user)
    admin = _is_club_admin(db, forum, user)
    if mem is None and not admin:
        if forum.visibility == "private_hidden":
            raise HTTPException(status_code=404, detail="Forum not found")
        if _is_open_club_forum(forum):
            raise HTTPException(
                status_code=403,
                detail="Join this Open Club Forum before reading or posting messages.",
            )
        raise HTTPException(status_code=403, detail="Access denied to forum.")
    return mem, admin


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


@router.get("/forums/my/faculty-coordination")
def list_my_faculty_coordination_forums(
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Return clubs the caller actively coordinates/advises (or leads as club_head) with their Faculty Coordination Forum.

    Enables direct navigation when the caller has 1 club, or a scoped club selector when >1.
    Never creates duplicate forums and never exposes unrelated clubs.
    """
    from app.models.stage2 import Club, ClubRole

    assert user.college_id is not None
    allowed_club_roles = (
        ("faculty_coordinator", "faculty_advisor")
        if user.role in ("faculty", "college_admin")
        else ("club_head",)
    )
    role_rows = (
        db.query(ClubRole.club_id, Club.name, Club.category, ClubRole.role)
        .join(Club, (Club.id == ClubRole.club_id) & (Club.college_id == ClubRole.college_id))
        .filter(
            ClubRole.college_id == user.college_id,
            ClubRole.user_id == user.id,
            ClubRole.removed_at.is_(None),
            ClubRole.role.in_(allowed_club_roles),
        )
        .order_by(Club.name.asc())
        .all()
    )
    club_map: dict[UUID, dict] = {}
    for cid, cname, ccat, rname in role_rows:
        entry = club_map.setdefault(
            cid,
            {"club_id": str(cid), "club_name": cname, "category": ccat, "roles": []},
        )
        if rname not in entry["roles"]:
            entry["roles"].append(rname)

    items = []
    for cid, info in club_map.items():
        f = (
            db.query(Forum)
            .filter(
                Forum.college_id == user.college_id,
                Forum.club_id == cid,
                Forum.forum_type == "faculty_coordinators",
            )
            .order_by(Forum.created_at.asc())
            .first()
        )
        unread = 0
        mem_count = 0
        if f is not None:
            cursor = (
                db.query(ChatReadCursor.last_read_at)
                .filter(
                    ChatReadCursor.user_id == user.id,
                    ChatReadCursor.scope_type == "forum",
                    ChatReadCursor.scope_id == f.id,
                )
                .scalar()
            )
            uq = db.query(ChatMessage.id).filter(
                ChatMessage.college_id == user.college_id,
                ChatMessage.forum_id == f.id,
                ChatMessage.is_deleted.is_(False),
                ChatMessage.sender_user_id != user.id,
            )
            if cursor is not None:
                uq = uq.filter(ChatMessage.created_at > cursor)
            unread = uq.count()
            mem_count = (
                db.query(ForumMember.user_id)
                .filter(ForumMember.college_id == user.college_id, ForumMember.forum_id == f.id)
                .count()
            )
        f_adv = (
            db.query(Forum)
            .filter(
                Forum.college_id == user.college_id,
                Forum.club_id == cid,
                Forum.forum_type == "faculty_advisors",
            )
            .order_by(Forum.created_at.asc())
            .first()
            if user.role in ("faculty", "college_admin")
            else None
        )
        items.append(
            {
                **info,
                "forum_id": str(f.id) if f else None,
                "forum_name": f.name if f else None,
                "faculty_advisors_forum_id": str(f_adv.id) if f_adv else None,
                "faculty_advisors_forum_name": f_adv.name if f_adv else None,
                "member_count": mem_count,
                "unread_count": unread,
            }
        )
    return items


@router.get("/forums")
def list_forums(
    club_id: UUID = Query(...),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    rows = db.query(Forum).filter(Forum.college_id == user.college_id, Forum.club_id == club_id).order_by(Forum.created_at.asc()).all()
    out = []
    for f in rows:
        if not _can_access_forum_type(db, f, user):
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
                "is_member": mem is not None,
                "is_admin": admin or (mem is not None and mem.role == "admin"),
                "can_join_open": bool(_is_open_club_forum(f) and user.role == "student" and mem is None),
                "unread_count": unread_q.count() if (mem is not None or admin) else 0,
            }
        )
    return out


@router.post("/forums", status_code=status.HTTP_201_CREATED)
def create_forum(body: ForumCreateRequest, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    club = get_club_in_college(db, body.club_id, user)
    if not (is_college_admin_for_college(user, club.college_id) and body.visibility != "public"):
        club, _ = require_club_capability(db, body.club_id, user, ClubCapability.MANAGE_FORUMS)
    from app.core.database import temporary_system_rls_context

    if body.visibility == "public":
        with temporary_system_rls_context(db):
            existing_open = (
                db.query(Forum.id)
                .filter(
                    Forum.college_id == club.college_id,
                    Forum.club_id == club.id,
                    Forum.forum_type == "general",
                    Forum.visibility == "public",
                )
                .first()
            )
        if existing_open is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Every club may have only one Open Club Forum.",
            )
    f = Forum(
        college_id=club.college_id,
        club_id=club.id,
        name=moderate_str(body.name.strip()),
        description=moderate_str(body.description),
        visibility=body.visibility,
        posting_policy=body.posting_policy,
        created_by_user_id=user.id,
    )
    db.add(f)
    if _is_open_club_forum(f):
        with temporary_system_rls_context(db):
            db.flush()
    else:
        db.flush()
    # Open Club Forums are student-only; never enroll faculty/college_admin as forum members.
    if not (_is_open_club_forum(f) and user.role in ("faculty", "college_admin")):
        db.add(ForumMember(college_id=club.college_id, forum_id=f.id, user_id=user.id, role="admin"))
    write_audit(db, action="forum.created", entity_type="forum", entity_id=f.id, actor_user_id=user.id, college_id=club.college_id)
    out = {"id": str(f.id), "club_id": str(f.club_id), "name": f.name, "visibility": f.visibility, "posting_policy": f.posting_policy}
    db.commit()
    return out


@router.post("/forums/{forum_id}/join")
def join_public_forum(forum_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(db, f, user) or (f.visibility == "private_hidden" and not _is_club_admin(db, f, user)):
        raise HTTPException(status_code=404, detail="Forum not found")
    if not _is_open_club_forum(f):
        raise HTTPException(
            status_code=403,
            detail="Self-joining restricted forums is not allowed. Authorised assignment or invitation is required.",
        )
    if user.role != "student":
        raise HTTPException(
            status_code=403,
            detail="Only eligible students of the same college may join Open Club Forums as ordinary members.",
        )
    if _is_forum_member(db, f, user) is None:
        db.add(ForumMember(college_id=f.college_id, forum_id=f.id, user_id=user.id, role="member"))
        write_audit(
            db,
            action="forum.member_joined",
            entity_type="forum",
            entity_id=f.id,
            actor_user_id=user.id,
            college_id=f.college_id,
            metadata={"forum_type": f.forum_type, "visibility": f.visibility},
        )
        _cid, _fid, _uid = f.college_id, f.id, user.id
        db.commit()
        emit_sync(college_id=_cid, domains=("forums",), user_ids=(_uid,))
    return {"forum_id": str(forum_id), "joined": True}


@router.post("/forums/{forum_id}/leave")
async def leave_public_forum(
    forum_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Allow a student to leave an Open Club Forum without affecting any club membership or role."""
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(db, f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    if not _is_open_club_forum(f):
        raise HTTPException(
            status_code=403,
            detail="You cannot self-leave a restricted forum. Position changes manage restricted access.",
        )
    deleted = (
        db.query(ForumMember)
        .filter(
            ForumMember.college_id == f.college_id,
            ForumMember.forum_id == f.id,
            ForumMember.user_id == user.id,
        )
        .delete()
    )
    if deleted:
        write_audit(
            db,
            action="forum.member_left",
            entity_type="forum",
            entity_id=f.id,
            actor_user_id=user.id,
            college_id=f.college_id,
            metadata={"forum_type": f.forum_type, "visibility": f.visibility},
        )
    _cid, _uid = f.college_id, user.id
    db.commit()
    await hub.disconnect_user(f"forum:{forum_id}", _uid)
    emit_sync(college_id=_cid, domains=("forums",), user_ids=(_uid,))
    return {"forum_id": str(forum_id), "left": True}


@router.post("/forums/{forum_id}/invites", status_code=status.HTTP_201_CREATED)
def create_invite(forum_id: UUID, body: InviteCreateRequest, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(db, f, user):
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
    write_audit(
        db,
        action="forum.invite_created",
        entity_type="forum_invite",
        entity_id=inv.id,
        actor_user_id=user.id,
        college_id=f.college_id,
        metadata={"forum_id": str(f.id), "ttl_hours": body.ttl_hours},
    )
    out = {"id": str(inv.id), "code": inv.code, "expires_at": inv.expires_at.isoformat()}
    db.commit()
    return out


@router.post("/forums/invites/{invite_id}/revoke")
def revoke_invite(invite_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    inv = db.query(ForumInvite).filter(ForumInvite.id == invite_id, ForumInvite.college_id == user.college_id).first()
    if inv is None:
        raise HTTPException(status_code=404, detail="Invite not found")
    f = db.query(Forum).filter(Forum.id == inv.forum_id).one()
    if not _can_access_forum_type(db, f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    if not _is_club_admin(db, f, user):
        raise HTTPException(status_code=403, detail="Forum admin access required.")
    inv.is_revoked = True
    write_audit(
        db,
        action="forum.invite_revoked",
        entity_type="forum_invite",
        entity_id=inv.id,
        actor_user_id=user.id,
        college_id=f.college_id,
        metadata={"forum_id": str(f.id)},
    )
    db.commit()
    return {"id": str(invite_id), "is_revoked": True}


@router.post("/forums/{forum_id}/invitations", status_code=status.HTTP_201_CREATED)
def send_forum_invitation(
    forum_id: UUID,
    body: ForumInvitationCreateRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Send a recipient-specific forum invitation (replaces shareable codes)."""
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(db, f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    if not _is_club_admin(db, f, user):
        raise HTTPException(status_code=403, detail="Forum admin access required.")
    if body.target_user_id == user.id:
        raise HTTPException(status_code=409, detail="Cannot invite yourself.")
    target = (
        db.query(User)
        .filter(User.id == body.target_user_id, User.college_id == f.college_id, User.status == "active")
        .first()
    )
    if target is None:
        raise HTTPException(status_code=404, detail="Target user not found in your college.")
    if f.forum_type == "college_faculty" and target.role not in ("faculty", "college_admin"):
        raise HTTPException(status_code=403, detail="Only faculty or college administrators may be invited here.")
    if f.forum_type == "faculty_coordinators":
        target_is_club_head = (
            target.role == "student"
            and f.club_id is not None
            and "club_head" in get_active_roles(db, f.club_id, f.college_id, target.id, user_role=target.role)
        )
        if target.role not in ("faculty", "college_admin") and not target_is_club_head:
            raise HTTPException(
                status_code=403,
                detail="Only active faculty coordinators, advisors, or club heads may be invited to this forum.",
            )

    inv = ForumInvite(
        college_id=f.college_id,
        forum_id=f.id,
        code=secrets.token_urlsafe(12),
        target_user_id=target.id,
        status="pending",
        club_id=f.club_id,
        vertical_id=body.vertical_id or f.team_id,
        expires_at=datetime.now(UTC) + timedelta(hours=body.ttl_hours),
        created_by_user_id=user.id,
    )
    db.add(inv)
    db.flush()
    notify_user(
        db,
        user_id=target.id,
        college_id=f.college_id,
        category="forum_invite",
        title=f"Forum Invitation: {f.name}",
        body=f"{user.name} invited you to join the '{f.name}' forum.",
        data={"forum_id": str(f.id), "invite_id": str(inv.id)},
    )
    write_audit(
        db,
        action="forum.invitation_sent",
        entity_type="forum_invite",
        entity_id=inv.id,
        actor_user_id=user.id,
        college_id=f.college_id,
        metadata={"forum_id": str(f.id), "target_user_id": str(target.id)},
    )
    out = {
        "id": str(inv.id),
        "forum_id": str(f.id),
        "target_user_id": str(target.id),
        "status": inv.status,
        "expires_at": inv.expires_at.isoformat(),
    }
    db.commit()
    return out


@router.get("/forums/my/invitations")
def list_my_forum_invitations(
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(ForumInvite, Forum.name, User.name)
        .join(Forum, Forum.id == ForumInvite.forum_id)
        .join(User, User.id == ForumInvite.created_by_user_id)
        .filter(
            ForumInvite.college_id == user.college_id,
            ForumInvite.target_user_id == user.id,
        )
        .order_by(ForumInvite.created_at.desc())
        .all()
    )
    now = datetime.now(UTC)
    return [
        {
            "id": str(inv.id),
            "forum_id": str(inv.forum_id),
            "forum_name": fname,
            "from_name": from_name,
            "status": inv.status,
            "is_revoked": inv.is_revoked,
            "is_expired": (inv.expires_at.replace(tzinfo=UTC) if inv.expires_at.tzinfo is None else inv.expires_at) <= now,
            "expires_at": inv.expires_at.isoformat(),
            "created_at": inv.created_at.isoformat(),
        }
        for inv, fname, from_name in rows
    ]


@router.post("/forums/invitations/{invite_id}/respond")
def respond_forum_invitation(
    invite_id: UUID,
    body: ForumInvitationRespondRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    inv = (
        db.query(ForumInvite)
        .filter(
            ForumInvite.id == invite_id,
            ForumInvite.college_id == user.college_id,
            ForumInvite.target_user_id == user.id,
        )
        .with_for_update()
        .first()
    )
    if inv is None or inv.is_revoked:
        raise HTTPException(status_code=404, detail="Forum invitation not found or revoked.")
    if inv.status != "pending":
        raise HTTPException(status_code=409, detail=f"Invitation is already {inv.status}.")
    exp = inv.expires_at.replace(tzinfo=UTC) if inv.expires_at.tzinfo is None else inv.expires_at
    if exp <= datetime.now(UTC):
        raise HTTPException(status_code=409, detail="Invitation has expired.")
    f = db.query(Forum).filter(Forum.id == inv.forum_id, Forum.college_id == user.college_id).first()
    if f is None:
        raise HTTPException(status_code=404, detail="Forum not found.")
    if body.decision == "accepted" and not _can_access_forum_type(db, f, user):
        raise HTTPException(status_code=403, detail="You are not eligible for this forum.")

    now = datetime.now(UTC)
    inv.status = body.decision
    inv.responded_at = now
    if body.decision == "accepted" and _is_forum_member(db, f, user) is None:
        db.add(ForumMember(college_id=f.college_id, forum_id=f.id, user_id=user.id, role="member"))
    write_audit(
        db,
        action=f"forum.invitation_{body.decision}",
        entity_type="forum_invite",
        entity_id=inv.id,
        actor_user_id=user.id,
        college_id=f.college_id,
        metadata={"forum_id": str(f.id)},
    )
    out = {"id": str(inv.id), "forum_id": str(f.id), "status": inv.status}
    db.commit()
    return out


@router.post("/forums/join-by-invite")
def join_by_invite(code: str = Query(..., min_length=4), user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    raise HTTPException(
        status_code=status.HTTP_410_GONE,
        detail="Shareable invite codes are disabled for restricted forums. Use recipient-specific invitations instead.",
    )


@router.get("/forums/{forum_id}/moderators")
def list_forum_moderators(
    forum_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(db, f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    if not _is_club_admin(db, f, user):
        raise HTTPException(status_code=403, detail="Forum admin access required.")
    rows = (
        db.query(ForumModerator, User.name, User.email)
        .join(User, User.id == ForumModerator.user_id)
        .filter(
            ForumModerator.college_id == f.college_id,
            ForumModerator.forum_id == f.id,
            ForumModerator.revoked_at.is_(None),
        )
        .all()
    )
    return [
        {
            "user_id": str(m.user_id),
            "name": uname,
            "email": uemail,
            "reason": m.reason,
            "granted_at": m.granted_at.isoformat(),
        }
        for m, uname, uemail in rows
    ]


@router.post("/forums/{forum_id}/moderators", status_code=status.HTTP_201_CREATED)
def grant_forum_moderator(
    forum_id: UUID,
    body: ForumModeratorGrantRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _is_open_club_forum(f):
        raise HTTPException(status_code=404, detail="Open Club Forum not found.")
    if f.club_id is None:
        raise HTTPException(status_code=404, detail="Club forum not found.")
    roles = get_active_roles(db, f.club_id, f.college_id, user.id, user_role=user.role)
    if user.role != "student" or "club_head" not in roles:
        raise HTTPException(status_code=403, detail="Only student club heads may grant Open Club Forum moderation rights.")
    target = (
        db.query(User)
        .filter(User.id == body.user_id, User.college_id == f.college_id, User.status == "active")
        .first()
    )
    if target is None:
        raise HTTPException(status_code=404, detail="Active user not found in your college.")

    existing = (
        db.query(ForumModerator)
        .filter(ForumModerator.forum_id == f.id, ForumModerator.user_id == target.id)
        .first()
    )
    now = datetime.now(UTC)
    if existing is None:
        db.add(
            ForumModerator(
                college_id=f.college_id,
                forum_id=f.id,
                user_id=target.id,
                granted_by_user_id=user.id,
                reason=body.reason.strip() or None,
                granted_at=now,
            )
        )
    else:
        existing.revoked_at = None
        existing.revoked_by_user_id = None
        existing.granted_by_user_id = user.id
        existing.reason = body.reason.strip() or None
        existing.granted_at = now
    write_audit(
        db,
        action="forum.moderator_granted",
        entity_type="forum",
        entity_id=f.id,
        actor_user_id=user.id,
        college_id=f.college_id,
        metadata={"moderator_user_id": str(target.id), "reason": body.reason.strip()},
    )
    _cid, _uid = f.college_id, target.id
    db.commit()
    emit_sync(college_id=_cid, domains=("forums",), user_ids=(_uid,))
    return {"forum_id": str(f.id), "user_id": str(target.id), "granted": True}


@router.delete("/forums/{forum_id}/moderators/{mod_user_id}")
async def revoke_forum_moderator(
    forum_id: UUID,
    mod_user_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _is_open_club_forum(f) or f.club_id is None:
        raise HTTPException(status_code=404, detail="Open Club Forum not found.")
    roles = get_active_roles(db, f.club_id, f.college_id, user.id, user_role=user.role)
    if user.role != "student" or "club_head" not in roles:
        raise HTTPException(status_code=403, detail="Only student club heads may revoke Open Club Forum moderation rights.")
    mod = (
        db.query(ForumModerator)
        .filter(
            ForumModerator.forum_id == f.id,
            ForumModerator.user_id == mod_user_id,
            ForumModerator.revoked_at.is_(None),
        )
        .first()
    )
    if mod is None:
        raise HTTPException(status_code=404, detail="Active forum moderator not found.")
    mod.revoked_at = datetime.now(UTC)
    mod.revoked_by_user_id = user.id
    write_audit(
        db,
        action="forum.moderator_revoked",
        entity_type="forum",
        entity_id=f.id,
        actor_user_id=user.id,
        college_id=f.college_id,
        metadata={"moderator_user_id": str(mod_user_id)},
    )
    _cid = f.college_id
    db.commit()
    if _is_forum_member(db, f, db.query(User).filter(User.id == mod_user_id).one()) is None:
        await hub.disconnect_user(f"forum:{f.id}", mod_user_id)
    emit_sync(college_id=_cid, domains=("forums",), user_ids=(mod_user_id,))
    return {"forum_id": str(f.id), "user_id": str(mod_user_id), "revoked": True}


@router.delete("/forums/{forum_id}/members/{member_user_id}")
async def remove_forum_member(forum_id: UUID, member_user_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(db, f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    if not _is_club_admin(db, f, user):
        raise HTTPException(status_code=403, detail="Forum admin access required.")
    deleted = (
        db.query(ForumMember)
        .filter(ForumMember.forum_id == f.id, ForumMember.user_id == member_user_id)
        .delete()
    )
    if deleted:
        write_audit(
            db,
            action="forum.member_removed",
            entity_type="forum",
            entity_id=f.id,
            actor_user_id=user.id,
            college_id=f.college_id,
            metadata={"removed_user_id": str(member_user_id)},
        )
    _cid = f.college_id
    db.commit()
    await hub.disconnect_user(f"forum:{f.id}", member_user_id)
    emit_sync(college_id=_cid, domains=("forums",), user_ids=(member_user_id,))
    return {"removed": True}


@router.post("/forums/{forum_id}/read")
def mark_forum_read(forum_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    assert user.college_id is not None
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == user.college_id).first()
    if f is None or not _can_access_forum_type(db, f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    _require_forum_participant(db, f, user)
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
    if f is None or not _can_access_forum_type(db, f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    _require_forum_participant(db, f, user)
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
    if f is None or not _can_access_forum_type(db, f, user):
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
    if f is None or not _can_access_forum_type(db, f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    _require_forum_participant(db, f, user)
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
    if f is None or not _can_access_forum_type(db, f, user):
        raise HTTPException(status_code=404, detail="Forum not found")
    mem, admin = _require_forum_participant(db, f, user)
    if f.posting_policy == "admins_only" and not admin and not (mem and mem.role == "admin"):
        raise HTTPException(status_code=403, detail="Only forum admins can post in this forum.")

    if body.client_msg_id:
        existing = db.query(ChatMessage).filter(
            ChatMessage.sender_user_id == user.id, ChatMessage.client_msg_id == body.client_msg_id
        ).first()
        if existing is not None:
            return {"id": str(existing.id), "sender_user_id": str(user.id), "sender_name": user.name, "body": existing.body, "created_at": existing.created_at.isoformat(), "deduplicated": True}

    msg = ChatMessage(college_id=f.college_id, forum_id=f.id, sender_user_id=user.id, client_msg_id=body.client_msg_id, body=moderate_str(body.body.strip()))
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
    # Re-bind with authoritative DB role so stale tokens cannot bypass Open Club Forum RLS.
    set_rls_context(db, college_id=user.college_id, current_user_id=user.id, current_user_role=user.role)
    f = db.query(Forum).filter(Forum.id == forum_id, Forum.college_id == cid).first()
    if f is None or not _can_access_forum_type(db, f, user):
        await ws.close(code=4403 if f is not None else 4404)
        return
    if _is_forum_member(db, f, user) is None and not _is_club_admin(db, f, user):
        await ws.close(code=4403)
        return
    room = f"forum:{forum_id}"
    await hub.connect(room, ws, user_id=uid, session_id=sid)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        hub.disconnect(room, ws)


# --- User Blocking (enforced across forums, DM requests, active DM threads & WebSockets) ---
@router.post("/social/blocks/{target_user_id}")
async def block_user(target_user_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    from app.models.stage4 import DmRequest, DmThread

    if target_user_id == user.id:
        raise HTTPException(status_code=409, detail="Cannot block yourself.")
    target = (
        db.query(User)
        .filter(User.id == target_user_id, User.college_id == user.college_id)
        .first()
    )
    if target is None:
        raise HTTPException(status_code=404, detail="User not found in your college.")
    if db.query(UserBlock).filter(UserBlock.blocker_user_id == user.id, UserBlock.blocked_user_id == target_user_id).first() is None:
        from app.api.dm import lock_dm_pair

        lock_dm_pair(db, user.college_id, user.id, target_user_id)
        db.add(UserBlock(college_id=user.college_id, blocker_user_id=user.id, blocked_user_id=target_user_id))
        # Cancel any pending DM requests between the pair immediately.
        db.query(DmRequest).filter(
            DmRequest.college_id == user.college_id,
            DmRequest.status == "pending",
            or_(
                (DmRequest.sender_user_id == user.id) & (DmRequest.recipient_user_id == target_user_id),
                (DmRequest.sender_user_id == target_user_id) & (DmRequest.recipient_user_id == user.id),
            ),
        ).update({"status": "cancelled", "responded_at": datetime.now(UTC)}, synchronize_session=False)
        write_audit(
            db,
            action="social.user_blocked",
            entity_type="user",
            entity_id=target_user_id,
            actor_user_id=user.id,
            college_id=user.college_id,
            metadata={"blocked_user_id": str(target_user_id)},
        )
        db.commit()
    # Immediately disconnect any active DM WebSocket between the two users.
    low_id, high_id = (user.id, target_user_id) if user.id < target_user_id else (target_user_id, user.id)
    th = (
        db.query(DmThread.id)
        .filter(
            DmThread.college_id == user.college_id,
            DmThread.user_low_id == low_id,
            DmThread.user_high_id == high_id,
        )
        .first()
    )
    if th is not None:
        await hub.disconnect_user(f"dm:{th[0]}", target_user_id)
        await hub.disconnect_user(f"dm:{th[0]}", user.id)
    return {"blocked": True}


@router.delete("/social/blocks/{target_user_id}")
def unblock_user(target_user_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    deleted = db.query(UserBlock).filter(UserBlock.blocker_user_id == user.id, UserBlock.blocked_user_id == target_user_id).delete()
    if deleted:
        write_audit(
            db,
            action="social.user_unblocked",
            entity_type="user",
            entity_id=target_user_id,
            actor_user_id=user.id,
            college_id=user.college_id,
            metadata={"unblocked_user_id": str(target_user_id)},
        )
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
