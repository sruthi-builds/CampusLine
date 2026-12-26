"""Stage 3 API: Razorpay test-mode payment confirmation, failure release, and idempotent webhooks."""

from __future__ import annotations

import json
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import require_student
from app.api.events import _issue_qr_ticket, promote_next_waitlisted
from app.core.database import get_db, temporary_system_rls_context
from app.models.stage1 import User
from app.models.stage3 import Event, EventRegistration, PaymentOrder, PaymentWebhookEvent
from app.schemas.stage3 import PaymentConfirmRequest, PaymentFailRequest
from app.services.audit import notify_user, write_audit
from app.services.razorpay_service import verify_payment_signature, verify_webhook_signature

router = APIRouter(prefix="/payments", tags=["payments"])


def _finalize_paid_order(db: Session, order: PaymentOrder, payment_id: str, now: datetime) -> tuple[EventRegistration, str]:
    reg = (
        db.query(EventRegistration)
        .filter(EventRegistration.id == order.registration_id, EventRegistration.college_id == order.college_id)
        .with_for_update()
        .one()
    )
    if order.status == "paid":
        ticket = _issue_qr_ticket(db, reg)
        return reg, ticket.qr_payload
    if reg.status not in ("pending_payment", "confirmed"):
        raise HTTPException(status_code=409, detail=f"Reservation is no longer payable (status: {reg.status}).")
    order.status = "paid"
    order.provider_payment_id = payment_id
    order.paid_at = now
    reg.status = "confirmed"
    reg.reservation_expires_at = None
    ticket = _issue_qr_ticket(db, reg)
    ev = db.query(Event).filter(Event.id == reg.event_id).one()
    notify_user(
        db,
        user_id=reg.user_id,
        college_id=reg.college_id,
        category="event_booking",
        title=f"Payment confirmed: {ev.title}",
        body=f"Your booking for {ev.title} is confirmed! Ticket added to Wallet.",
        data={"event_id": str(ev.id), "registration_id": str(reg.id)},
    )
    write_audit(
        db,
        action="payment.confirmed",
        entity_type="payment_order",
        entity_id=order.id,
        actor_user_id=reg.user_id,
        college_id=order.college_id,
        metadata={"provider_order_id": order.provider_order_id, "provider_payment_id": payment_id},
    )
    return reg, ticket.qr_payload


@router.post("/confirm")
def confirm_payment(
    body: PaymentConfirmRequest,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    """Verify Razorpay HMAC-SHA256 signature server-side before confirming booking & issuing QR."""
    order = (
        db.query(PaymentOrder)
        .filter(
            PaymentOrder.provider_order_id == body.provider_order_id,
            PaymentOrder.college_id == user.college_id,
            PaymentOrder.user_id == user.id,
        )
        .with_for_update()
        .first()
    )
    if order is None:
        raise HTTPException(status_code=404, detail="Payment order not found")

    if not verify_payment_signature(body.provider_order_id, body.provider_payment_id, body.razorpay_signature):
        raise HTTPException(status_code=400, detail="Invalid payment signature; booking NOT confirmed.")

    now = datetime.now(UTC)
    reg, qr_payload = _finalize_paid_order(db, order, body.provider_payment_id, now)
    result = {
        "status": "confirmed",
        "registration_id": str(reg.id),
        "event_id": str(reg.event_id),
        "qr_payload": qr_payload,
    }
    db.commit()
    return result


@router.post("/fail")
def fail_payment(
    body: PaymentFailRequest,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    """Mark a failed payment, release seat immediately, and promote next waitlisted user."""
    order = (
        db.query(PaymentOrder)
        .filter(
            PaymentOrder.provider_order_id == body.provider_order_id,
            PaymentOrder.college_id == user.college_id,
            PaymentOrder.user_id == user.id,
        )
        .with_for_update()
        .first()
    )
    if order is None:
        raise HTTPException(status_code=404, detail="Payment order not found")
    if order.status == "paid":
        raise HTTPException(status_code=409, detail="Order is already paid.")
    now = datetime.now(UTC)
    reg = (
        db.query(EventRegistration)
        .filter(EventRegistration.id == order.registration_id, EventRegistration.college_id == order.college_id)
        .with_for_update()
        .one()
    )
    ev = db.query(Event).filter(Event.id == reg.event_id, Event.college_id == reg.college_id).with_for_update().one()
    order.status = "failed"
    if reg.status == "pending_payment":
        reg.status = "expired"
        reg.reservation_expires_at = None
        db.flush()
        promote_next_waitlisted(db, ev, now)
    write_audit(
        db,
        action="payment.failed",
        entity_type="payment_order",
        entity_id=order.id,
        actor_user_id=user.id,
        college_id=order.college_id,
        metadata={"reason": body.reason or "client_reported_failure"},
    )
    db.commit()
    return {"status": "failed", "seat_released": True}


@router.post("/webhook")
async def razorpay_webhook(
    request: Request,
    x_razorpay_signature: str = Header(default=""),
    x_razorpay_event_id: str = Header(default=""),
    db: Session = Depends(get_db),
):
    """Idempotent Razorpay webhook receiver (signature verified; duplicate event_id ignored)."""
    raw_body = await request.body()
    if not verify_webhook_signature(raw_body, x_razorpay_signature):
        raise HTTPException(status_code=400, detail="Invalid webhook signature.")

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise HTTPException(status_code=400, detail="Invalid JSON payload.") from None

    event_type = str(payload.get("event", "unknown"))
    payment_entity = (payload.get("payload") or {}).get("payment", {}).get("entity", {})
    order_id = str(payment_entity.get("order_id", ""))
    payment_id = str(payment_entity.get("id", ""))
    event_key = x_razorpay_event_id.strip() or f"{event_type}:{order_id}:{payment_id}"

    if not order_id:
        raise HTTPException(status_code=400, detail="Missing order_id in webhook payload.")

    with temporary_system_rls_context(db):
        if db.query(PaymentWebhookEvent.event_key).filter(PaymentWebhookEvent.event_key == event_key).first() is not None:
            return {"status": "duplicate_ignored", "event_key": event_key}

        order = (
            db.query(PaymentOrder)
            .filter(PaymentOrder.provider_order_id == order_id)
            .with_for_update()
            .first()
        )
        if order is None:
            raise HTTPException(status_code=404, detail="Order not found.")

        try:
            with db.begin_nested():
                db.add(
                    PaymentWebhookEvent(
                        event_key=event_key,
                        college_id=order.college_id,
                        provider_event_type=event_type,
                        payload_json={"order_id": order_id, "payment_id": payment_id},
                    )
                )
                db.flush()
        except IntegrityError:
            return {"status": "duplicate_ignored", "event_key": event_key}

        now = datetime.now(UTC)
        if event_type == "payment.captured" and payment_id:
            _finalize_paid_order(db, order, payment_id, now)
        elif event_type == "payment.failed" and order.status != "paid":
            order.status = "failed"
            reg = db.query(EventRegistration).filter(EventRegistration.id == order.registration_id).with_for_update().one()
            ev = db.query(Event).filter(Event.id == reg.event_id).with_for_update().one()
            if reg.status == "pending_payment":
                reg.status = "expired"
                reg.reservation_expires_at = None
                db.flush()
                promote_next_waitlisted(db, ev, now)

        db.commit()
    return {"status": "processed", "event_key": event_key}
