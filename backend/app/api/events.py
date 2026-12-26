"""Stage 3 API: events, Ferris wheel discovery, bookmarks, teams, registrations, waitlists, sheets, QR/OD."""

from __future__ import annotations

import csv
import io
import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.api.deps import require_college_member, require_student
from app.core.config import get_settings
from app.core.database import (
    configure_mutation_timeouts,
    get_db,
    handle_pg_concurrency_error,
)
from app.models.stage1 import User
from app.models.stage2 import Club
from app.models.stage3 import (
    AttendanceRecord,
    AttendanceRejection,
    AttendanceSession,
    Event,
    EventBookmark,
    EventRegistration,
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
    require_club_capability,
    require_club_read_private,
)
from app.services.qr_signing import sign_ticket_payload, verify_ticket_payload
from app.services.razorpay_service import (
    RazorpayProviderError,
    create_razorpay_order,
    create_razorpay_refund,
)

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
        title=event.title,
        description=event.description,
        category=event.category,
        venue=event.venue,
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
            razorpay_key_id=settings.razorpay_key_id or "rzp_test_demo",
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
                ClubRole.role.in_(("faculty_coordinator", "student_coordinator", "advisor")),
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
        query = query.filter(Event.start_at >= now - timedelta(hours=6), Event.start_at <= end_today)
    elif time_filter == "this_week":
        query = query.filter(Event.start_at >= now - timedelta(hours=6), Event.start_at <= now + timedelta(days=7))
    elif time_filter == "later":
        query = query.filter(Event.start_at > now + timedelta(days=7))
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


@router.get("/check-conflicts")
def check_event_conflicts(
    club_id: UUID = Query(...),
    venue: str = Query(..., min_length=1, max_length=160),
    start_at: datetime = Query(...),
    end_at: datetime = Query(...),
    exclude_event_id: UUID | None = Query(default=None),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Non-blocking conflict checker for overlapping time, same venue, or same club events."""
    require_club_capability(db, club_id, user, ClubCapability.MANAGE_EVENTS)
    if end_at <= start_at:
        raise HTTPException(status_code=422, detail="end_at must be after start_at.")

    q = (
        db.query(Event, Club.name)
        .join(Club, (Club.id == Event.club_id) & (Club.college_id == Event.college_id))
        .filter(
            Event.college_id == user.college_id,
            Event.is_cancelled.is_(False),
            Event.start_at < end_at,
            Event.end_at > start_at,
        )
    )
    if exclude_event_id is not None:
        q = q.filter(Event.id != exclude_event_id)

    venue_norm = venue.strip().lower()
    conflicts = []
    for ev, cname in q.order_by(Event.start_at.asc()).all():
        reasons = []
        if ev.venue.strip().lower() == venue_norm:
            reasons.append("same_venue")
        if ev.club_id == club_id:
            reasons.append("same_club")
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
    return {"has_conflicts": len(conflicts) > 0, "conflicts": conflicts}


@router.get("/{event_id}/analytics")
def get_event_analytics(
    event_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Authorized coordinator/advisor payment & registration analytics (never leaks secrets)."""
    ev = _get_event_in_college(db, event_id, user)
    require_club_read_private(db, ev.club_id, user)

    regs = (
        db.query(EventRegistration)
        .filter(EventRegistration.college_id == ev.college_id, EventRegistration.event_id == ev.id)
        .all()
    )
    reg_ids = [r.id for r in regs]
    orders = (
        db.query(PaymentOrder)
        .filter(PaymentOrder.college_id == ev.college_id, PaymentOrder.registration_id.in_(reg_ids))
        .all()
        if reg_ids
        else []
    )
    status_counts = {
        "total_applications": len(regs),
        "pending_applications": sum(1 for r in regs if r.status in ("pending_payment", "waitlist_offered")),
        "confirmed_registrations": sum(1 for r in regs if r.status == "confirmed"),
        "cancelled_registrations": sum(1 for r in regs if r.status in ("cancelled", "expired")),
        "waitlisted_registrations": sum(1 for r in regs if r.status == "waitlisted"),
        "refunded_registrations": sum(1 for r in regs if r.status == "refunded"),
    }
    paid_orders = [o for o in orders if o.status == "paid"]
    refunded_orders = [o for o in orders if o.status == "refunded"]
    return {
        "event_id": str(ev.id),
        "title": ev.title,
        "capacity": ev.capacity,
        "price_paise": ev.price_paise,
        "currency": ev.currency,
        **status_counts,
        "successful_payments": len(paid_orders),
        "amount_collected_paise": sum(o.amount_paise for o in paid_orders),
        "refunded_count": len(refunded_orders),
        "refunded_amount_paise": sum(o.amount_paise for o in refunded_orders),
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
    """Create an event (requires `MANAGE_EVENTS`: faculty coordinator or student coordinator)."""
    if body.end_at <= body.start_at:
        raise HTTPException(status_code=422, detail="end_at must be after start_at.")
    if body.team_max_size < body.team_min_size:
        raise HTTPException(status_code=422, detail="team_max_size must be >= team_min_size.")

    club, _ = require_club_capability(db, body.club_id, user, ClubCapability.MANAGE_EVENTS)
    ev = Event(
        college_id=club.college_id,
        club_id=club.id,
        title=body.title.strip(),
        description=body.description,
        category=body.category.strip(),
        venue=body.venue.strip(),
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
    db.commit()
    return out


@router.patch("/{event_id}", response_model=EventOut)
def update_event(
    event_id: UUID,
    body: EventUpdateRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    ev = _get_event_in_college(db, event_id, user, lock=True)
    club, _ = require_club_capability(db, ev.club_id, user, ClubCapability.MANAGE_EVENTS)
    for field in (
        "title",
        "description",
        "category",
        "venue",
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
            setattr(ev, field, val.strip() if isinstance(val, str) and field in ("title", "category", "venue", "external_reg_url") else val)
    if body.tags is not None:
        ev.tags_json = [t.strip() for t in body.tags if t.strip()]
    if ev.end_at <= ev.start_at:
        raise HTTPException(status_code=422, detail="end_at must be after start_at.")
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
    db.commit()
    return out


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
            reg_status = "pending_payment"
            expires_at = now + timedelta(minutes=settings.payment_hold_minutes)
        else:
            reg_status = "confirmed"
            expires_at = None

        reg = EventRegistration(
            college_id=ev.college_id,
            event_id=ev.id,
            user_id=user.id,
            team_id=body.team_id,
            status=reg_status,
            answers_json=body.answers_json or {},
            reservation_expires_at=expires_at,
            amount_paise=ev.price_paise,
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
            try:
                rzp = create_razorpay_order(
                    amount_paise=ev.price_paise,
                    currency=ev.currency,
                    receipt=f"ev_{reg.id.hex[:16]}",
                    notes={"event_id": str(ev.id), "registration_id": str(reg.id)},
                )
            except RazorpayProviderError as exc:
                raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None
            except RuntimeError as exc:
                raise HTTPException(status_code=503, detail=str(exc)) from None
            order = PaymentOrder(
                college_id=ev.college_id,
                registration_id=reg.id,
                user_id=user.id,
                provider=rzp["provider"],
                provider_order_id=rzp["provider_order_id"],
                amount_paise=ev.price_paise,
                currency=ev.currency,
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
            college_id=ev.college_id,
            metadata={"event_id": str(ev.id), "status": reg_status, "amount_paise": ev.price_paise},
        )
        db.flush()
        out = _serialize_reg(reg, event_title=ev.title, member=user, qr_payload=qr_payload, order=order)
        db.commit()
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
            try:
                rfnd = create_razorpay_refund(
                    payment_id=payment_id,
                    amount_paise=paid_order.amount_paise,
                    notes={"registration_id": str(reg.id)},
                )
            except ValueError as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from None
            except RazorpayProviderError as exc:
                raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None
            except RuntimeError as exc:
                raise HTTPException(status_code=503, detail=str(exc)) from None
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
        db.commit()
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
            settings = get_settings()
            reg.status = "pending_payment"
            reg.reservation_expires_at = now + timedelta(minutes=settings.payment_hold_minutes)
            try:
                rzp = create_razorpay_order(
                    amount_paise=ev.price_paise,
                    currency=ev.currency,
                    receipt=f"wl_{reg.id.hex[:16]}",
                    notes={"event_id": str(ev.id), "registration_id": str(reg.id)},
                )
            except RazorpayProviderError as exc:
                raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None
            except RuntimeError as exc:
                raise HTTPException(status_code=503, detail=str(exc)) from None
            order = PaymentOrder(
                college_id=ev.college_id,
                registration_id=reg.id,
                user_id=user.id,
                provider=rzp["provider"],
                provider_order_id=rzp["provider_order_id"],
                amount_paise=ev.price_paise,
                currency=ev.currency,
                status="created",
            )
            db.add(order)
            db.flush()
        else:
            reg.status = "confirmed"
            reg.reservation_expires_at = None
            qr_payload = _issue_qr_ticket(db, reg).qr_payload

        out = _serialize_reg(reg, event_title=ev.title, member=user, qr_payload=qr_payload, order=order)
        db.commit()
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
    """Registration sheet & manual attendee search (advisor read-only allowed)."""
    ev = _get_event_in_college(db, event_id, user)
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
    db.commit()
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
    require_club_capability(db, ev.club_id, user, ClubCapability.SCAN_QR)
    sess = AttendanceSession(
        college_id=ev.college_id, event_id=ev.id, name=body.name.strip(), created_by_user_id=user.id
    )
    db.add(sess)
    db.flush()
    out = AttendanceSessionOut(id=sess.id, event_id=sess.event_id, name=sess.name, is_open=sess.is_open, created_at=sess.created_at)
    db.commit()
    return out


@router.get("/{event_id}/attendance/sessions", response_model=list[AttendanceSessionOut])
def list_attendance_sessions(event_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    ev = _get_event_in_college(db, event_id, user)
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
    require_club_capability(db, ev.club_id, user, ClubCapability.SCAN_QR)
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
    db.commit()
    return out


@router.post("/{event_id}/attendance/scan", response_model=AttendanceRecordOut, status_code=status.HTTP_201_CREATED)
def scan_qr_attendance(
    event_id: UUID,
    body: QrScanRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    ev = _get_event_in_college(db, event_id, user)
    require_club_capability(db, ev.club_id, user, ClubCapability.SCAN_QR)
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
    out = AttendanceRecordOut(id=rec.id, session_id=rec.session_id, registration_id=rec.registration_id, user_name=attendee.name, user_email=attendee.email, method=rec.method, scanned_at=rec.scanned_at)
    db.commit()
    return out


@router.post("/{event_id}/attendance/manual", response_model=AttendanceRecordOut, status_code=status.HTTP_201_CREATED)
def manual_attendance(
    event_id: UUID,
    body: ManualAttendanceRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    ev = _get_event_in_college(db, event_id, user)
    require_club_capability(db, ev.club_id, user, ClubCapability.SCAN_QR)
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
    out = AttendanceRecordOut(id=rec.id, session_id=rec.session_id, registration_id=rec.registration_id, user_name=attendee.name, user_email=attendee.email, method=rec.method, scanned_at=rec.scanned_at)
    db.commit()
    return out
