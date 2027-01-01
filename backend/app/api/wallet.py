"""Stage 3 API: Student Wallet (offline-cacheable signed QR tickets), registrations & payment ledger."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.deps import require_student
from app.core.database import get_db
from app.models.stage1 import User
from app.models.stage2 import Club
from app.models.stage3 import AttendanceRecord, Event, EventRegistration, PaymentOrder, QrTicket
from app.schemas.stage3 import PaymentTransactionOut, RegistrationOut, WalletTicketOut

router = APIRouter(prefix="/wallet", tags=["wallet"])


def _compute_ticket_state(reg_status: str, *, attended: bool, is_revoked: bool) -> str:
    if reg_status == "refunded":
        return "refunded"
    if reg_status in ("cancelled", "expired") or is_revoked:
        return "cancelled"
    if attended:
        return "used"
    return "valid"


@router.get("/tickets", response_model=list[WalletTicketOut])
def list_wallet_tickets(
    include_inactive: bool = Query(default=False),
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    q = (
        db.query(QrTicket, EventRegistration, Event, Club.name)
        .join(EventRegistration, EventRegistration.id == QrTicket.registration_id)
        .join(Event, Event.id == QrTicket.event_id)
        .join(Club, Club.id == Event.club_id)
        .filter(
            QrTicket.college_id == user.college_id,
            QrTicket.user_id == user.id,
        )
    )
    if not include_inactive:
        q = q.filter(
            QrTicket.is_revoked.is_(False),
            EventRegistration.status == "confirmed",
        )
    rows = q.order_by(Event.start_at.asc()).all()

    out: list[WalletTicketOut] = []
    for ticket, reg, ev, cname in rows:
        attended = (
            db.query(AttendanceRecord.id)
            .filter(AttendanceRecord.college_id == user.college_id, AttendanceRecord.registration_id == reg.id)
            .first()
            is not None
        )
        tstate = _compute_ticket_state(reg.status, attended=attended, is_revoked=ticket.is_revoked)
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
                ticket_state=tstate,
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


@router.get("/transactions", response_model=list[PaymentTransactionOut])
def list_my_transactions(
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    """Return payment order ledger for the authenticated college member."""
    rows = (
        db.query(PaymentOrder, EventRegistration.event_id, Event.title)
        .join(EventRegistration, EventRegistration.id == PaymentOrder.registration_id)
        .join(Event, Event.id == EventRegistration.event_id)
        .filter(
            PaymentOrder.college_id == user.college_id,
            PaymentOrder.user_id == user.id,
        )
        .order_by(PaymentOrder.created_at.desc())
        .limit(100)
        .all()
    )
    return [
        PaymentTransactionOut(
            id=order.id,
            registration_id=order.registration_id,
            event_id=event_id,
            event_title=event_title,
            provider=order.provider,
            provider_order_id=order.provider_order_id,
            provider_payment_id=order.provider_payment_id,
            amount_paise=order.amount_paise,
            currency=order.currency,
            status=order.status,
            refund_id=order.refund_id,
            paid_at=order.paid_at,
            refunded_at=order.refunded_at,
            created_at=order.created_at,
        )
        for order, event_id, event_title in rows
    ]


@router.get("/my-registrations", response_model=list[RegistrationOut])
def list_my_registrations(
    user: User = Depends(require_student),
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
        qr = (
            db.query(QrTicket.qr_payload)
            .filter(QrTicket.registration_id == reg.id, QrTicket.is_revoked.is_(False))
            .scalar()
            if reg.status == "confirmed"
            else None
        )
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
