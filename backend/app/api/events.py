"""Stage 3 API: events, Ferris wheel discovery, bookmarks, teams, registrations, waitlists, sheets, QR/OD."""

from __future__ import annotations

import csv
import io
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.api.deps import require_college_member, require_faculty_or_admin, require_student
from app.core.config import get_settings
from app.core.database import (
    configure_mutation_timeouts,
    get_db,
    handle_pg_concurrency_error,
    temporary_system_rls_context,
)
from app.models.stage1 import EncryptedFile, IDVerification, StudentProfile, User
from app.models.stage2 import Club
from app.models.stage3 import (
    AttendanceRecord,
    AttendanceRejection,
    AttendanceSession,
    Event,
    EventBookmark,
    EventRegistration,
    EventScanner,
    EventTeam,
    EventTeamMember,
    PaymentOrder,
    QrTicket,
    RegistrationSheetVersion,
    WaitlistOffer,
)
from app.schemas.stage3 import (
    AttendanceRecordOut,
    AttendanceSessionCreateRequest,
    AttendanceSessionOut,
    EventCreateRequest,
    EventOut,
    EventRegisterRequest,
    EventTimeFilter,
    EventUpdateRequest,
    ManualAttendanceRequest,
    PaymentOrderOut,
    QrScanRequest,
    RegistrationOut,
    SheetRowEditRequest,
    SheetVersionOut,
    TeamCreateRequest,
    TeamJoinRequest,
    TeamOut,
)
from app.services.audit import notify_user, write_audit
from app.services.club_authz import (
    ClubCapability,
    get_effective_capabilities,
    require_club_capability,
    require_club_read_private,
)
from app.services.content_moderation import moderate_str
from app.services.file_storage import (
    EncryptedFileCorruptionError,
    EncryptedFileNotFoundError,
    EncryptedFileStorageError,
    encrypted_file_http_error,
    read_encrypted_file_with_audit,
)
from app.services.qr_signing import sign_ticket_payload, verify_ticket_payload
from app.services.razorpay_service import (
    RazorpayProviderError,
    create_razorpay_order,
    create_razorpay_refund,
    fetch_razorpay_payment_refunds,
)
from app.services.sync_hub import emit_sync

router = APIRouter(prefix="/events", tags=["events"])


def _escape_like(v: str) -> str:
    return v.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _csv_safe(v: object) -> str:
    """Prevent spreadsheet formula injection on exported CSV cells."""
    s = "" if v is None else str(v)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + s
    return s


def _active_seat_count(db: Session, event_id: UUID, college_id: UUID, now: datetime) -> int:
    return (
        db.query(func.count(EventRegistration.id))
        .filter(
            EventRegistration.college_id == college_id,
            EventRegistration.event_id == event_id,
            or_(
                EventRegistration.status == "confirmed",
                (EventRegistration.status == "pending_payment")
                & (
                    EventRegistration.reservation_expires_at.is_(None)
                    | (EventRegistration.reservation_expires_at > now)
                ),
                (EventRegistration.status == "waitlist_offered")
                & (
                    EventRegistration.reservation_expires_at.is_(None)
                    | (EventRegistration.reservation_expires_at > now)
                ),
            ),
        )
        .scalar()
        or 0
    )


def promote_next_waitlisted(db: Session, event: Event, now: datetime) -> EventRegistration | None:
    """Offer the next available seat to the earliest waitlisted registration (FIFO)."""
    if not event.waitlist_enabled or event.is_cancelled:
        return None
    taken = _active_seat_count(db, event.id, event.college_id, now)
    if taken >= event.capacity:
        return None
    next_reg = (
        db.query(EventRegistration)
        .filter(
            EventRegistration.college_id == event.college_id,
            EventRegistration.event_id == event.id,
            EventRegistration.status == "waitlisted",
        )
        .order_by(EventRegistration.created_at.asc(), EventRegistration.id.asc())
        .with_for_update()
        .first()
    )
    if next_reg is None:
        return None

    settings = get_settings()
    expires = now + timedelta(minutes=settings.waitlist_offer_minutes)
    next_reg.status = "waitlist_offered"
    next_reg.reservation_expires_at = expires
    db.add(
        WaitlistOffer(
            college_id=event.college_id,
            event_id=event.id,
            registration_id=next_reg.id,
            status="offered",
            expires_at=expires,
        )
    )
    notify_user(
        db,
        user_id=next_reg.user_id,
        college_id=event.college_id,
        category="event_waitlist",
        title=f"Seat offered: {event.title}",
        body=f"A seat opened up for {event.title}. Accept your offer before it expires.",
        data={"event_id": str(event.id), "registration_id": str(next_reg.id)},
    )
    write_audit(
        db,
        action="event.waitlist_offered",
        entity_type="event_registration",
        entity_id=next_reg.id,
        college_id=event.college_id,
        metadata={"event_id": str(event.id)},
    )
    return next_reg


def _issue_qr_ticket(db: Session, reg: EventRegistration) -> QrTicket:
    existing = (
        db.query(QrTicket)
        .filter(QrTicket.college_id == reg.college_id, QrTicket.registration_id == reg.id)
        .first()
    )
    if existing is not None:
        existing.is_revoked = False
        return existing
    payload = sign_ticket_payload(reg.id, reg.event_id, reg.user_id)
    ticket = QrTicket(
        college_id=reg.college_id,
        event_id=reg.event_id,
        registration_id=reg.id,
        user_id=reg.user_id,
        qr_payload=payload,
    )
    db.add(ticket)
    return ticket


def _serialize_event(
    db: Session,
    event: Event,
    *,
    club_name: str | None,
    user: User,
    now: datetime,
) -> EventOut:
    taken = _active_seat_count(db, event.id, event.college_id, now)
    wl_count = (
        db.query(func.count(EventRegistration.id))
        .filter(
            EventRegistration.college_id == event.college_id,
            EventRegistration.event_id == event.id,
            EventRegistration.status == "waitlisted",
        )
        .scalar()
        or 0
    )
    bookmarked = (
        db.query(EventBookmark.event_id)
        .filter(
            EventBookmark.college_id == event.college_id,
            EventBookmark.event_id == event.id,
            EventBookmark.user_id == user.id,
        )
        .first()
        is not None
    )
    my_reg = (
        db.query(EventRegistration.id, EventRegistration.status)
        .filter(
            EventRegistration.college_id == event.college_id,
            EventRegistration.event_id == event.id,
            EventRegistration.user_id == user.id,
            EventRegistration.status.in_(("pending_payment", "confirmed", "waitlisted", "waitlist_offered")),
        )
        .first()
    )
    return EventOut(
        id=event.id,
        college_id=event.college_id,
        club_id=event.club_id,
        club_name=club_name,
        parent_event_id=event.parent_event_id,
        title=event.title,
        description=event.description,
        category=event.category,
        venue=event.venue,
        delivery_mode=event.delivery_mode,  # type: ignore[arg-type]
        eligibility_text=event.eligibility_text or "",
        conflict_override_reason=event.conflict_override_reason,
        start_at=event.start_at,
        end_at=event.end_at,
        capacity=event.capacity,
        seats_taken=taken,
        seats_remaining=max(0, event.capacity - taken),
        waitlist_count=wl_count,
        price_paise=event.price_paise,
        currency=event.currency,
        is_team_event=event.is_team_event,
        team_min_size=event.team_min_size,
        team_max_size=event.team_max_size,
        waitlist_enabled=event.waitlist_enabled,
        od_eligible=event.od_eligible,
        refund_allowed=event.refund_allowed,
        refund_cutoff_hours=event.refund_cutoff_hours,
        is_published=event.is_published,
        is_cancelled=event.is_cancelled,
        accent_color=event.accent_color,
        form_schema_json=event.form_schema_json or [],
        tags=event.tags_json or [],
        external_reg_url=event.external_reg_url,
        reg_open_at=event.reg_open_at,
        reg_close_at=event.reg_close_at,
        has_poster=event.poster_file_id is not None,
        is_bookmarked=bookmarked,
        my_registration_status=my_reg[1] if my_reg else None,
        my_registration_id=my_reg[0] if my_reg else None,
        created_at=event.created_at,
    )


def _get_event_in_college(db: Session, event_id: UUID, user: User, *, lock: bool = False) -> Event:
    assert user.college_id is not None
    q = db.query(Event).filter(Event.id == event_id, Event.college_id == user.college_id)
    if lock:
        q = q.with_for_update()
    ev = q.first()
    if ev is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Event not found")
    return ev


def _serialize_reg(
    reg: EventRegistration,
    *,
    event_title: str | None,
    member: User,
    qr_payload: str | None = None,
    order: PaymentOrder | None = None,
) -> RegistrationOut:
    settings = get_settings()
    order_out = (
        PaymentOrderOut(
            id=order.id,
            registration_id=order.registration_id,
            provider=order.provider,
            provider_order_id=order.provider_order_id,
            amount_paise=order.amount_paise,
            currency=order.currency,
            status=order.status,
            razorpay_key_id=settings.razorpay_key_id or "rzp_test_unconfigured",
        )
        if order is not None
        else None
    )
    return RegistrationOut(
        id=reg.id,
        event_id=reg.event_id,
        event_title=event_title,
        user_id=reg.user_id,
        user_name=member.name,
        user_email=member.email,
        team_id=reg.team_id,
        status=reg.status,
        answers_json=reg.answers_json or {},
        sheet_notes=reg.sheet_notes,
        reservation_expires_at=reg.reservation_expires_at,
        amount_paise=reg.amount_paise,
        od_marked=reg.od_marked,
        qr_payload=qr_payload,
        payment_order=order_out,
        created_at=reg.created_at,
    )


@router.get("", response_model=list[EventOut])
def list_events(
    q: str = Query(default="", max_length=120),
    club_id: UUID | None = Query(default=None),
    category: str | None = Query(default=None, max_length=64),
    time_filter: EventTimeFilter = Query(default="all"),
    bookmarked_only: bool = Query(default=False),
    registered_only: bool = Query(default=False),
    include_drafts: bool = Query(default=False),
    include_completed: bool = Query(default=False),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """List published college events for the Ferris Wheel and Calendar (drafts only for club managers)."""
    assert user.college_id is not None
    now = datetime.now(UTC)

    query = (
        db.query(Event, Club.name)
        .join(Club, (Club.id == Event.club_id) & (Club.college_id == Event.college_id))
        .filter(Event.college_id == user.college_id)
    )
    if include_drafts:
        from app.models.stage2 import ClubRole

        managed_club_ids = [
            r[0]
            for r in db.query(ClubRole.club_id)
            .filter(
                ClubRole.college_id == user.college_id,
                ClubRole.user_id == user.id,
                ClubRole.removed_at.is_(None),
                ClubRole.role.in_(("faculty_coordinator", "faculty_advisor", "club_head", "senior_core", "junior_core", "custom")),
            )
            .all()
        ]
        if managed_club_ids:
            query = query.filter(or_(Event.is_published.is_(True), Event.club_id.in_(managed_club_ids)))
        else:
            query = query.filter(Event.is_published.is_(True))
    else:
        query = query.filter(Event.is_published.is_(True))
    if club_id is not None:
        query = query.filter(Event.club_id == club_id)
    if category and category.strip():
        query = query.filter(func.lower(Event.category) == category.strip().lower())
    search = q.strip()
    if search:
        pat = f"%{_escape_like(search)}%"
        query = query.filter(
            or_(
                Event.title.ilike(pat, escape="\\"),
                Event.description.ilike(pat, escape="\\"),
                Event.venue.ilike(pat, escape="\\"),
                Club.name.ilike(pat, escape="\\"),
            )
        )
    if time_filter == "today":
        end_today = now + timedelta(days=1)
        query = query.filter(Event.is_cancelled.is_(False), Event.end_at >= now, Event.start_at <= end_today)
    elif time_filter == "this_week":
        query = query.filter(Event.is_cancelled.is_(False), Event.end_at >= now, Event.start_at <= now + timedelta(days=7))
    elif time_filter == "later":
        query = query.filter(Event.is_cancelled.is_(False), Event.start_at > now + timedelta(days=7))
    elif not include_completed and not registered_only:
        # Active discovery excludes completed (end_at < now) and cancelled events while keeping
        # ongoing multi-day events (start_at <= now <= end_at) and upcoming events visible.
        query = query.filter(Event.is_cancelled.is_(False), Event.end_at >= now)
    if bookmarked_only:
        sub = db.query(EventBookmark.event_id).filter(
            EventBookmark.college_id == user.college_id, EventBookmark.user_id == user.id
        )
        query = query.filter(Event.id.in_(sub))
    if registered_only:
        sub = db.query(EventRegistration.event_id).filter(
            EventRegistration.college_id == user.college_id,
            EventRegistration.user_id == user.id,
            EventRegistration.status.in_(("pending_payment", "confirmed", "waitlisted", "waitlist_offered")),
        )
        query = query.filter(Event.id.in_(sub))

    rows = query.order_by(Event.start_at.asc(), Event.id.asc()).limit(100).all()
    return [_serialize_event(db, ev, club_name=cname, user=user, now=now) for ev, cname in rows]


def _find_event_conflicts(
    db: Session,
    *,
    college_id: UUID,
    club_id: UUID,
    venue: str,
    start_at: datetime,
    end_at: datetime,
    exclude_event_id: UUID | None = None,
    parent_event_id: UUID | None = None,
) -> list[dict]:
    """Detect overlapping events by venue, club, shared faculty coordinator, or main event."""
    from app.models.stage2 import ClubRole

    club_faculty_ids = {
        r[0]
        for r in db.query(ClubRole.user_id)
        .filter(
            ClubRole.college_id == college_id,
            ClubRole.club_id == club_id,
            ClubRole.role.in_(("faculty_coordinator", "faculty_advisor")),
            ClubRole.removed_at.is_(None),
        )
        .all()
    }
    shared_faculty_club_ids: set[UUID] = set()
    if club_faculty_ids:
        shared_faculty_club_ids = {
            r[0]
            for r in db.query(ClubRole.club_id)
            .filter(
                ClubRole.college_id == college_id,
                ClubRole.user_id.in_(club_faculty_ids),
                ClubRole.role.in_(("faculty_coordinator", "faculty_advisor")),
                ClubRole.removed_at.is_(None),
                ClubRole.club_id != club_id,
            )
            .all()
        }

    q = (
        db.query(Event, Club.name)
        .join(Club, (Club.id == Event.club_id) & (Club.college_id == Event.college_id))
        .filter(
            Event.college_id == college_id,
            Event.is_cancelled.is_(False),
            Event.start_at < end_at,
            Event.end_at > start_at,
        )
    )
    if exclude_event_id is not None:
        q = q.filter(Event.id != exclude_event_id)

    venue_norm = venue.strip().lower()
    conflicts: list[dict] = []
    for ev, cname in q.order_by(Event.start_at.asc()).all():
        reasons = []
        if ev.venue.strip().lower() == venue_norm and venue_norm != "online":
            reasons.append("same_venue")
        if ev.club_id == club_id:
            reasons.append("same_club")
        if ev.club_id in shared_faculty_club_ids:
            reasons.append("same_faculty_coordinator")
        if parent_event_id is not None and ev.id == parent_event_id:
            reasons.append("main_event_overlap")
        elif ev.parent_event_id is None and ev.club_id == club_id:
            reasons.append("main_event")
        if not reasons:
            reasons.append("overlapping_college_time")
        conflicts.append(
            {
                "event_id": str(ev.id),
                "title": ev.title,
                "club_name": cname,
                "venue": ev.venue,
                "start_at": ev.start_at.isoformat(),
                "end_at": ev.end_at.isoformat(),
                "reasons": reasons,
            }
        )

    from app.models.stage4 import Fest

    overlapping_fests = (
        db.query(Fest)
        .filter(
            Fest.college_id == college_id,
            Fest.start_at < end_at,
            Fest.end_at > start_at,
        )
        .order_by(Fest.start_at.asc())
        .all()
    )
    for fest in overlapping_fests:
        conflicts.append(
            {
                "event_id": str(fest.id),
                "title": f"Fest: {fest.name}",
                "club_name": "College Fest",
                "venue": "Campus-wide",
                "start_at": fest.start_at.isoformat(),
                "end_at": fest.end_at.isoformat(),
                "reasons": ["overlapping_fest"],
            }
        )
    return conflicts


@router.get("/check-conflicts")
def check_event_conflicts(
    club_id: UUID = Query(...),
    venue: str = Query(..., min_length=1, max_length=160),
    start_at: datetime = Query(...),
    end_at: datetime = Query(...),
    exclude_event_id: UUID | None = Query(default=None),
    parent_event_id: UUID | None = Query(default=None),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Non-blocking conflict checker for club, venue, faculty coordinator, and main event overlaps."""
    _club, caps = get_effective_capabilities(db, club_id, user.college_id, user.id, user_role=user.role)
    if user.role != "college_admin" and not (caps & {ClubCapability.MANAGE_EVENTS, ClubCapability.CREATE_ACTIVITY}):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing required club capability: manage_events or create_activity",
        )
    if end_at <= start_at:
        raise HTTPException(status_code=422, detail="end_at must be after start_at.")

    conflicts = _find_event_conflicts(
        db,
        college_id=user.college_id,
        club_id=club_id,
        venue=venue,
        start_at=start_at,
        end_at=end_at,
        exclude_event_id=exclude_event_id,
        parent_event_id=parent_event_id,
    )
    return {"has_conflicts": len(conflicts) > 0, "conflicts": conflicts}


def _has_active_event_scanner(db: Session, ev: Event, user: User) -> bool:
    if user.role == "college_admin" or user.status != "active":
        return False
    return (
        db.query(EventScanner.id)
        .filter(
            EventScanner.college_id == ev.college_id,
            EventScanner.event_id == ev.id,
            EventScanner.user_id == user.id,
            EventScanner.revoked_at.is_(None),
        )
        .first()
        is not None
    )


def _require_qr_scanner(db: Session, ev: Event, user: User) -> None:
    """Authorised event scanners only: explicit active `event_scanners` duty or explicit delegated `scan_qr`.

    College Administrators, Faculty Coordinators, Club Heads, and Vertical Members CANNOT scan
    or manually check in attendees by default.
    """
    if user.role == "college_admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                "College Administrators cannot scan QR tickets or perform event check-in. "
                "Only explicitly assigned event scanners may check in attendees."
            ),
        )
    if _has_active_event_scanner(db, ev, user):
        return
    require_club_capability(db, ev.club_id, user, ClubCapability.SCAN_QR)


@router.get("/my-scannable", response_model=list[EventOut])
def list_my_scannable_events(
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Return events the caller is explicitly authorised to scan QR tickets for (never college_admin)."""
    if user.role == "college_admin" or user.college_id is None:
        return []
    now = datetime.now(UTC)
    assigned_ids = {
        eid
        for (eid,) in db.query(EventScanner.event_id)
        .filter(
            EventScanner.college_id == user.college_id,
            EventScanner.user_id == user.id,
            EventScanner.revoked_at.is_(None),
        )
        .all()
    }
    from app.models.stage2 import ClubRole

    candidate_club_ids = {
        cid
        for (cid,) in db.query(ClubRole.club_id)
        .filter(
            ClubRole.college_id == user.college_id,
            ClubRole.user_id == user.id,
            ClubRole.removed_at.is_(None),
        )
        .all()
    }
    scan_club_ids: set[UUID] = set()
    for cid in candidate_club_ids:
        _, caps = get_effective_capabilities(db, cid, user.college_id, user.id, user_role=user.role)
        if ClubCapability.SCAN_QR in caps:
            scan_club_ids.add(cid)

    if not assigned_ids and not scan_club_ids:
        return []
    conds = []
    if assigned_ids:
        conds.append(Event.id.in_(assigned_ids))
    if scan_club_ids:
        conds.append(Event.club_id.in_(scan_club_ids))
    rows = (
        db.query(Event, Club.name)
        .join(Club, (Club.id == Event.club_id) & (Club.college_id == Event.college_id))
        .filter(Event.college_id == user.college_id, Event.is_cancelled.is_(False), or_(*conds))
        .order_by(Event.start_at.asc())
        .all()
    )
    return [_serialize_event(db, ev, club_name=cname, user=user, now=now) for ev, cname in rows]


def _event_attendance_count(db: Session, event_id: UUID, college_id: UUID) -> int:
    return (
        db.query(func.count(func.distinct(AttendanceRecord.registration_id)))
        .join(AttendanceSession, AttendanceSession.id == AttendanceRecord.session_id)
        .filter(
            AttendanceSession.event_id == event_id,
            AttendanceSession.college_id == college_id,
            AttendanceRecord.college_id == college_id,
        )
        .scalar()
        or 0
    )


@router.get("/faculty/activity-overview")
def get_faculty_activity_overview(
    user: User = Depends(require_faculty_or_admin),
    db: Session = Depends(get_db),
):
    """Club Activity Overview for Faculty Coordinators & Advisors (replaces Wallet for staff).

    Strictly scoped to the faculty member's actively coordinated/advised clubs.
    Never exposes personal wallet balances, payment IDs, amounts collected, or unrelated clubs' private data.
    """
    from app.models.stage2 import ClubRole
    from app.models.stage4 import Fest, FestPass, FestPassPurchase, FestSubEvent

    now = datetime.now(UTC)
    assert user.college_id is not None

    if user.role == "college_admin":
        club_rows = (
            db.query(Club)
            .filter(Club.college_id == user.college_id, Club.is_active.is_(True))
            .order_by(Club.name.asc())
            .all()
        )
        club_role_map: dict[UUID, list[str]] = {c.id: ["college_admin"] for c in club_rows}
    else:
        role_rows = (
            db.query(Club, ClubRole.role)
            .join(ClubRole, (ClubRole.club_id == Club.id) & (ClubRole.college_id == Club.college_id))
            .filter(
                Club.college_id == user.college_id,
                ClubRole.user_id == user.id,
                ClubRole.removed_at.is_(None),
                ClubRole.role.in_(("faculty_coordinator", "faculty_advisor")),
            )
            .order_by(Club.name.asc())
            .all()
        )
        seen_clubs: dict[UUID, Club] = {}
        club_role_map = {}
        for c, rname in role_rows:
            seen_clubs[c.id] = c
            club_role_map.setdefault(c.id, []).append(rname)
        club_rows = list(seen_clubs.values())

    managed_ids = [c.id for c in club_rows]
    events_out: list[dict] = []
    club_event_counts: dict[UUID, int] = {cid: 0 for cid in managed_ids}
    club_confirmed_counts: dict[UUID, int] = {cid: 0 for cid in managed_ids}
    club_upcoming_counts: dict[UUID, int] = {cid: 0 for cid in managed_ids}

    tot_confirmed = 0
    tot_pending_pay = 0
    tot_wl_offered = 0
    tot_waitlisted = 0
    tot_cancelled = 0
    tot_refunded = 0
    tot_attended = 0
    tot_od_marked = 0
    tot_records = 0

    if managed_ids:
        ev_rows = (
            db.query(Event, Club.name)
            .join(Club, (Club.id == Event.club_id) & (Club.college_id == Event.college_id))
            .filter(
                Event.college_id == user.college_id,
                Event.club_id.in_(managed_ids),
                Event.is_cancelled.is_(False),
            )
            .order_by(Event.start_at.asc())
            .limit(200)
            .all()
        )
        for ev, cname in ev_rows:
            statuses = [
                st
                for (st,) in db.query(EventRegistration.status)
                .filter(EventRegistration.college_id == ev.college_id, EventRegistration.event_id == ev.id)
                .all()
            ]
            confirmed = sum(1 for st in statuses if st == "confirmed")
            pending_pay = sum(1 for st in statuses if st == "pending_payment")
            wl_offered = sum(1 for st in statuses if st == "waitlist_offered")
            waitlisted = sum(1 for st in statuses if st == "waitlisted")
            cancelled = sum(1 for st in statuses if st in ("cancelled", "expired"))
            refunded = sum(1 for st in statuses if st == "refunded")
            attended = _event_attendance_count(db, ev.id, ev.college_id)
            od_marked_count = (
                db.query(func.count(EventRegistration.id))
                .filter(
                    EventRegistration.college_id == ev.college_id,
                    EventRegistration.event_id == ev.id,
                    EventRegistration.od_marked.is_(True),
                )
                .scalar()
                or 0
            )
            ev_end = ev.end_at.replace(tzinfo=UTC) if ev.end_at.tzinfo is None else ev.end_at
            is_upcoming = ev_end >= now

            club_event_counts[ev.club_id] = club_event_counts.get(ev.club_id, 0) + 1
            club_confirmed_counts[ev.club_id] = club_confirmed_counts.get(ev.club_id, 0) + confirmed
            if is_upcoming:
                club_upcoming_counts[ev.club_id] = club_upcoming_counts.get(ev.club_id, 0) + 1

            tot_confirmed += confirmed
            tot_pending_pay += pending_pay
            tot_wl_offered += wl_offered
            tot_waitlisted += waitlisted
            tot_cancelled += cancelled
            tot_refunded += refunded
            tot_attended += attended
            tot_od_marked += od_marked_count
            tot_records += len(statuses)

            events_out.append(
                {
                    "id": str(ev.id),
                    "title": ev.title,
                    "category": ev.category,
                    "club_id": str(ev.club_id),
                    "club_name": cname,
                    "venue": ev.venue,
                    "start_at": ev.start_at.isoformat(),
                    "end_at": ev.end_at.isoformat(),
                    "is_upcoming": is_upcoming,
                    "is_published": ev.is_published,
                    "is_paid": ev.price_paise > 0,
                    "od_eligible": ev.od_eligible,
                    "capacity": ev.capacity,
                    "confirmed_registrations": confirmed,
                    "attended_count": attended,
                    "od_marked_count": od_marked_count,
                    "pending_payment_registrations": pending_pay,
                    "waitlist_offered_registrations": wl_offered,
                    "waitlisted_registrations": waitlisted,
                    "cancelled_registrations": cancelled,
                    "refunded_registrations": refunded,
                    "total_registration_records": len(statuses),
                }
            )

    # College-wide published fests (aggregate pass counts only; zero payment amounts/student PII).
    fest_rows = (
        db.query(Fest)
        .filter(Fest.college_id == user.college_id, Fest.is_published.is_(True))
        .order_by(Fest.start_at.asc())
        .limit(50)
        .all()
    )
    fests_out: list[dict] = []
    for f in fest_rows:
        sub_ev_count = (
            db.query(func.count(FestSubEvent.event_id))
            .filter(FestSubEvent.college_id == f.college_id, FestSubEvent.fest_id == f.id)
            .scalar()
            or 0
        )
        pass_ids = [
            pid
            for (pid,) in db.query(FestPass.id)
            .filter(FestPass.college_id == f.college_id, FestPass.fest_id == f.id)
            .all()
        ]
        p_statuses: list[str] = []
        if pass_ids:
            p_statuses = [
                st
                for (st,) in db.query(FestPassPurchase.status)
                .filter(
                    FestPassPurchase.college_id == f.college_id,
                    FestPassPurchase.pass_id.in_(pass_ids),
                )
                .all()
            ]
        f_end = f.end_at.replace(tzinfo=UTC) if f.end_at.tzinfo is None else f.end_at
        fests_out.append(
            {
                "id": str(f.id),
                "name": f.name,
                "start_at": f.start_at.isoformat(),
                "end_at": f.end_at.isoformat(),
                "reg_close_at": f.reg_close_at.isoformat() if f.reg_close_at else None,
                "is_upcoming": f_end >= now,
                "is_published": f.is_published,
                "sub_event_count": sub_ev_count,
                "pass_confirmed": sum(1 for st in p_statuses if st == "confirmed"),
                "pass_pending_payment": sum(1 for st in p_statuses if st == "pending_payment"),
                "pass_cancelled": sum(1 for st in p_statuses if st in ("cancelled", "expired")),
                "pass_refunded": sum(1 for st in p_statuses if st == "refunded"),
            }
        )

    return {
        "coordinated_clubs": [
            {
                "id": str(c.id),
                "name": c.name,
                "category": c.category,
                "roles": sorted(set(club_role_map.get(c.id, []))),
                "event_count": club_event_counts.get(c.id, 0),
                "upcoming_event_count": club_upcoming_counts.get(c.id, 0),
                "confirmed_registrations": club_confirmed_counts.get(c.id, 0),
            }
            for c in club_rows
        ],
        "totals": {
            "clubs_count": len(club_rows),
            "events_count": len(events_out),
            "upcoming_events_count": sum(1 for e in events_out if e["is_upcoming"]),
            "fests_count": len(fests_out),
            "confirmed_registrations": tot_confirmed,
            "pending_payment_registrations": tot_pending_pay,
            "waitlist_offered_registrations": tot_wl_offered,
            "waitlisted_registrations": tot_waitlisted,
            "cancelled_registrations": tot_cancelled,
            "refunded_registrations": tot_refunded,
            "attended_count": tot_attended,
            "od_marked_count": tot_od_marked,
            "total_registration_records": tot_records,
        },
        "events": events_out,
        "fests": fests_out,
    }


@router.get("/admin/overview")
def list_events_registration_overview(
    user: User = Depends(require_faculty_or_admin),
    db: Session = Depends(get_db),
):
    """Aggregate registration & attendance counts for college events (no amounts collected or student payment details)."""
    from app.models.stage2 import ClubRole

    q = (
        db.query(Event, Club.name)
        .join(Club, (Club.id == Event.club_id) & (Club.college_id == Event.college_id))
        .filter(Event.college_id == user.college_id, Event.is_cancelled.is_(False))
    )
    if user.role != "college_admin":
        managed_club_ids = [
            cid
            for (cid,) in db.query(ClubRole.club_id)
            .filter(
                ClubRole.college_id == user.college_id,
                ClubRole.user_id == user.id,
                ClubRole.removed_at.is_(None),
                ClubRole.role.in_(("faculty_coordinator", "faculty_advisor")),
            )
            .all()
        ]
        if not managed_club_ids:
            return []
        q = q.filter(Event.club_id.in_(managed_club_ids))

    rows = q.order_by(Event.start_at.asc()).limit(100).all()
    out = []
    for ev, club_name in rows:
        statuses = [
            s
            for (s,) in db.query(EventRegistration.status)
            .filter(EventRegistration.college_id == ev.college_id, EventRegistration.event_id == ev.id)
            .all()
        ]
        confirmed = sum(1 for st in statuses if st == "confirmed")
        pending_payment = sum(1 for st in statuses if st == "pending_payment")
        waitlist_offered = sum(1 for st in statuses if st == "waitlist_offered")
        waitlisted = sum(1 for st in statuses if st == "waitlisted")
        cancelled = sum(1 for st in statuses if st in ("cancelled", "expired"))
        refunded = sum(1 for st in statuses if st == "refunded")
        attended = _event_attendance_count(db, ev.id, ev.college_id)
        od_marked_count = (
            db.query(func.count(EventRegistration.id))
            .filter(
                EventRegistration.college_id == ev.college_id,
                EventRegistration.event_id == ev.id,
                EventRegistration.od_marked.is_(True),
            )
            .scalar()
            or 0
        )
        out.append(
            {
                "id": str(ev.id),
                "title": ev.title,
                "club_id": str(ev.club_id),
                "club_name": club_name,
                "venue": ev.venue,
                "start_at": ev.start_at.isoformat(),
                "end_at": ev.end_at.isoformat(),
                "capacity": ev.capacity,
                "is_paid": ev.price_paise > 0,
                "is_published": ev.is_published,
                "od_eligible": ev.od_eligible,
                "confirmed_registrations": confirmed,
                "attended_count": attended,
                "od_marked_count": od_marked_count,
                "pending_payment_registrations": pending_payment,
                "waitlist_offered_registrations": waitlist_offered,
                "pending_registrations": pending_payment + waitlist_offered,
                "waitlisted_registrations": waitlisted,
                "cancelled_registrations": cancelled,
                "refunded_registrations": refunded,
                "total_registration_records": len(statuses),
                "total_registrations": len(statuses),
            }
        )
    return out


@router.get("/{event_id}/analytics")
def get_event_analytics(
    event_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Authorized registration & attendance count analytics only (never exposes amounts collected or student payment details)."""
    ev = _get_event_in_college(db, event_id, user)
    if user.role != "college_admin":
        require_club_read_private(db, ev.club_id, user)

    regs = (
        db.query(EventRegistration)
        .filter(EventRegistration.college_id == ev.college_id, EventRegistration.event_id == ev.id)
        .all()
    )
    pending_payment = sum(1 for r in regs if r.status == "pending_payment")
    waitlist_offered = sum(1 for r in regs if r.status == "waitlist_offered")
    status_counts = {
        "total_applications": len(regs),
        "total_registration_records": len(regs),
        "pending_payment_registrations": pending_payment,
        "waitlist_offered_registrations": waitlist_offered,
        "pending_applications": pending_payment + waitlist_offered,
        "confirmed_registrations": sum(1 for r in regs if r.status == "confirmed"),
        "attended_count": _event_attendance_count(db, ev.id, ev.college_id),
        "cancelled_registrations": sum(1 for r in regs if r.status in ("cancelled", "expired")),
        "waitlisted_registrations": sum(1 for r in regs if r.status == "waitlisted"),
        "refunded_registrations": sum(1 for r in regs if r.status == "refunded"),
    }
    return {
        "event_id": str(ev.id),
        "title": ev.title,
        "capacity": ev.capacity,
        "is_paid": ev.price_paise > 0,
        **status_counts,
    }


@router.get("/{event_id}", response_model=EventOut)
def get_event_detail(
    event_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    ev = _get_event_in_college(db, event_id, user)
    cname = db.query(Club.name).filter(Club.id == ev.club_id, Club.college_id == ev.college_id).scalar()
    return _serialize_event(db, ev, club_name=cname, user=user, now=datetime.now(UTC))


@router.post("", response_model=EventOut, status_code=status.HTTP_201_CREATED)
def create_event(
    body: EventCreateRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Create an event or nested sub-event/activity (MANAGE_EVENTS, or CREATE_ACTIVITY for sub-events/activities)."""
    if body.end_at <= body.start_at:
        raise HTTPException(status_code=422, detail="end_at must be after start_at.")
    end_utc = body.end_at.replace(tzinfo=UTC) if body.end_at.tzinfo is None else body.end_at.astimezone(UTC)
    if body.reg_open_at is not None:
        ro_utc = body.reg_open_at.replace(tzinfo=UTC) if body.reg_open_at.tzinfo is None else body.reg_open_at.astimezone(UTC)
        if ro_utc > end_utc:
            raise HTTPException(status_code=422, detail="reg_open_at must be on or before end_at.")
    if body.reg_close_at is not None:
        rc_utc = body.reg_close_at.replace(tzinfo=UTC) if body.reg_close_at.tzinfo is None else body.reg_close_at.astimezone(UTC)
        if rc_utc > end_utc:
            raise HTTPException(status_code=422, detail="reg_close_at must be on or before end_at.")
        if body.reg_open_at is not None:
            ro_utc = body.reg_open_at.replace(tzinfo=UTC) if body.reg_open_at.tzinfo is None else body.reg_open_at.astimezone(UTC)
            if rc_utc < ro_utc:
                raise HTTPException(status_code=422, detail="reg_close_at must be after reg_open_at.")
    if body.team_max_size < body.team_min_size:
        raise HTTPException(status_code=422, detail="team_max_size must be >= team_min_size.")
    cat_norm = body.category.strip().lower()
    if user.role == "student" and cat_norm in (
        "college_wide",
        "college-wide",
        "college wide",
        "fest",
        "main_fest",
        "main fest",
        "college_fest",
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Student Club Heads cannot create college-wide main events or fests.",
        )

    club = db.query(Club).filter(Club.id == body.club_id, Club.college_id == user.college_id).first()
    if club is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Club not found")
    if club.payments_disabled and body.price_paise > 0:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Paid events are currently disabled for this club.",
        )
    _, caps = get_effective_capabilities(db, club.id, club.college_id, user.id, user_role=user.role)
    is_activity = cat_norm == "activity"
    if user.role != "college_admin" and ClubCapability.MANAGE_EVENTS not in caps and not (
        (is_activity or body.parent_event_id is not None) and ClubCapability.CREATE_ACTIVITY in caps
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing required club capability: manage_events",
        )
    if body.parent_event_id is not None:
        parent = (
            db.query(Event)
            .filter(Event.id == body.parent_event_id, Event.college_id == club.college_id)
            .first()
        )
        if parent is None:
            raise HTTPException(status_code=404, detail="Parent event not found in your college.")
        if user.role == "student" and parent.club_id != club.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Student Club Heads cannot attach events under another club's event.",
            )
    # Detect hard schedule conflicts (venue, club, faculty coordinator, main event).
    # Require an explicit audit reason before overriding actual conflicts.
    raw_conflicts = _find_event_conflicts(
        db,
        college_id=club.college_id,
        club_id=club.id,
        venue=body.venue,
        start_at=body.start_at,
        end_at=body.end_at,
        parent_event_id=body.parent_event_id,
    )
    # Nested sub-events legitimately occur inside their own parent event's window;
    # still warn in /check-conflicts, but don't force an override against the event's own parent.
    own_parent_str = str(body.parent_event_id) if body.parent_event_id is not None else None
    blocking_conflicts = [
        c
        for c in raw_conflicts
        if c["event_id"] != own_parent_str
        and any(r in ("same_venue", "same_club", "same_faculty_coordinator", "main_event_overlap", "main_event") for r in c["reasons"])
    ]
    override_reason = body.conflict_override_reason.strip() if body.conflict_override_reason else None
    if blocking_conflicts and not override_reason:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Scheduling conflict detected with {len(blocking_conflicts)} event(s) "
                f"(e.g. '{blocking_conflicts[0]['title']}'). Provide conflict_override_reason to override."
            ),
        )
    ev = Event(
        college_id=club.college_id,
        club_id=club.id,
        parent_event_id=body.parent_event_id,
        title=moderate_str(body.title.strip()),
        description=moderate_str(body.description),
        category=body.category.strip(),
        venue=body.venue.strip(),
        delivery_mode=body.delivery_mode,
        eligibility_text=moderate_str(body.eligibility_text.strip()),
        conflict_override_reason=body.conflict_override_reason.strip() if body.conflict_override_reason else None,
        start_at=body.start_at,
        end_at=body.end_at,
        capacity=body.capacity,
        price_paise=body.price_paise,
        currency=body.currency.upper(),
        is_team_event=body.is_team_event,
        team_min_size=body.team_min_size,
        team_max_size=body.team_max_size,
        waitlist_enabled=body.waitlist_enabled,
        od_eligible=body.od_eligible,
        refund_allowed=body.refund_allowed,
        refund_cutoff_hours=body.refund_cutoff_hours,
        is_published=body.is_published,
        accent_color=body.accent_color,
        form_schema_json=body.form_schema_json,
        tags_json=[t.strip() for t in body.tags if t.strip()],
        external_reg_url=body.external_reg_url.strip() if body.external_reg_url else None,
        reg_open_at=body.reg_open_at,
        reg_close_at=body.reg_close_at,
        created_by_user_id=user.id,
    )
    db.add(ev)
    db.flush()
    if ev.conflict_override_reason:
        write_audit(
            db,
            action="event.conflict_overridden",
            entity_type="event",
            entity_id=ev.id,
            actor_user_id=user.id,
            college_id=club.college_id,
            metadata={
                "club_id": str(club.id),
                "reason": ev.conflict_override_reason,
                "conflict_count": len(blocking_conflicts),
            },
        )
    write_audit(
        db,
        action="event.created",
        entity_type="event",
        entity_id=ev.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"club_id": str(club.id), "price_paise": ev.price_paise},
    )
    out = _serialize_event(db, ev, club_name=club.name, user=user, now=datetime.now(UTC))
    _cid, _club_id, _ev_id = club.college_id, club.id, ev.id
    db.commit()
    emit_sync(college_id=_cid, domains=("events",), club_id=_club_id, event_id=_ev_id)
    return out


@router.patch("/{event_id}", response_model=EventOut)
def update_event(
    event_id: UUID,
    body: EventUpdateRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    ev = _get_event_in_college(db, event_id, user, lock=True)
    if user.role == "college_admin":
        club = db.query(Club).filter(Club.id == ev.club_id, Club.college_id == ev.college_id).first()
        if club is None:
            raise HTTPException(status_code=404, detail="Club not found.")
    else:
        club, _ = require_club_capability(db, ev.club_id, user, ClubCapability.MANAGE_EVENTS)
    if body.parent_event_id is not None:
        if body.parent_event_id == ev.id:
            raise HTTPException(status_code=422, detail="An event cannot be its own parent.")
        parent = (
            db.query(Event)
            .filter(Event.id == body.parent_event_id, Event.college_id == ev.college_id)
            .first()
        )
        if parent is None:
            raise HTTPException(status_code=404, detail="Parent event not found in your college.")
        if user.role == "student" and parent.club_id != ev.club_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Student Club Heads cannot attach events under another club's event.",
            )
        # Walk ancestors to prevent cycles in unlimited nesting
        cur_id: UUID | None = parent.parent_event_id
        seen = {ev.id, parent.id}
        while cur_id is not None:
            if cur_id in seen:
                raise HTTPException(status_code=422, detail="Parent event link would create a cycle.")
            seen.add(cur_id)
            cur_id = db.query(Event.parent_event_id).filter(Event.id == cur_id).scalar()
        ev.parent_event_id = body.parent_event_id
    for field in (
        "title",
        "description",
        "category",
        "venue",
        "delivery_mode",
        "eligibility_text",
        "conflict_override_reason",
        "start_at",
        "end_at",
        "capacity",
        "price_paise",
        "waitlist_enabled",
        "od_eligible",
        "refund_allowed",
        "refund_cutoff_hours",
        "is_published",
        "is_cancelled",
        "accent_color",
        "external_reg_url",
        "reg_open_at",
        "reg_close_at",
    ):
        val = getattr(body, field)
        if val is not None:
            cleaned = val.strip() if isinstance(val, str) and field in ("title", "category", "venue", "external_reg_url", "eligibility_text", "conflict_override_reason") else val
            if isinstance(cleaned, str) and field in ("title", "description", "eligibility_text"):
                cleaned = moderate_str(cleaned)
            setattr(ev, field, cleaned)
    if body.conflict_override_reason:
        write_audit(
            db,
            action="event.conflict_overridden",
            entity_type="event",
            entity_id=ev.id,
            actor_user_id=user.id,
            college_id=ev.college_id,
            metadata={"club_id": str(ev.club_id), "reason": body.conflict_override_reason.strip()},
        )
    if body.tags is not None:
        ev.tags_json = [t.strip() for t in body.tags if t.strip()]
    if (
        body.category is not None
        and user.role == "student"
        and body.category.strip().lower()
        in (
            "college_wide",
            "college-wide",
            "college wide",
            "fest",
            "main_fest",
            "main fest",
            "college_fest",
        )
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Student Club Heads cannot convert club events into college-wide main events or fests.",
        )
    if club.payments_disabled and (
        (body.price_paise is not None and body.price_paise > 0)
        or (body.is_published is True and ev.price_paise > 0)
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Paid events cannot be created or published while payments are disabled for this club.",
        )
    if body.capacity is not None:
        active_taken = _active_seat_count(db, ev.id, ev.college_id, datetime.now(UTC))
        if body.capacity < active_taken:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Cannot reduce capacity below active registrations/holds ({active_taken}).",
            )
    if ev.end_at <= ev.start_at:
        raise HTTPException(status_code=422, detail="end_at must be after start_at.")
    end_utc = ev.end_at.replace(tzinfo=UTC) if ev.end_at.tzinfo is None else ev.end_at.astimezone(UTC)
    if ev.reg_open_at is not None:
        ro_utc = ev.reg_open_at.replace(tzinfo=UTC) if ev.reg_open_at.tzinfo is None else ev.reg_open_at.astimezone(UTC)
        if ro_utc > end_utc:
            raise HTTPException(status_code=422, detail="reg_open_at must be on or before end_at.")
    if ev.reg_close_at is not None:
        rc_utc = ev.reg_close_at.replace(tzinfo=UTC) if ev.reg_close_at.tzinfo is None else ev.reg_close_at.astimezone(UTC)
        if rc_utc > end_utc:
            raise HTTPException(status_code=422, detail="reg_close_at must be on or before end_at.")
        if ev.reg_open_at is not None:
            ro_utc = ev.reg_open_at.replace(tzinfo=UTC) if ev.reg_open_at.tzinfo is None else ev.reg_open_at.astimezone(UTC)
            if rc_utc < ro_utc:
                raise HTTPException(status_code=422, detail="reg_close_at must be after reg_open_at.")
    write_audit(
        db,
        action="event.updated",
        entity_type="event",
        entity_id=ev.id,
        actor_user_id=user.id,
        college_id=ev.college_id,
    )
    db.flush()
    out = _serialize_event(db, ev, club_name=club.name, user=user, now=datetime.now(UTC))
    _cid, _club_id, _ev_id = club.college_id, club.id, ev.id
    db.commit()
    emit_sync(college_id=_cid, domains=("events",), club_id=_club_id, event_id=_ev_id)
    return out


@router.delete("/{event_id}")
def delete_or_cancel_event(
    event_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Remove an event within authority (delete if 0 registrations, else soft-cancel to preserve history)."""
    ev = _get_event_in_college(db, event_id, user, lock=True)
    if user.role != "college_admin":
        require_club_capability(db, ev.club_id, user, ClubCapability.MANAGE_EVENTS)
    reg_count = (
        db.query(EventRegistration.id)
        .filter(EventRegistration.college_id == ev.college_id, EventRegistration.event_id == ev.id)
        .count()
    )
    if reg_count == 0:
        _cid, _club_id = ev.college_id, ev.club_id
        db.delete(ev)
        mode = "deleted"
        write_audit(
            db,
            action="event.deleted",
            entity_type="event",
            entity_id=event_id,
            actor_user_id=user.id,
            college_id=_cid,
            metadata={"registration_count": 0},
        )
        db.commit()
        emit_sync(college_id=_cid, domains=("events",), club_id=_club_id, event_id=event_id)
        return {"id": str(event_id), "result": mode}

    ev.is_cancelled = True
    ev.is_published = False
    mode = "cancelled"
    now = datetime.now(UTC)
    db.query(EventScanner).filter(
        EventScanner.college_id == ev.college_id,
        EventScanner.event_id == ev.id,
        EventScanner.revoked_at.is_(None),
    ).update({"revoked_at": now}, synchronize_session=False)
    affected_user_ids = [
        uid
        for (uid,) in db.query(EventRegistration.user_id)
        .filter(
            EventRegistration.college_id == ev.college_id,
            EventRegistration.event_id == ev.id,
            EventRegistration.status.in_(("confirmed", "pending_payment", "waitlisted", "waitlist_offered")),
        )
        .distinct()
        .all()
    ]
    for ruid in affected_user_ids:
        notify_user(
            db,
            user_id=ruid,
            college_id=ev.college_id,
            category="event_cancelled",
            title=f"Event Cancelled: {ev.title}",
            body=f"{ev.title} has been cancelled by the organiser.",
            data={"event_id": str(ev.id)},
        )
    write_audit(
        db,
        action="event.cancelled",
        entity_type="event",
        entity_id=event_id,
        actor_user_id=user.id,
        college_id=ev.college_id,
        metadata={"registration_count": reg_count, "notified_users": len(affected_user_ids)},
    )
    _cid, _club_id = ev.college_id, ev.club_id
    db.commit()
    emit_sync(
        college_id=_cid,
        domains=("events", "wallet", "notifications", "responsibilities"),
        user_ids=tuple(affected_user_ids),
        club_id=_club_id,
        event_id=event_id,
    )
    return {"id": str(event_id), "result": mode}


@router.post("/{event_id}/bookmark")
def bookmark_event(event_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    ev = _get_event_in_college(db, event_id, user)
    existing = db.query(EventBookmark).filter(
        EventBookmark.college_id == ev.college_id, EventBookmark.event_id == ev.id, EventBookmark.user_id == user.id
    ).first()
    if existing is None:
        db.add(EventBookmark(college_id=ev.college_id, event_id=ev.id, user_id=user.id))
        db.commit()
    return {"event_id": str(event_id), "is_bookmarked": True}


@router.delete("/{event_id}/bookmark")
def unbookmark_event(event_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    ev = _get_event_in_college(db, event_id, user)
    existing = db.query(EventBookmark).filter(
        EventBookmark.college_id == ev.college_id, EventBookmark.event_id == ev.id, EventBookmark.user_id == user.id
    ).first()
    if existing is not None:
        db.delete(existing)
        db.commit()
    return {"event_id": str(event_id), "is_bookmarked": False}


@router.post("/{event_id}/teams", response_model=TeamOut, status_code=status.HTTP_201_CREATED)
def create_team(
    event_id: UUID,
    body: TeamCreateRequest,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    ev = _get_event_in_college(db, event_id, user, lock=True)
    if not ev.is_team_event:
        raise HTTPException(status_code=409, detail="This event does not use teams.")
    existing_mem = db.query(EventTeamMember).filter(
        EventTeamMember.college_id == ev.college_id, EventTeamMember.event_id == ev.id, EventTeamMember.user_id == user.id
    ).first()
    if existing_mem is not None:
        raise HTTPException(status_code=409, detail="You already belong to a team for this event.")

    team = EventTeam(
        college_id=ev.college_id,
        event_id=ev.id,
        name=body.name.strip(),
        leader_user_id=user.id,
        invite_code=secrets.token_hex(4).upper(),
    )
    try:
        with db.begin_nested():
            db.add(team)
            db.flush()
            db.add(EventTeamMember(college_id=ev.college_id, team_id=team.id, event_id=ev.id, user_id=user.id))
            db.flush()
    except IntegrityError:
        raise HTTPException(status_code=409, detail="Team name already taken for this event.") from None
    out = TeamOut(id=team.id, event_id=team.event_id, name=team.name, leader_user_id=team.leader_user_id, invite_code=team.invite_code, member_ids=[user.id])
    db.commit()
    return out


@router.post("/{event_id}/teams/join", response_model=TeamOut)
def join_team(
    event_id: UUID,
    body: TeamJoinRequest,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    ev = _get_event_in_college(db, event_id, user, lock=True)
    team = (
        db.query(EventTeam)
        .filter(
            EventTeam.college_id == ev.college_id,
            EventTeam.event_id == ev.id,
            EventTeam.invite_code == body.invite_code.strip().upper(),
        )
        .with_for_update()
        .first()
    )
    if team is None:
        raise HTTPException(status_code=404, detail="Team invite code not found.")
    members = db.query(EventTeamMember).filter(EventTeamMember.team_id == team.id).all()
    if any(m.user_id == user.id for m in members):
        return TeamOut(id=team.id, event_id=team.event_id, name=team.name, leader_user_id=team.leader_user_id, invite_code=team.invite_code, member_ids=[m.user_id for m in members])
    if len(members) >= ev.team_max_size:
        raise HTTPException(status_code=409, detail="This team is already full.")
    try:
        with db.begin_nested():
            db.add(EventTeamMember(college_id=ev.college_id, team_id=team.id, event_id=ev.id, user_id=user.id))
            db.flush()
    except IntegrityError:
        raise HTTPException(status_code=409, detail="You are already in a team for this event.") from None
    member_ids = [m.user_id for m in members] + [user.id]
    out = TeamOut(id=team.id, event_id=team.event_id, name=team.name, leader_user_id=team.leader_user_id, invite_code=team.invite_code, member_ids=member_ids)
    db.commit()
    return out


@router.get("/{event_id}/teams", response_model=list[TeamOut])
def list_teams(event_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    ev = _get_event_in_college(db, event_id, user)
    teams = db.query(EventTeam).filter(EventTeam.college_id == ev.college_id, EventTeam.event_id == ev.id).all()
    out: list[TeamOut] = []
    for t in teams:
        mids = [r[0] for r in db.query(EventTeamMember.user_id).filter(EventTeamMember.team_id == t.id).all()]
        out.append(TeamOut(id=t.id, event_id=t.event_id, name=t.name, leader_user_id=t.leader_user_id, invite_code=t.invite_code if t.leader_user_id == user.id else "HIDDEN", member_ids=mids))
    return out


@router.delete("/{event_id}/teams/{team_id}/leave")
def leave_team(
    event_id: UUID,
    team_id: UUID,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    """Allow a student to leave a team unless they hold a paid/confirmed team registration."""
    ev = _get_event_in_college(db, event_id, user, lock=True)
    team = (
        db.query(EventTeam)
        .filter(EventTeam.id == team_id, EventTeam.event_id == ev.id, EventTeam.college_id == ev.college_id)
        .with_for_update()
        .first()
    )
    if team is None:
        raise HTTPException(status_code=404, detail="Team not found.")
    membership = (
        db.query(EventTeamMember)
        .filter(EventTeamMember.team_id == team.id, EventTeamMember.user_id == user.id)
        .first()
    )
    if membership is None:
        raise HTTPException(status_code=404, detail="You are not a member of this team.")
    paid_reg = (
        db.query(EventRegistration)
        .filter(
            EventRegistration.event_id == ev.id,
            EventRegistration.team_id == team.id,
            EventRegistration.user_id == user.id,
            EventRegistration.status.in_(("confirmed", "pending_payment")),
            EventRegistration.amount_paise > 0,
        )
        .first()
    )
    if paid_reg is not None:
        raise HTTPException(
            status_code=409,
            detail="Cannot leave a team with an active paid registration. Cancel your registration first.",
        )
    db.delete(membership)
    db.flush()
    remaining = db.query(EventTeamMember).filter(EventTeamMember.team_id == team.id).all()
    if team.leader_user_id == user.id and remaining:
        team.leader_user_id = remaining[0].user_id
    elif not remaining:
        db.delete(team)
    db.commit()
    return {"left": True, "team_id": str(team_id)}


@router.post("/{event_id}/register", response_model=RegistrationOut, status_code=status.HTTP_201_CREATED)
def register_for_event(
    event_id: UUID,
    body: EventRegisterRequest,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    """Register for an event with strict `events FOR UPDATE` seat locking (never oversells)."""
    try:
        configure_mutation_timeouts(db)
        ev = _get_event_in_college(db, event_id, user, lock=True)
        if not ev.is_published or ev.is_cancelled:
            raise HTTPException(status_code=409, detail="Event is not open for registration.")

        existing = (
            db.query(EventRegistration)
            .filter(
                EventRegistration.college_id == ev.college_id,
                EventRegistration.event_id == ev.id,
                EventRegistration.user_id == user.id,
                EventRegistration.status.in_(("pending_payment", "confirmed", "waitlisted", "waitlist_offered")),
            )
            .first()
        )
        if existing is not None:
            raise HTTPException(status_code=409, detail=f"Already registered (status: {existing.status}).")

        now = datetime.now(UTC)
        ev_end_utc = ev.end_at.replace(tzinfo=UTC) if ev.end_at.tzinfo is None else ev.end_at.astimezone(UTC)
        if now > ev_end_utc:
            raise HTTPException(status_code=409, detail="This event has already ended.")
        if ev.reg_open_at is not None:
            ro = ev.reg_open_at.replace(tzinfo=UTC) if ev.reg_open_at.tzinfo is None else ev.reg_open_at
            if now < ro:
                raise HTTPException(status_code=409, detail="Registration has not opened yet.")
        if ev.reg_close_at is not None:
            rc = ev.reg_close_at.replace(tzinfo=UTC) if ev.reg_close_at.tzinfo is None else ev.reg_close_at
            if now > rc:
                raise HTTPException(status_code=409, detail="Registration deadline has passed.")

        # Validate required custom registration form answers when schema defines fields.
        if ev.form_schema_json:
            supplied = body.answers_json or {}
            for field in ev.form_schema_json:
                if not isinstance(field, dict):
                    continue
                fkey = field.get("key") or field.get("id")
                if fkey and field.get("required"):
                    fval = supplied.get(fkey)
                    if fval is None or (isinstance(fval, str) and not fval.strip()) or (isinstance(fval, list) and len(fval) == 0):
                        raise HTTPException(status_code=422, detail=f"Missing required registration answer: {field.get('label') or fkey}")

        taken = _active_seat_count(db, ev.id, ev.college_id, now)
        settings = get_settings()

        if ev.is_team_event and body.team_id is not None:
            team = db.query(EventTeam).filter(EventTeam.id == body.team_id, EventTeam.event_id == ev.id, EventTeam.college_id == ev.college_id).first()
            if team is None:
                raise HTTPException(status_code=404, detail="Team not found for this event.")

        qr_payload: str | None = None
        order: PaymentOrder | None = None

        if taken >= ev.capacity:
            if not ev.waitlist_enabled:
                raise HTTPException(status_code=409, detail="Event is full and waitlist is disabled.")
            reg_status = "waitlisted"
            expires_at = None
        elif ev.price_paise > 0:
            club_row = db.query(Club).filter(Club.id == ev.club_id, Club.college_id == ev.college_id).first()
            if club_row is not None and club_row.payments_disabled:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Paid event registrations are currently disabled for this club.",
                )
            reg_status = "pending_payment"
            expires_at = now + timedelta(minutes=settings.payment_hold_minutes)
        else:
            reg_status = "confirmed"
            expires_at = None

        # Ensure strictly monotonic created_at under the `Event FOR UPDATE` lock so FIFO
        # waitlist promotion is deterministic even when two registrations land on the same clock tick.
        max_ts = (
            db.query(func.max(EventRegistration.created_at))
            .filter(EventRegistration.college_id == ev.college_id, EventRegistration.event_id == ev.id)
            .scalar()
        )
        reg_created_at = now
        if max_ts is not None:
            max_utc = max_ts.replace(tzinfo=UTC) if max_ts.tzinfo is None else max_ts.astimezone(UTC)
            if reg_created_at <= max_utc:
                reg_created_at = max_utc + timedelta(microseconds=1)

        reg = EventRegistration(
            college_id=ev.college_id,
            event_id=ev.id,
            user_id=user.id,
            team_id=body.team_id,
            status=reg_status,
            answers_json=body.answers_json or {},
            reservation_expires_at=expires_at,
            amount_paise=ev.price_paise,
            created_at=reg_created_at,
        )
        try:
            with db.begin_nested():
                db.add(reg)
                db.flush()
        except IntegrityError:
            raise HTTPException(status_code=409, detail="Already registered for this event.") from None

        if reg_status == "confirmed":
            ticket = _issue_qr_ticket(db, reg)
            qr_payload = ticket.qr_payload
            notify_user(
                db,
                user_id=user.id,
                college_id=ev.college_id,
                category="event_booking",
                title=f"Booking confirmed: {ev.title}",
                body=f"Your ticket for {ev.title} is ready in your Wallet.",
                data={"event_id": str(ev.id), "registration_id": str(reg.id)},
            )
        elif reg_status == "pending_payment":
            # Phase 1: commit the seat hold BEFORE calling Razorpay so row locks are never held across network I/O.
            _ev_id = ev.id
            _ev_cid = ev.college_id
            _ev_club_id = ev.club_id
            _ev_title = ev.title
            _ev_price = ev.price_paise
            _ev_currency = ev.currency
            _reg_id = reg.id
            db.commit()

            try:
                rzp = create_razorpay_order(
                    amount_paise=_ev_price,
                    currency=_ev_currency,
                    receipt=f"ev_{_reg_id.hex[:16]}",
                    notes={"event_id": str(_ev_id), "registration_id": str(_reg_id)},
                )
            except (RazorpayProviderError, RuntimeError) as exc:
                # Compensating release: free the reserved seat and promote waitlist if Razorpay failed.
                comp_ev = db.query(Event).filter(Event.id == _ev_id, Event.college_id == _ev_cid).with_for_update().first()
                comp_reg = db.query(EventRegistration).filter(EventRegistration.id == _reg_id, EventRegistration.college_id == _ev_cid).with_for_update().first()
                if comp_reg is not None and comp_reg.status == "pending_payment":
                    comp_reg.status = "expired"
                    comp_reg.reservation_expires_at = None
                    db.flush()
                    if comp_ev is not None:
                        promote_next_waitlisted(db, comp_ev, datetime.now(UTC))
                    db.commit()
                if isinstance(exc, RazorpayProviderError):
                    raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None
                raise HTTPException(status_code=503, detail=str(exc)) from None

            # Phase 2: re-lock canonically (Event -> EventRegistration) and attach PaymentOrder.
            ev = db.query(Event).filter(Event.id == _ev_id, Event.college_id == _ev_cid).with_for_update().one()
            reg = db.query(EventRegistration).filter(EventRegistration.id == _reg_id, EventRegistration.college_id == _ev_cid).with_for_update().one()
            if reg.status != "pending_payment":
                db.rollback()
                raise HTTPException(status_code=409, detail="Reservation is no longer active; please retry.")
            order = PaymentOrder(
                college_id=_ev_cid,
                registration_id=_reg_id,
                user_id=user.id,
                provider=rzp["provider"],
                provider_order_id=rzp["provider_order_id"],
                amount_paise=_ev_price,
                currency=_ev_currency,
                status="created",
            )
            db.add(order)
            db.flush()
            write_audit(
                db,
                action="event.registered",
                entity_type="event_registration",
                entity_id=reg.id,
                actor_user_id=user.id,
                college_id=_ev_cid,
                metadata={"event_id": str(_ev_id), "status": reg_status, "amount_paise": _ev_price},
            )
            db.flush()
            out = _serialize_reg(reg, event_title=_ev_title, member=user, qr_payload=None, order=order)
            db.commit()
            emit_sync(
                college_id=_ev_cid,
                domains=("events", "wallet", "notifications"),
                club_id=_ev_club_id,
                event_id=_ev_id,
            )
            return out

        write_audit(
            db,
            action="event.registered",
            entity_type="event_registration",
            entity_id=reg.id,
            actor_user_id=user.id,
            college_id=ev.college_id,
            metadata={"event_id": str(ev.id), "status": reg_status, "amount_paise": ev.price_paise},
        )
        db.flush()
        out = _serialize_reg(reg, event_title=ev.title, member=user, qr_payload=qr_payload, order=order)
        _cid, _club_id, _ev_id = ev.college_id, ev.club_id, ev.id
        db.commit()
        emit_sync(
            college_id=_cid,
            domains=("events", "wallet", "notifications"),
            club_id=_club_id,
            event_id=_ev_id,
        )
        return out
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.post("/{event_id}/registrations/{reg_id}/cancel", response_model=RegistrationOut)
def cancel_registration(
    event_id: UUID,
    reg_id: UUID,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    """Cancel own registration, apply refund policy, revoke QR ticket, and promote waitlist."""
    try:
        configure_mutation_timeouts(db)
        ev = _get_event_in_college(db, event_id, user, lock=True)
        reg = (
            db.query(EventRegistration)
            .filter(
                EventRegistration.id == reg_id,
                EventRegistration.event_id == ev.id,
                EventRegistration.college_id == ev.college_id,
            )
            .with_for_update()
            .first()
        )
        if reg is None or reg.user_id != user.id:
            raise HTTPException(status_code=404, detail="Registration not found")
        if reg.status in ("cancelled", "refunded", "expired"):
            raise HTTPException(status_code=409, detail=f"Registration is already {reg.status}.")

        now = datetime.now(UTC)
        was_holding_seat = reg.status in ("confirmed", "pending_payment", "waitlist_offered")
        paid_order = (
            db.query(PaymentOrder)
            .filter(PaymentOrder.registration_id == reg.id, PaymentOrder.status == "paid")
            .with_for_update()
            .first()
        )
        ev_start = ev.start_at if ev.start_at.tzinfo is not None else ev.start_at.replace(tzinfo=UTC)
        within_refund_window = ev.refund_allowed and (ev_start - now >= timedelta(hours=ev.refund_cutoff_hours))

        if paid_order is not None and within_refund_window:
            payment_id = (paid_order.provider_payment_id or "").strip()
            if not payment_id:
                raise HTTPException(
                    status_code=409,
                    detail="Refund unavailable: missing payment reference. Please contact support.",
                )
            if paid_order.refund_id and paid_order.refund_id.startswith("pending:"):
                # Safe reconciliation: check if a prior attempt already succeeded externally
                # before the DB commit completed, so we NEVER issue a duplicate refund.
                _ev_id, _ev_cid, _ev_club_id = ev.id, ev.college_id, ev.club_id
                _reg_id, _po_id, _amount_paise = reg.id, paid_order.id, paid_order.amount_paise
                db.commit()
                try:
                    existing_refunds = fetch_razorpay_payment_refunds(payment_id)
                except RazorpayProviderError:
                    existing_refunds = []
                matched = next(
                    (
                        rf
                        for rf in existing_refunds
                        if isinstance(rf, dict)
                        and rf.get("id")
                        and int(rf.get("amount") or -1) == _amount_paise
                        and str(rf.get("status") or "").lower() in ("processed", "pending")
                    ),
                    None,
                )
                if matched is None:
                    raise HTTPException(
                        status_code=409,
                        detail="A refund is already being processed for this registration.",
                    )
                now = datetime.now(UTC)
                ev = db.query(Event).filter(Event.id == _ev_id, Event.college_id == _ev_cid).with_for_update().one()
                reg = db.query(EventRegistration).filter(EventRegistration.id == _reg_id, EventRegistration.college_id == _ev_cid).with_for_update().one()
                paid_order = db.query(PaymentOrder).filter(PaymentOrder.id == _po_id, PaymentOrder.college_id == _ev_cid).with_for_update().one()
                was_holding_seat = reg.status in ("confirmed", "pending_payment", "waitlist_offered")
                reg.status = "refunded"
                paid_order.status = "refunded"
                paid_order.refund_id = str(matched["id"])
                paid_order.refunded_at = now
            else:
                # Phase 1: atomically claim the refund before releasing row locks for external Razorpay call.
                claim_token = f"pending:{uuid.uuid4().hex[:12]}"
                paid_order.refund_id = claim_token
                _ev_id, _ev_cid, _ev_club_id = ev.id, ev.college_id, ev.club_id
                _reg_id, _po_id, _amount_paise = reg.id, paid_order.id, paid_order.amount_paise
                db.commit()

                try:
                    rfnd = create_razorpay_refund(
                        payment_id=payment_id,
                        amount_paise=_amount_paise,
                        notes={"registration_id": str(_reg_id)},
                    )
                except (ValueError, RazorpayProviderError, RuntimeError) as exc:
                    # Release claim so the student can safely retry refund later.
                    rel_po = db.query(PaymentOrder).filter(PaymentOrder.id == _po_id, PaymentOrder.college_id == _ev_cid).with_for_update().first()
                    if rel_po is not None and rel_po.refund_id == claim_token:
                        rel_po.refund_id = None
                        db.commit()
                    if isinstance(exc, ValueError):
                        raise HTTPException(status_code=409, detail=str(exc)) from None
                    if isinstance(exc, RazorpayProviderError):
                        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None
                    raise HTTPException(status_code=503, detail=str(exc)) from None

                # Phase 2: re-lock canonically (Event -> EventRegistration -> PaymentOrder) and finalize refund.
                now = datetime.now(UTC)
                ev = db.query(Event).filter(Event.id == _ev_id, Event.college_id == _ev_cid).with_for_update().one()
                reg = db.query(EventRegistration).filter(EventRegistration.id == _reg_id, EventRegistration.college_id == _ev_cid).with_for_update().one()
                paid_order = db.query(PaymentOrder).filter(PaymentOrder.id == _po_id, PaymentOrder.college_id == _ev_cid).with_for_update().one()
                was_holding_seat = reg.status in ("confirmed", "pending_payment", "waitlist_offered")
                reg.status = "refunded"
                paid_order.status = "refunded"
                paid_order.refund_id = rfnd["refund_id"]
                paid_order.refunded_at = now
        else:
            reg.status = "cancelled"
        reg.cancelled_at = now
        reg.reservation_expires_at = None

        ticket = db.query(QrTicket).filter(QrTicket.registration_id == reg.id).first()
        if ticket is not None:
            ticket.is_revoked = True

        db.query(WaitlistOffer).filter(
            WaitlistOffer.registration_id == reg.id, WaitlistOffer.status == "offered"
        ).update({"status": "cancelled", "responded_at": now})

        db.flush()
        if was_holding_seat:
            promote_next_waitlisted(db, ev, now)

        write_audit(
            db,
            action="event.registration_cancelled",
            entity_type="event_registration",
            entity_id=reg.id,
            actor_user_id=user.id,
            college_id=ev.college_id,
            metadata={"event_id": str(ev.id), "status": reg.status},
        )
        out = _serialize_reg(reg, event_title=ev.title, member=user)
        _cid, _club_id, _ev_id = ev.college_id, ev.club_id, ev.id
        db.commit()
        emit_sync(
            college_id=_cid,
            domains=("events", "wallet", "notifications"),
            club_id=_club_id,
            event_id=_ev_id,
        )
        return out
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.post("/{event_id}/waitlist/accept", response_model=RegistrationOut)
def accept_waitlist_offer(
    event_id: UUID,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    try:
        configure_mutation_timeouts(db)
        ev = _get_event_in_college(db, event_id, user, lock=True)
        now = datetime.now(UTC)
        reg = (
            db.query(EventRegistration)
            .filter(
                EventRegistration.college_id == ev.college_id,
                EventRegistration.event_id == ev.id,
                EventRegistration.user_id == user.id,
                EventRegistration.status == "waitlist_offered",
            )
            .with_for_update()
            .first()
        )
        if reg is None:
            raise HTTPException(status_code=404, detail="No active waitlist offer found.")
        reg_exp = (
            reg.reservation_expires_at.replace(tzinfo=UTC)
            if reg.reservation_expires_at and reg.reservation_expires_at.tzinfo is None
            else reg.reservation_expires_at
        )
        if reg_exp is not None and reg_exp <= now:
            raise HTTPException(status_code=409, detail="Your waitlist offer has expired.")

        offer = (
            db.query(WaitlistOffer)
            .filter(WaitlistOffer.registration_id == reg.id, WaitlistOffer.status == "offered")
            .first()
        )
        if offer is not None:
            offer.status = "accepted"
            offer.responded_at = now

        qr_payload: str | None = None
        order: PaymentOrder | None = None
        if ev.price_paise > 0:
            club_row = db.query(Club).filter(Club.id == ev.club_id, Club.college_id == ev.college_id).first()
            if club_row is not None and club_row.payments_disabled:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Paid event registrations are currently disabled for this club.",
                )
            settings = get_settings()
            prev_exp = reg.reservation_expires_at
            reg.status = "pending_payment"
            reg.reservation_expires_at = now + timedelta(minutes=settings.payment_hold_minutes)
            _ev_id, _ev_cid, _ev_club_id = ev.id, ev.college_id, ev.club_id
            _ev_title, _ev_price, _ev_currency = ev.title, ev.price_paise, ev.currency
            _reg_id = reg.id
            db.commit()

            try:
                rzp = create_razorpay_order(
                    amount_paise=_ev_price,
                    currency=_ev_currency,
                    receipt=f"wl_{_reg_id.hex[:16]}",
                    notes={"event_id": str(_ev_id), "registration_id": str(_reg_id)},
                )
            except (RazorpayProviderError, RuntimeError) as exc:
                comp_ev = db.query(Event).filter(Event.id == _ev_id, Event.college_id == _ev_cid).with_for_update().first()
                comp_reg = db.query(EventRegistration).filter(EventRegistration.id == _reg_id, EventRegistration.college_id == _ev_cid).with_for_update().first()
                if comp_reg is not None and comp_reg.status == "pending_payment":
                    comp_now = datetime.now(UTC)
                    prev_exp_utc = prev_exp.replace(tzinfo=UTC) if prev_exp and prev_exp.tzinfo is None else prev_exp
                    if prev_exp_utc is not None and prev_exp_utc > comp_now:
                        comp_reg.status = "waitlist_offered"
                        comp_reg.reservation_expires_at = prev_exp_utc
                        db.query(WaitlistOffer).filter(
                            WaitlistOffer.registration_id == _reg_id, WaitlistOffer.status == "accepted"
                        ).update({"status": "offered", "responded_at": None})
                    else:
                        comp_reg.status = "expired"
                        comp_reg.reservation_expires_at = None
                        db.flush()
                        if comp_ev is not None:
                            promote_next_waitlisted(db, comp_ev, comp_now)
                    db.commit()
                if isinstance(exc, RazorpayProviderError):
                    raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None
                raise HTTPException(status_code=503, detail=str(exc)) from None

            ev = db.query(Event).filter(Event.id == _ev_id, Event.college_id == _ev_cid).with_for_update().one()
            reg = db.query(EventRegistration).filter(EventRegistration.id == _reg_id, EventRegistration.college_id == _ev_cid).with_for_update().one()
            if reg.status != "pending_payment":
                db.rollback()
                raise HTTPException(status_code=409, detail="Waitlist reservation is no longer active.")
            order = PaymentOrder(
                college_id=_ev_cid,
                registration_id=_reg_id,
                user_id=user.id,
                provider=rzp["provider"],
                provider_order_id=rzp["provider_order_id"],
                amount_paise=_ev_price,
                currency=_ev_currency,
                status="created",
            )
            db.add(order)
            db.flush()
            out = _serialize_reg(reg, event_title=_ev_title, member=user, qr_payload=None, order=order)
            db.commit()
            emit_sync(
                college_id=_ev_cid,
                domains=("events", "wallet", "notifications"),
                club_id=_ev_club_id,
                event_id=_ev_id,
            )
            return out
        else:
            reg.status = "confirmed"
            reg.reservation_expires_at = None
            qr_payload = _issue_qr_ticket(db, reg).qr_payload

        out = _serialize_reg(reg, event_title=ev.title, member=user, qr_payload=qr_payload, order=order)
        _cid, _club_id, _ev_id = ev.college_id, ev.club_id, ev.id
        db.commit()
        emit_sync(
            college_id=_cid,
            domains=("events", "wallet", "notifications"),
            club_id=_club_id,
            event_id=_ev_id,
        )
        return out
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.get("/{event_id}/registrations", response_model=list[RegistrationOut])
def list_event_registrations(
    event_id: UUID,
    q: str = Query(default="", max_length=120),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Registration sheet & manual attendee search (advisor read-only and college_admin allowed)."""
    ev = _get_event_in_college(db, event_id, user)
    if user.role != "college_admin":
        require_club_read_private(db, ev.club_id, user)
    query = (
        db.query(EventRegistration, User)
        .join(User, (User.id == EventRegistration.user_id) & (User.college_id == EventRegistration.college_id))
        .filter(EventRegistration.college_id == ev.college_id, EventRegistration.event_id == ev.id)
    )
    search = q.strip()
    if search:
        pat = f"%{_escape_like(search)}%"
        query = query.filter(or_(User.name.ilike(pat, escape="\\"), User.email.ilike(pat, escape="\\")))
    rows = query.order_by(EventRegistration.created_at.asc()).all()
    return [_serialize_reg(r, event_title=ev.title, member=u) for r, u in rows]


@router.patch("/{event_id}/registrations/{reg_id}", response_model=RegistrationOut)
def edit_sheet_row(
    event_id: UUID,
    reg_id: UUID,
    body: SheetRowEditRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Edit non-financial registration sheet columns (`sheet_notes`, `od_marked`) only."""
    ev = _get_event_in_college(db, event_id, user, lock=True)
    require_club_capability(db, ev.club_id, user, ClubCapability.MANAGE_EVENTS)
    reg = db.query(EventRegistration).filter(
        EventRegistration.id == reg_id, EventRegistration.event_id == ev.id, EventRegistration.college_id == ev.college_id
    ).with_for_update().first()
    if reg is None:
        raise HTTPException(status_code=404, detail="Registration not found")
    if body.sheet_notes is not None:
        reg.sheet_notes = body.sheet_notes
    if body.od_marked is not None:
        reg.od_marked = body.od_marked
    member = db.query(User).filter(User.id == reg.user_id).one()
    db.flush()
    out = _serialize_reg(reg, event_title=ev.title, member=member)
    _cid, _club_id, _ev_id = ev.college_id, ev.club_id, ev.id
    db.commit()
    emit_sync(
        college_id=_cid,
        domains=("events", "wallet"),
        club_id=_club_id,
        event_id=_ev_id,
    )
    return out


@router.post("/{event_id}/sheet/snapshot", response_model=SheetVersionOut, status_code=status.HTTP_201_CREATED)
def create_sheet_snapshot(
    event_id: UUID,
    note: str = Query(default="", max_length=240),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    ev = _get_event_in_college(db, event_id, user, lock=True)
    require_club_capability(db, ev.club_id, user, ClubCapability.MANAGE_EVENTS)
    max_v = db.query(func.coalesce(func.max(RegistrationSheetVersion.version_number), 0)).filter(
        RegistrationSheetVersion.event_id == ev.id
    ).scalar() or 0
    rows = db.query(EventRegistration).filter(EventRegistration.event_id == ev.id, EventRegistration.college_id == ev.college_id).all()
    snapshot = [
        {"registration_id": str(r.id), "sheet_notes": r.sheet_notes, "od_marked": r.od_marked}
        for r in rows
    ]
    ver = RegistrationSheetVersion(
        college_id=ev.college_id,
        event_id=ev.id,
        version_number=max_v + 1,
        snapshot_json=snapshot,
        note=note.strip() or None,
        created_by_user_id=user.id,
    )
    db.add(ver)
    db.flush()
    out = SheetVersionOut(id=ver.id, event_id=ver.event_id, version_number=ver.version_number, note=ver.note, created_at=ver.created_at)
    db.commit()
    return out


@router.get("/{event_id}/sheet/versions", response_model=list[SheetVersionOut])
def list_sheet_versions(event_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    ev = _get_event_in_college(db, event_id, user)
    if user.role != "college_admin":
        require_club_read_private(db, ev.club_id, user)
    vers = db.query(RegistrationSheetVersion).filter(
        RegistrationSheetVersion.event_id == ev.id, RegistrationSheetVersion.college_id == ev.college_id
    ).order_by(RegistrationSheetVersion.version_number.desc()).all()
    return [SheetVersionOut(id=v.id, event_id=v.event_id, version_number=v.version_number, note=v.note, created_at=v.created_at) for v in vers]


@router.post("/{event_id}/sheet/versions/{version_id}/restore", response_model=SheetVersionOut)
def restore_sheet_version(
    event_id: UUID,
    version_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Restore ONLY non-financial columns (`sheet_notes`, `od_marked`); NEVER mutates payment status or orders."""
    ev = _get_event_in_college(db, event_id, user, lock=True)
    require_club_capability(db, ev.club_id, user, ClubCapability.MANAGE_EVENTS)
    ver = db.query(RegistrationSheetVersion).filter(
        RegistrationSheetVersion.id == version_id,
        RegistrationSheetVersion.event_id == ev.id,
        RegistrationSheetVersion.college_id == ev.college_id,
    ).first()
    if ver is None:
        raise HTTPException(status_code=404, detail="Sheet version not found")
    for entry in ver.snapshot_json or []:
        raw_rid = entry.get("registration_id")
        if not isinstance(raw_rid, str):
            continue
        try:
            rid = UUID(raw_rid)
        except ValueError:
            continue
        reg = db.query(EventRegistration).filter(
            EventRegistration.id == rid, EventRegistration.event_id == ev.id, EventRegistration.college_id == ev.college_id
        ).first()
        if reg is not None:
            reg.sheet_notes = entry.get("sheet_notes")
            if isinstance(entry.get("od_marked"), bool):
                reg.od_marked = entry["od_marked"]
    write_audit(
        db,
        action="event.sheet_restored",
        entity_type="event",
        entity_id=ev.id,
        actor_user_id=user.id,
        college_id=ev.college_id,
        metadata={"restored_version": ver.version_number},
    )
    out = SheetVersionOut(id=ver.id, event_id=ver.event_id, version_number=ver.version_number, note=ver.note, created_at=ver.created_at)
    db.commit()
    return out


@router.get("/{event_id}/registrations/export")
def export_registrations_csv(event_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    ev = _get_event_in_college(db, event_id, user)
    if user.role != "college_admin":
        require_club_read_private(db, ev.club_id, user)
    rows = (
        db.query(EventRegistration, User)
        .join(User, (User.id == EventRegistration.user_id) & (User.college_id == EventRegistration.college_id))
        .filter(EventRegistration.college_id == ev.college_id, EventRegistration.event_id == ev.id)
        .order_by(EventRegistration.created_at.asc())
        .all()
    )
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["registration_id", "name", "email", "status", "amount_paise", "od_marked", "sheet_notes", "created_at"])
    for r, u in rows:
        w.writerow([_csv_safe(r.id), _csv_safe(u.name), _csv_safe(u.email), _csv_safe(r.status), r.amount_paise, r.od_marked, _csv_safe(r.sheet_notes), _csv_safe(r.created_at.isoformat())])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="event-{ev.id}-registrations.csv"'},
    )


@router.get("/{event_id}/registrations/export.xlsx")
def export_registrations_xlsx(event_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    from app.services.xlsx_export import build_xlsx_bytes

    ev = _get_event_in_college(db, event_id, user)
    if user.role != "college_admin":
        require_club_read_private(db, ev.club_id, user)
    rows = (
        db.query(EventRegistration, User)
        .join(User, (User.id == EventRegistration.user_id) & (User.college_id == EventRegistration.college_id))
        .filter(EventRegistration.college_id == ev.college_id, EventRegistration.event_id == ev.id)
        .order_by(EventRegistration.created_at.asc())
        .all()
    )
    data = build_xlsx_bytes(
        headers=["registration_id", "name", "email", "status", "amount_paise", "od_marked", "sheet_notes", "created_at"],
        rows=[
            [str(r.id), u.name, u.email, r.status, r.amount_paise, r.od_marked, r.sheet_notes or "", r.created_at.isoformat()]
            for r, u in rows
        ],
        sheet_name="Registrations",
    )
    return StreamingResponse(
        iter([data]),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="event-{ev.id}-registrations.xlsx"'},
    )


@router.get("/{event_id}/od/export")
def export_od_csv(event_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    ev = _get_event_in_college(db, event_id, user)
    if user.role != "college_admin":
        require_club_read_private(db, ev.club_id, user)
    rows = (
        db.query(EventRegistration, User)
        .join(User, (User.id == EventRegistration.user_id) & (User.college_id == EventRegistration.college_id))
        .filter(EventRegistration.college_id == ev.college_id, EventRegistration.event_id == ev.id, EventRegistration.od_marked.is_(True))
        .order_by(User.name.asc())
        .all()
    )
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["name", "email", "event", "start_at", "end_at", "status", "od_marked"])
    for r, u in rows:
        w.writerow([_csv_safe(u.name), _csv_safe(u.email), _csv_safe(ev.title), ev.start_at.isoformat(), ev.end_at.isoformat(), r.status, r.od_marked])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="event-{ev.id}-od.csv"'},
    )


@router.post("/{event_id}/attendance/sessions", response_model=AttendanceSessionOut, status_code=status.HTTP_201_CREATED)
def create_attendance_session(
    event_id: UUID,
    body: AttendanceSessionCreateRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    ev = _get_event_in_college(db, event_id, user)
    _require_qr_scanner(db, ev, user)
    sess = AttendanceSession(
        college_id=ev.college_id, event_id=ev.id, name=body.name.strip(), created_by_user_id=user.id
    )
    db.add(sess)
    db.flush()
    out = AttendanceSessionOut(id=sess.id, event_id=sess.event_id, name=sess.name, is_open=sess.is_open, created_at=sess.created_at)
    _cid, _club_id, _ev_id = ev.college_id, ev.club_id, ev.id
    db.commit()
    emit_sync(college_id=_cid, domains=("events",), club_id=_club_id, event_id=_ev_id)
    return out


@router.get("/{event_id}/attendance/sessions", response_model=list[AttendanceSessionOut])
def list_attendance_sessions(event_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    ev = _get_event_in_college(db, event_id, user)
    if user.role != "college_admin" and not _has_active_event_scanner(db, ev, user):
        require_club_read_private(db, ev.club_id, user)
    rows = db.query(AttendanceSession).filter(AttendanceSession.event_id == ev.id, AttendanceSession.college_id == ev.college_id).order_by(AttendanceSession.created_at.desc()).all()
    return [AttendanceSessionOut(id=s.id, event_id=s.event_id, name=s.name, is_open=s.is_open, created_at=s.created_at) for s in rows]


@router.patch("/{event_id}/attendance/sessions/{session_id}/close", response_model=AttendanceSessionOut)
def close_attendance_session(
    event_id: UUID,
    session_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    ev = _get_event_in_college(db, event_id, user)
    _require_qr_scanner(db, ev, user)
    sess = (
        db.query(AttendanceSession)
        .filter(AttendanceSession.id == session_id, AttendanceSession.event_id == ev.id, AttendanceSession.college_id == ev.college_id)
        .first()
    )
    if sess is None:
        raise HTTPException(status_code=404, detail="Attendance session not found.")
    sess.is_open = False
    sess.closed_at = datetime.now(UTC)
    db.flush()
    out = AttendanceSessionOut(id=sess.id, event_id=sess.event_id, name=sess.name, is_open=sess.is_open, created_at=sess.created_at)
    _cid, _club_id, _ev_id = ev.college_id, ev.club_id, ev.id
    db.commit()
    emit_sync(college_id=_cid, domains=("events",), club_id=_club_id, event_id=_ev_id)
    return out


@router.post("/{event_id}/attendance/scan", response_model=AttendanceRecordOut, status_code=status.HTTP_201_CREATED)
def scan_qr_attendance(
    event_id: UUID,
    body: QrScanRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    ev = _get_event_in_college(db, event_id, user)
    _require_qr_scanner(db, ev, user)
    def _log_rejection(reason: str) -> None:
        db.add(
            AttendanceRejection(
                college_id=ev.college_id,
                event_id=ev.id,
                session_id=body.session_id,
                scanned_by_user_id=user.id,
                reason=reason[:200],
            )
        )
        db.commit()

    verified = verify_ticket_payload(body.qr_payload)
    if verified is None:
        _log_rejection("Invalid or tampered QR ticket signature")
        raise HTTPException(status_code=400, detail="Invalid or tampered QR ticket signature.")
    reg_id, payload_event_id, _ = verified
    if payload_event_id != ev.id:
        _log_rejection("QR ticket belongs to a different event")
        raise HTTPException(status_code=409, detail="QR ticket belongs to a different event.")

    sess = db.query(AttendanceSession).filter(
        AttendanceSession.id == body.session_id, AttendanceSession.event_id == ev.id, AttendanceSession.college_id == ev.college_id
    ).first()
    if sess is None or not sess.is_open:
        _log_rejection("Attendance session is closed or not found")
        raise HTTPException(status_code=409, detail="Attendance session is closed or not found.")

    ticket = db.query(QrTicket).filter(
        QrTicket.registration_id == reg_id, QrTicket.event_id == ev.id, QrTicket.college_id == ev.college_id
    ).first()
    if ticket is None or ticket.is_revoked:
        _log_rejection("QR ticket has been revoked")
        raise HTTPException(status_code=409, detail="QR ticket has been revoked.")

    reg = db.query(EventRegistration).filter(EventRegistration.id == reg_id).first()
    if reg is None or reg.status != "confirmed":
        _log_rejection("Registration is not confirmed")
        raise HTTPException(status_code=409, detail="Registration is not confirmed.")

    rec = AttendanceRecord(
        college_id=ev.college_id,
        session_id=sess.id,
        registration_id=reg.id,
        scanned_by_user_id=user.id,
        method="qr",
    )
    try:
        with db.begin_nested():
            db.add(rec)
            db.flush()
    except IntegrityError:
        raise HTTPException(status_code=409, detail="Duplicate scan: attendee already checked in for this session.") from None

    if ev.od_eligible:
        reg.od_marked = True
    attendee = db.query(User).filter(User.id == reg.user_id).one()
    sp = (
        db.query(StudentProfile)
        .filter(StudentProfile.user_id == attendee.id, StudentProfile.college_id == ev.college_id)
        .first()
    )
    idv = (
        db.query(IDVerification)
        .filter(
            IDVerification.user_id == attendee.id,
            IDVerification.college_id == ev.college_id,
            IDVerification.status.in_(("approved", "pending")),
        )
        .order_by(IDVerification.created_at.desc())
        .first()
    )
    has_id_image = idv is not None
    out = AttendanceRecordOut(
        id=rec.id,
        session_id=rec.session_id,
        registration_id=rec.registration_id,
        user_name=attendee.name,
        user_email=attendee.email,
        student_reg_number=sp.reg_number if sp else None,
        student_stream=sp.stream if sp else None,
        student_batch=sp.batch if sp else None,
        has_id_image=has_id_image,
        id_image_path=f"/events/{ev.id}/registrations/{reg.id}/student-id-image" if has_id_image else None,
        method=rec.method,
        scanned_at=rec.scanned_at,
    )
    _cid, _club_id, _ev_id = ev.college_id, ev.club_id, ev.id
    db.commit()
    emit_sync(college_id=_cid, domains=("events", "wallet", "notifications"), club_id=_club_id, event_id=_ev_id)
    return out


@router.post("/{event_id}/attendance/manual", response_model=AttendanceRecordOut, status_code=status.HTTP_201_CREATED)
def manual_attendance(
    event_id: UUID,
    body: ManualAttendanceRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    ev = _get_event_in_college(db, event_id, user)
    _require_qr_scanner(db, ev, user)
    sess = db.query(AttendanceSession).filter(AttendanceSession.id == body.session_id, AttendanceSession.event_id == ev.id, AttendanceSession.college_id == ev.college_id).first()
    if sess is None or not sess.is_open:
        raise HTTPException(status_code=409, detail="Attendance session is closed or not found.")
    reg = db.query(EventRegistration).filter(EventRegistration.id == body.registration_id, EventRegistration.event_id == ev.id, EventRegistration.college_id == ev.college_id).first()
    if reg is None or reg.status != "confirmed":
        raise HTTPException(status_code=409, detail="Confirmed registration not found.")
    rec = AttendanceRecord(college_id=ev.college_id, session_id=sess.id, registration_id=reg.id, scanned_by_user_id=user.id, method="manual")
    try:
        with db.begin_nested():
            db.add(rec)
            db.flush()
    except IntegrityError:
        raise HTTPException(status_code=409, detail="Attendee already checked in for this session.") from None
    if ev.od_eligible:
        reg.od_marked = True
    attendee = db.query(User).filter(User.id == reg.user_id).one()
    sp = (
        db.query(StudentProfile)
        .filter(StudentProfile.user_id == attendee.id, StudentProfile.college_id == ev.college_id)
        .first()
    )
    idv = (
        db.query(IDVerification)
        .filter(
            IDVerification.user_id == attendee.id,
            IDVerification.college_id == ev.college_id,
            IDVerification.status.in_(("approved", "pending")),
        )
        .order_by(IDVerification.created_at.desc())
        .first()
    )
    has_id_image = idv is not None
    out = AttendanceRecordOut(
        id=rec.id,
        session_id=rec.session_id,
        registration_id=rec.registration_id,
        user_name=attendee.name,
        user_email=attendee.email,
        student_reg_number=sp.reg_number if sp else None,
        student_stream=sp.stream if sp else None,
        student_batch=sp.batch if sp else None,
        has_id_image=has_id_image,
        id_image_path=f"/events/{ev.id}/registrations/{reg.id}/student-id-image" if has_id_image else None,
        method=rec.method,
        scanned_at=rec.scanned_at,
    )
    _cid, _club_id, _ev_id = ev.college_id, ev.club_id, ev.id
    db.commit()
    emit_sync(
        college_id=_cid,
        domains=("events", "wallet", "notifications"),
        club_id=_club_id,
        event_id=_ev_id,
    )
    return out


@router.get("/{event_id}/registrations/{registration_id}/student-id-image")
def get_scanned_student_id_image(
    event_id: UUID,
    registration_id: UUID,
    request: Request,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Authorized event QR scanners only: stream a confirmed attendee's private college ID card image (audit-logged)."""
    ev = _get_event_in_college(db, event_id, user)
    _require_qr_scanner(db, ev, user)

    reg = (
        db.query(EventRegistration)
        .filter(
            EventRegistration.id == registration_id,
            EventRegistration.event_id == ev.id,
            EventRegistration.college_id == ev.college_id,
            EventRegistration.status == "confirmed",
        )
        .first()
    )
    if reg is None:
        raise HTTPException(status_code=404, detail="Confirmed registration not found for this event.")

    idv = (
        db.query(IDVerification)
        .filter(
            IDVerification.user_id == reg.user_id,
            IDVerification.college_id == ev.college_id,
            IDVerification.status.in_(("approved", "pending")),
        )
        .order_by(IDVerification.created_at.desc())
        .first()
    )
    if idv is None:
        raise HTTPException(status_code=404, detail="No submitted college ID image found for this attendee.")

    # `encrypted_files` RLS restricts `is_private=true` rows to owner/founder/system.
    # Only after confirming authorized QR-scanner duty and a confirmed attendee registration
    # in the same college do we briefly enter `temporary_system_rls_context` to read and
    # audit-log that exact attendee's ID card image.
    with temporary_system_rls_context(db):
        file_row = (
            db.query(EncryptedFile)
            .filter(
                EncryptedFile.id == idv.id_card_file_id,
                EncryptedFile.college_id == ev.college_id,
                EncryptedFile.owner_user_id == reg.user_id,
                EncryptedFile.purpose == "id_card",
            )
            .first()
        )
        if file_row is None:
            raise HTTPException(status_code=404, detail="Encrypted ID image file not found.")

        try:
            plaintext = read_encrypted_file_with_audit(
                db,
                file_record=file_row,
                viewer_user_id=user.id,
                reason=f"qr_scan_id_view:event={ev.id}:reg={reg.id}",
                ip_address=request.client.host if request.client else None,
            )
        except (EncryptedFileNotFoundError, EncryptedFileCorruptionError, EncryptedFileStorageError) as exc:
            raise encrypted_file_http_error(exc) from None
    db.commit()
    return Response(
        content=plaintext,
        media_type=file_row.content_type,
        headers={
            "Cache-Control": "no-store, private",
            "Pragma": "no-cache",
            "X-Content-Type-Options": "nosniff",
        },
    )


class _EventScannerAssignIn(BaseModel):
    user_id: UUID


@router.get("/{event_id}/scanners")
def list_event_scanners(
    event_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """List active explicitly assigned event-level QR scanners (organisers & read-only college_admin)."""
    ev = _get_event_in_college(db, event_id, user)
    if user.role != "college_admin":
        require_club_read_private(db, ev.club_id, user)
    rows = (
        db.query(EventScanner, User.name, User.email, User.role)
        .join(User, (User.id == EventScanner.user_id) & (User.college_id == EventScanner.college_id))
        .filter(
            EventScanner.college_id == ev.college_id,
            EventScanner.event_id == ev.id,
            EventScanner.revoked_at.is_(None),
        )
        .order_by(EventScanner.created_at.asc())
        .all()
    )
    return [
        {
            "id": str(sc.id),
            "event_id": str(sc.event_id),
            "user_id": str(sc.user_id),
            "user_name": uname,
            "user_email": uemail,
            "user_role": urole,
            "assigned_by_user_id": str(sc.assigned_by_user_id) if sc.assigned_by_user_id else None,
            "created_at": sc.created_at.isoformat(),
        }
        for sc, uname, uemail, urole in rows
    ]


@router.post("/{event_id}/scanners", status_code=status.HTTP_201_CREATED)
def assign_event_scanner(
    event_id: UUID,
    body: _EventScannerAssignIn,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Explicitly assign QR scanning duty for this event (never automatic for vertical members, never college_admin)."""
    ev = _get_event_in_college(db, event_id, user)
    if user.role != "college_admin":
        require_club_capability(db, ev.club_id, user, ClubCapability.MANAGE_EVENTS)
    else:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Authorised event organisers (Faculty Coordinator or Club Head) assign QR scanning duty.",
        )
    target = (
        db.query(User)
        .filter(User.id == body.user_id, User.college_id == ev.college_id)
        .first()
    )
    if target is None:
        raise HTTPException(status_code=404, detail="Target user not found in your college.")
    if target.status != "active":
        raise HTTPException(status_code=409, detail="Target user account must be active.")
    if target.role == "college_admin":
        raise HTTPException(
            status_code=409,
            detail="College Administrators cannot be assigned QR scanning duty.",
        )
    existing = (
        db.query(EventScanner)
        .filter(
            EventScanner.college_id == ev.college_id,
            EventScanner.event_id == ev.id,
            EventScanner.user_id == target.id,
            EventScanner.revoked_at.is_(None),
        )
        .first()
    )
    if existing is not None:
        return {
            "id": str(existing.id),
            "event_id": str(existing.event_id),
            "user_id": str(existing.user_id),
            "user_name": target.name,
            "user_email": target.email,
            "user_role": target.role,
            "created_at": existing.created_at.isoformat(),
        }
    sc = EventScanner(
        college_id=ev.college_id,
        event_id=ev.id,
        user_id=target.id,
        assigned_by_user_id=user.id,
    )
    db.add(sc)
    db.flush()
    write_audit(
        db,
        action="event.scanner_assigned",
        entity_type="event_scanner",
        entity_id=sc.id,
        actor_user_id=user.id,
        college_id=ev.college_id,
        metadata={"event_id": str(ev.id), "target_user_id": str(target.id)},
    )
    notify_user(
        db,
        user_id=target.id,
        college_id=ev.college_id,
        category="event_scanner_duty",
        title=f"QR Check-In Duty Assigned: {ev.title}",
        body=f"{user.name} assigned you QR attendance scanning duty for {ev.title}.",
        data={"event_id": str(ev.id), "scanner_id": str(sc.id)},
    )
    out = {
        "id": str(sc.id),
        "event_id": str(sc.event_id),
        "user_id": str(sc.user_id),
        "user_name": target.name,
        "user_email": target.email,
        "user_role": target.role,
        "created_at": sc.created_at.isoformat(),
    }
    _cid, _club_id, _ev_id, _tuid, _uid = ev.college_id, ev.club_id, ev.id, target.id, user.id
    db.commit()
    emit_sync(
        college_id=_cid,
        domains=("events", "responsibilities", "notifications"),
        user_ids=(_tuid, _uid),
        club_id=_club_id,
        event_id=_ev_id,
    )
    return out


@router.delete("/{event_id}/scanners/{scanner_id}")
def revoke_event_scanner(
    event_id: UUID,
    scanner_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Immediately revoke an explicitly assigned event-level QR scanning duty."""
    ev = _get_event_in_college(db, event_id, user)
    if user.role == "college_admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Authorised event organisers (Faculty Coordinator or Club Head) manage QR scanning duty.",
        )
    require_club_capability(db, ev.club_id, user, ClubCapability.MANAGE_EVENTS)
    sc = (
        db.query(EventScanner)
        .filter(
            EventScanner.id == scanner_id,
            EventScanner.event_id == ev.id,
            EventScanner.college_id == ev.college_id,
            EventScanner.revoked_at.is_(None),
        )
        .first()
    )
    if sc is None:
        raise HTTPException(status_code=404, detail="Active event scanner assignment not found.")
    sc.revoked_at = datetime.now(UTC)
    target_uid = sc.user_id
    write_audit(
        db,
        action="event.scanner_revoked",
        entity_type="event_scanner",
        entity_id=sc.id,
        actor_user_id=user.id,
        college_id=ev.college_id,
        metadata={"event_id": str(ev.id), "target_user_id": str(target_uid)},
    )
    _cid, _club_id, _ev_id, _uid = ev.college_id, ev.club_id, ev.id, user.id
    db.commit()
    emit_sync(
        college_id=_cid,
        domains=("events", "responsibilities", "notifications"),
        user_ids=(target_uid, _uid),
        club_id=_club_id,
        event_id=_ev_id,
    )
    return {"id": str(sc.id), "revoked": True}
