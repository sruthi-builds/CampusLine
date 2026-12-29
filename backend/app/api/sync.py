"""Live effective responsibilities API and authenticated cross-portal sync WebSocket."""

from __future__ import annotations

from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.core.database import SessionLocal, get_db, set_rls_context
from app.core.security import decode_access_token
from app.models.stage1 import CollegeAdminAppointment, User
from app.models.stage2 import Club, ClubRole, ClubRoleInvitation, ClubTeam, ClubTeamMember
from app.models.stage3 import Event, EventScanner
from app.services.club_authz import ClubCapability, get_effective_capabilities
from app.services.sync_hub import sync_hub

router = APIRouter(tags=["sync"])


@router.get("/auth/me/responsibilities")
def get_my_responsibilities(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Compute the caller's live, uncached effective responsibilities directly from PostgreSQL."""
    if user.college_id is None or user.role == "founder":
        return {
            "primary_role": user.role,
            "is_primary_college_admin": False,
            "club_roles": [],
            "vertical_memberships": [],
            "event_scanner_duties": [],
            "pending_role_invitations": 0,
            "pending_team_invitations": 0,
            "can_manage_any_events": False,
            "can_scan_any_events": False,
        }

    is_primary_admin = (
        user.role == "college_admin"
        and db.query(CollegeAdminAppointment.id)
        .filter(
            CollegeAdminAppointment.college_id == user.college_id,
            CollegeAdminAppointment.user_id == user.id,
            CollegeAdminAppointment.position == "primary_college_admin",
            CollegeAdminAppointment.status == "active",
        )
        .first()
        is not None
    )

    active_roles = (
        db.query(ClubRole, Club.name)
        .join(Club, (Club.id == ClubRole.club_id) & (Club.college_id == ClubRole.college_id))
        .filter(
            ClubRole.college_id == user.college_id,
            ClubRole.user_id == user.id,
            ClubRole.removed_at.is_(None),
        )
        .order_by(Club.name.asc(), ClubRole.role.asc())
        .all()
    )
    caps_cache: dict[UUID, set[ClubCapability]] = {}
    club_role_items = []
    for cr, cname in active_roles:
        if cr.club_id not in caps_cache:
            _, caps_cache[cr.club_id] = get_effective_capabilities(
                db, cr.club_id, user.college_id, user.id, user_role=user.role
            )
        club_role_items.append(
            {
                "id": str(cr.id),
                "club_id": str(cr.club_id),
                "club_name": cname,
                "role": cr.role,
                "custom_title": cr.custom_title,
                "delegated_permissions": sorted(k for k, v in (cr.permissions_json or {}).items() if v is True),
                "effective_capabilities": sorted(c.value for c in caps_cache[cr.club_id]),
            }
        )

    vertical_rows = (
        db.query(ClubTeamMember, ClubTeam, Club.name)
        .join(ClubTeam, (ClubTeam.id == ClubTeamMember.team_id) & (ClubTeam.college_id == ClubTeamMember.college_id))
        .join(Club, (Club.id == ClubTeam.club_id) & (Club.college_id == ClubTeam.college_id))
        .filter(
            ClubTeamMember.college_id == user.college_id,
            ClubTeamMember.user_id == user.id,
            ClubTeamMember.status == "accepted",
        )
        .order_by(Club.name.asc(), ClubTeam.name.asc())
        .all()
    )
    vertical_items = [
        {
            "team_id": str(tm.id),
            "team_name": tm.name,
            "club_id": str(tm.club_id),
            "club_name": cname,
            "position": mem.position,
            "forum_id": str(tm.forum_id) if tm.forum_id else None,
            "delegated_permissions": sorted(k for k, v in (mem.permissions_json or {}).items() if v is True),
        }
        for mem, tm, cname in vertical_rows
    ]

    scanner_rows = (
        db.query(EventScanner, Event, Club.name)
        .join(Event, (Event.id == EventScanner.event_id) & (Event.college_id == EventScanner.college_id))
        .join(Club, (Club.id == Event.club_id) & (Club.college_id == Event.college_id))
        .filter(
            EventScanner.college_id == user.college_id,
            EventScanner.user_id == user.id,
            EventScanner.revoked_at.is_(None),
            Event.is_cancelled.is_(False),
        )
        .order_by(Event.start_at.asc())
        .all()
    )
    scanner_items = []
    if user.role != "college_admin":
        scanner_items = [
            {
                "scanner_id": str(sc.id),
                "event_id": str(ev.id),
                "event_title": ev.title,
                "club_id": str(ev.club_id),
                "club_name": cname,
                "venue": ev.venue,
                "start_at": ev.start_at.isoformat(),
            }
            for sc, ev, cname in scanner_rows
        ]

    pending_role_invites = (
        db.query(ClubRoleInvitation.id)
        .filter(
            ClubRoleInvitation.college_id == user.college_id,
            ClubRoleInvitation.to_user_id == user.id,
            ClubRoleInvitation.status == "pending",
        )
        .count()
    )
    pending_team_invites = (
        db.query(ClubTeamMember.team_id)
        .filter(
            ClubTeamMember.college_id == user.college_id,
            ClubTeamMember.user_id == user.id,
            ClubTeamMember.status == "invited",
        )
        .count()
    )

    all_caps = set().union(*caps_cache.values()) if caps_cache else set()
    # Also include accepted vertical member delegated flags (even without an explicit ClubRole row)
    for vi in vertical_items:
        for perm in vi["delegated_permissions"]:
            if perm != ClubCapability.MANAGE_VERTICALS.value:
                try:
                    all_caps.add(ClubCapability(perm))
                except ValueError:
                    pass

    can_scan_any = user.role != "college_admin" and (
        ClubCapability.SCAN_QR in all_caps or len(scanner_items) > 0
    )
    can_manage_any_events = (
        user.role == "college_admin"
        or bool(all_caps & {ClubCapability.MANAGE_EVENTS, ClubCapability.CREATE_ACTIVITY})
        or can_scan_any
    )

    return {
        "primary_role": user.role,
        "is_primary_college_admin": is_primary_admin,
        "club_roles": club_role_items,
        "vertical_memberships": vertical_items,
        "event_scanner_duties": scanner_items,
        "pending_role_invitations": pending_role_invites,
        "pending_team_invitations": pending_team_invites,
        "can_manage_any_events": can_manage_any_events,
        "can_scan_any_events": can_scan_any,
    }


@router.websocket("/ws/sync")
async def sync_websocket(websocket: WebSocket):
    """Authenticated lightweight invalidation stream (verifies live non-revoked session)."""
    from datetime import UTC, datetime

    from app.models.stage1 import UserSession

    token = (websocket.query_params.get("token") or "").strip()
    if not token:
        await websocket.close(code=4401)
        return
    try:
        payload = decode_access_token(token)
        uid = UUID(str(payload["sub"]))
        sid = UUID(str(payload["sid"]))
    except (jwt.PyJWTError, KeyError, ValueError, TypeError):
        await websocket.close(code=4401)
        return

    college_id: UUID | None = None
    with SessionLocal() as db:
        set_rls_context(db, is_system=True)
        now = datetime.now(UTC)
        sess = db.query(UserSession).filter(UserSession.id == sid, UserSession.user_id == uid).first()
        if sess is None or sess.revoked_at is not None or (sess.expires_at if sess.expires_at.tzinfo else sess.expires_at.replace(tzinfo=UTC)) <= now:
            await websocket.close(code=4401)
            return
        u = db.query(User).filter(User.id == uid).first()
        if u is None or u.status != "active":
            await websocket.close(code=4403)
            return
        college_id = u.college_id

    await websocket.accept()
    sub = sync_hub.subscribe(websocket, college_id=college_id, user_id=uid, session_id=sid)
    try:
        await websocket.send_json({"type": "ready"})
        while True:
            msg = await websocket.receive_text()
            if msg == "ping":
                await websocket.send_text("pong")
    except WebSocketDisconnect:
        pass
    except (RuntimeError, OSError):
        pass
    finally:
        sync_hub.unsubscribe(sub)
