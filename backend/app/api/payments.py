"""Stage 3 API: Razorpay test-mode payment confirmation, failure release, and idempotent webhooks."""

from __future__ import annotations

import json
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import require_student
from app.api.events import _issue_qr_ticket, promote_next_waitlisted
from app.core.database import get_db, temporary_system_rls_context
from app.models.stage1 import User
from app.models.stage3 import Event, EventRegistration, PaymentOrder, PaymentWebhookEvent
from app.models.stage4 import Fest, FestPass, FestPassPurchase
from app.schemas.stage3 import PaymentConfirmRequest, PaymentFailRequest
from app.services.audit import notify_user, write_audit
from app.services.razorpay_service import (
    RazorpayProviderError,
    create_razorpay_payment_link,
    verify_payment_signature,
    verify_webhook_signature,
)
from app.services.sync_hub import emit_sync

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
    _cid, _ev_id, _uid = order.college_id, reg.event_id, user.id
    result = {
        "status": "confirmed",
        "registration_id": str(reg.id),
        "event_id": str(reg.event_id),
        "qr_payload": qr_payload,
    }
    db.commit()
    emit_sync(college_id=_cid, domains=("events", "wallet", "notifications"), user_ids=(_uid,), event_id=_ev_id)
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
    if order.status == "refunded":
        raise HTTPException(status_code=409, detail="Order has already been refunded.")
    if order.status == "expired":
        raise HTTPException(status_code=409, detail="Order has already expired.")
    if order.status == "failed":
        return {"status": "failed", "seat_released": False}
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
    _cid, _ev_id, _club_id, _uid = order.college_id, ev.id, ev.club_id, user.id
    db.commit()
    emit_sync(college_id=_cid, domains=("events", "wallet", "notifications"), user_ids=(_uid,), club_id=_club_id, event_id=_ev_id)
    return {"status": "failed", "seat_released": True}


@router.get("/status")
def get_payment_status(
    provider_order_id: str = Query(..., min_length=3, max_length=120),
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    """Read-only server-authoritative payment status check (used by deep-link return & polling)."""
    oid = provider_order_id.strip()
    order = (
        db.query(PaymentOrder)
        .filter(
            PaymentOrder.provider_order_id == oid,
            PaymentOrder.college_id == user.college_id,
            PaymentOrder.user_id == user.id,
        )
        .first()
    )
    if order is not None:
        reg = (
            db.query(EventRegistration)
            .filter(EventRegistration.id == order.registration_id, EventRegistration.college_id == user.college_id)
            .first()
        )
        return {
            "kind": "event",
            "provider_order_id": order.provider_order_id,
            "status": order.status,
            "confirmed": order.status == "paid" and reg is not None and reg.status == "confirmed",
            "registration_id": str(order.registration_id),
            "registration_status": reg.status if reg is not None else None,
            "event_id": str(reg.event_id) if reg is not None else None,
            "amount_paise": order.amount_paise,
            "currency": order.currency,
        }

    fp = (
        db.query(FestPassPurchase)
        .filter(
            FestPassPurchase.provider_order_id == oid,
            FestPassPurchase.college_id == user.college_id,
            FestPassPurchase.user_id == user.id,
        )
        .first()
    )
    if fp is not None:
        return {
            "kind": "fest",
            "provider_order_id": fp.provider_order_id,
            "status": fp.status,
            "confirmed": fp.status == "confirmed",
            "purchase_id": str(fp.id),
            "pass_id": str(fp.pass_id),
            "amount_paise": fp.amount_paise,
            "currency": "INR",
        }

    raise HTTPException(status_code=404, detail="Payment order not found.")


@router.post("/link")
def create_hosted_payment_link(
    body: PaymentFailRequest,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    """Create a hosted Razorpay Payment Link for Expo Go checkout fallback (real creds required)."""
    order = (
        db.query(PaymentOrder)
        .filter(
            PaymentOrder.provider_order_id == body.provider_order_id,
            PaymentOrder.college_id == user.college_id,
            PaymentOrder.user_id == user.id,
        )
        .first()
    )
    if order is not None:
        if order.status == "paid":
            raise HTTPException(status_code=409, detail="Order is already paid.")
        amount_paise = order.amount_paise
        currency = order.currency
        ref_id = order.provider_order_id
        desc = f"CampusLine registration ({ref_id})"
    else:
        fp = (
            db.query(FestPassPurchase)
            .filter(
                FestPassPurchase.provider_order_id == body.provider_order_id,
                FestPassPurchase.college_id == user.college_id,
                FestPassPurchase.user_id == user.id,
            )
            .first()
        )
        if fp is None:
            raise HTTPException(status_code=404, detail="Payment order not found.")
        if fp.status == "confirmed":
            raise HTTPException(status_code=409, detail="Fest pass is already paid.")
        if fp.status != "pending_payment":
            raise HTTPException(status_code=409, detail=f"Fest pass is no longer payable (status: {fp.status}).")
        amount_paise = fp.amount_paise
        currency = "INR"
        ref_id = fp.provider_order_id or str(fp.id)
        desc = f"CampusLine fest pass ({ref_id})"
    try:
        link = create_razorpay_payment_link(
            amount_paise=amount_paise,
            currency=currency,
            description=desc,
            reference_id=ref_id,
            callback_url="campusline://payment-return",
            customer_name=user.name,
            customer_email=user.email,
        )
    except RazorpayProviderError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    return link


@router.post("/fest-confirm")
def confirm_fest_pass_payment(
    body: PaymentConfirmRequest,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    """Verify Razorpay HMAC signature before activating a paid fest pass."""
    purch = (
        db.query(FestPassPurchase)
        .filter(
            FestPassPurchase.provider_order_id == body.provider_order_id,
            FestPassPurchase.college_id == user.college_id,
            FestPassPurchase.user_id == user.id,
        )
        .with_for_update()
        .first()
    )
    if purch is None:
        raise HTTPException(status_code=404, detail="Fest pass order not found.")
    if not verify_payment_signature(body.provider_order_id, body.provider_payment_id, body.razorpay_signature):
        raise HTTPException(status_code=400, detail="Invalid payment signature; fest pass NOT confirmed.")
    if purch.status == "confirmed":
        return {"status": "confirmed", "purchase_id": str(purch.id)}
    if purch.status != "pending_payment":
        raise HTTPException(status_code=409, detail=f"Fest pass order cannot be confirmed (status: {purch.status}).")
    now = datetime.now(UTC)
    purch.status = "confirmed"
    purch.provider_payment_id = body.provider_payment_id
    purch.paid_at = now
    purch.reservation_expires_at = None
    fp = db.query(FestPass).filter(FestPass.id == purch.pass_id).one()
    fest = db.query(Fest).filter(Fest.id == fp.fest_id).one()
    notify_user(
        db,
        user_id=user.id,
        college_id=user.college_id,
        category="event_booking",
        title=f"Fest Pass Confirmed: {fp.name}",
        body=f"Your pass for {fest.name} is now active!",
        data={"fest_id": str(fest.id), "purchase_id": str(purch.id)},
    )
    write_audit(db, action="fest.pass_payment_confirmed", entity_type="fest_pass_purchase", entity_id=purch.id, actor_user_id=user.id, college_id=purch.college_id)
    _cid, _uid, _pid = purch.college_id, user.id, str(purch.id)
    db.commit()
    emit_sync(college_id=_cid, domains=("events", "wallet", "notifications"), user_ids=(_uid,))
    return {"status": "confirmed", "purchase_id": _pid}


@router.post("/fest-fail")
def fail_fest_pass_payment(
    body: PaymentFailRequest,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    purch = (
        db.query(FestPassPurchase)
        .filter(
            FestPassPurchase.provider_order_id == body.provider_order_id,
            FestPassPurchase.college_id == user.college_id,
            FestPassPurchase.user_id == user.id,
        )
        .with_for_update()
        .first()
    )
    if purch is None:
        raise HTTPException(status_code=404, detail="Fest pass order not found.")
    if purch.status == "confirmed":
        raise HTTPException(status_code=409, detail="Fest pass is already confirmed.")
    if purch.status == "refunded":
        raise HTTPException(status_code=409, detail="Fest pass has already been refunded.")
    if purch.status == "cancelled":
        raise HTTPException(status_code=409, detail="Fest pass has already been cancelled.")
    if purch.status == "expired":
        return {"status": "expired", "seat_released": False}
    purch.status = "expired"
    purch.reservation_expires_at = None
    write_audit(db, action="fest.pass_payment_failed", entity_type="fest_pass_purchase", entity_id=purch.id, actor_user_id=user.id, college_id=purch.college_id)
    _cid, _uid = purch.college_id, user.id
    db.commit()
    emit_sync(college_id=_cid, domains=("events", "wallet"), user_ids=(_uid,))
    return {"status": "expired", "seat_released": True}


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
        fest_purch = (
            db.query(FestPassPurchase)
            .filter(FestPassPurchase.provider_order_id == order_id)
            .with_for_update()
            .first()
            if order is None
            else None
        )
        if order is None and fest_purch is None:
            raise HTTPException(status_code=404, detail="Order not found.")

        target_college_id = order.college_id if order is not None else fest_purch.college_id  # type: ignore[union-attr]
        try:
            with db.begin_nested():
                db.add(
                    PaymentWebhookEvent(
                        event_key=event_key,
                        college_id=target_college_id,
                        provider_event_type=event_type,
                        payload_json={"order_id": order_id, "payment_id": payment_id},
                    )
                )
                db.flush()
        except IntegrityError:
            return {"status": "duplicate_ignored", "event_key": event_key}

        now = datetime.now(UTC)
        _sync_ev_id = None
        if order is not None:
            if event_type == "payment.captured" and payment_id:
                reg, _ = _finalize_paid_order(db, order, payment_id, now)
                _sync_ev_id = reg.event_id
            elif event_type == "payment.failed" and order.status == "created":
                order.status = "failed"
                reg = db.query(EventRegistration).filter(EventRegistration.id == order.registration_id).with_for_update().one()
                ev = db.query(Event).filter(Event.id == reg.event_id).with_for_update().one()
                _sync_ev_id = ev.id
                if reg.status == "pending_payment":
                    reg.status = "expired"
                    reg.reservation_expires_at = None
                    db.flush()
                    promote_next_waitlisted(db, ev, now)
        elif fest_purch is not None:
            if event_type == "payment.captured" and payment_id and fest_purch.status == "pending_payment":
                fest_purch.status = "confirmed"
                fest_purch.provider_payment_id = payment_id
                fest_purch.paid_at = now
                fest_purch.reservation_expires_at = None
            elif event_type == "payment.failed" and fest_purch.status == "pending_payment":
                fest_purch.status = "expired"
                fest_purch.reservation_expires_at = None

        db.commit()
    emit_sync(college_id=target_college_id, domains=("events", "wallet", "notifications"), event_id=_sync_ev_id)
    return {"status": "processed", "event_key": event_key}
