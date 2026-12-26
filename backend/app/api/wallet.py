"""Stage 3 API: Student Wallet (offline-cacheable signed QR tickets) & registrations."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.deps import require_college_member
from app.core.database import get_db
from app.models.stage1 import User
from app.models.stage2 import Club
from app.models.stage3 import AttendanceRecord, Event, EventRegistration, QrTicket
from app.schemas.stage3 import RegistrationOut, WalletTicketOut

router = APIRouter(prefix="/wallet", tags=["wallet"])


@router.get("/tickets", response_model=list[WalletTicketOut])
def list_wallet_tickets(
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(QrTicket, EventRegistration, Event, Club.name)
        .join(EventRegistration, EventRegistration.id == QrTicket.registration_id)
        .join(Event, Event.id == QrTicket.event_id)
        .join(Club, Club.id == Event.club_id)
        .filter(
            QrTicket.college_id == user.college_id,
            QrTicket.user_id == user.id,
            QrTicket.is_revoked.is_(False),
            EventRegistration.status == "confirmed",
        )
        .order_by(Event.start_at.asc())
        .all()
    )
    out: list[WalletTicketOut] = []
    for ticket, reg, ev, cname in rows:
        attended = (
            db.query(AttendanceRecord.id)
            .filter(AttendanceRecord.college_id == user.college_id, AttendanceRecord.registration_id == reg.id)
            .first()
            is not None
        )
        out.append(
            WalletTicketOut(
                registration_id=reg.id,
                event_id=ev.id,
                event_title=ev.title,
                club_name=cname,
                venue=ev.venue,
                start_at=ev.start_at,
                end_at=ev.end_at,
                status=reg.status,
                amount_paise=reg.amount_paise,
                currency=ev.currency,
                od_eligible=ev.od_eligible,
                od_marked=reg.od_marked,
                attended=attended,
                qr_payload=ticket.qr_payload,
                accent_color=ev.accent_color,
            )
        )
    return out


@router.get("/my-registrations", response_model=list[RegistrationOut])
def list_my_registrations(
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(EventRegistration, Event.title)
        .join(Event, Event.id == EventRegistration.event_id)
        .filter(EventRegistration.college_id == user.college_id, EventRegistration.user_id == user.id)
        .order_by(EventRegistration.created_at.desc())
        .all()
    )
    out: list[RegistrationOut] = []
    for reg, etitle in rows:
        qr = db.query(QrTicket.qr_payload).filter(QrTicket.registration_id == reg.id, QrTicket.is_revoked.is_(False)).scalar()
        out.append(
            RegistrationOut(
                id=reg.id,
                event_id=reg.event_id,
                event_title=etitle,
                user_id=reg.user_id,
                user_name=user.name,
                user_email=user.email,
                team_id=reg.team_id,
                status=reg.status,
                answers_json=reg.answers_json or {},
                sheet_notes=reg.sheet_notes,
                reservation_expires_at=reg.reservation_expires_at,
                amount_paise=reg.amount_paise,
                od_marked=reg.od_marked,
                qr_payload=qr,
                created_at=reg.created_at,
            )
        )
    return out
