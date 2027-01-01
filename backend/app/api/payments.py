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
from app.services.qr_signing import sign_fest_pass_payload
from app.services.razorpay_service import (
    RazorpayProviderError,
    create_razorpay_payment_link,
    fetch_razorpay_order_payments,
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
    # Lookup unlocked first so locks are always acquired in canonical order: Event -> EventRegistration -> PaymentOrder.
    order_meta = (
        db.query(PaymentOrder.id, PaymentOrder.registration_id, EventRegistration.event_id)
        .join(EventRegistration, EventRegistration.id == PaymentOrder.registration_id)
        .filter(
            PaymentOrder.provider_order_id == body.provider_order_id,
            PaymentOrder.college_id == user.college_id,
            PaymentOrder.user_id == user.id,
        )
        .first()
    )
    if order_meta is None:
        raise HTTPException(status_code=404, detail="Payment order not found")

    if not verify_payment_signature(body.provider_order_id, body.provider_payment_id, body.razorpay_signature):
        raise HTTPException(status_code=400, detail="Invalid payment signature; booking NOT confirmed.")

    order_id_pk, reg_id_pk, event_id_pk = order_meta
    db.query(Event).filter(Event.id == event_id_pk, Event.college_id == user.college_id).with_for_update().one()
    db.query(EventRegistration).filter(EventRegistration.id == reg_id_pk, EventRegistration.college_id == user.college_id).with_for_update().one()
    order = (
        db.query(PaymentOrder)
        .filter(PaymentOrder.id == order_id_pk, PaymentOrder.college_id == user.college_id, PaymentOrder.user_id == user.id)
        .with_for_update()
        .one()
    )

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
    # Lookup unlocked first so locks are always acquired in canonical order: Event -> EventRegistration -> PaymentOrder.
    order_meta = (
        db.query(PaymentOrder.id, PaymentOrder.registration_id, EventRegistration.event_id)
        .join(EventRegistration, EventRegistration.id == PaymentOrder.registration_id)
        .filter(
            PaymentOrder.provider_order_id == body.provider_order_id,
            PaymentOrder.college_id == user.college_id,
            PaymentOrder.user_id == user.id,
        )
        .first()
    )
    if order_meta is None:
        raise HTTPException(status_code=404, detail="Payment order not found")

    order_id_pk, reg_id_pk, event_id_pk = order_meta
    ev = db.query(Event).filter(Event.id == event_id_pk, Event.college_id == user.college_id).with_for_update().one()
    reg = db.query(EventRegistration).filter(EventRegistration.id == reg_id_pk, EventRegistration.college_id == user.college_id).with_for_update().one()
    order = (
        db.query(PaymentOrder)
        .filter(PaymentOrder.id == order_id_pk, PaymentOrder.college_id == user.college_id, PaymentOrder.user_id == user.id)
        .with_for_update()
        .one()
    )
    if order.status == "paid":
        raise HTTPException(status_code=409, detail="Order is already paid.")
    if order.status == "refunded":
        raise HTTPException(status_code=409, detail="Order has already been refunded.")
    if order.status == "expired":
        raise HTTPException(status_code=409, detail="Order has already expired.")
    if order.status == "failed":
        return {"status": "failed", "seat_released": False}
    now = datetime.now(UTC)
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
    reconcile: bool = Query(default=False),
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    """Read-only server-authoritative payment status check (with optional Razorpay reconciliation)."""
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
        if reconcile and order.status == "created":
            _exp_amt, _exp_cur = order.amount_paise, order.currency
            _order_pk, _reg_pk = order.id, order.registration_id
            db.commit()  # release any read transaction before network call
            try:
                payments = fetch_razorpay_order_payments(oid)
            except RazorpayProviderError:
                payments = []
            for p_item in payments:
                if (
                    isinstance(p_item, dict)
                    and p_item.get("status") == "captured"
                    and int(p_item.get("amount") or -1) == _exp_amt
                    and str(p_item.get("currency") or "").upper() == _exp_cur.upper()
                    and p_item.get("id")
                ):
                    reg_meta = db.query(EventRegistration.event_id).filter(EventRegistration.id == _reg_pk, EventRegistration.college_id == user.college_id).first()
                    if reg_meta is not None:
                        db.query(Event).filter(Event.id == reg_meta[0], Event.college_id == user.college_id).with_for_update().one()
                        db.query(EventRegistration).filter(EventRegistration.id == _reg_pk, EventRegistration.college_id == user.college_id).with_for_update().one()
                        locked_ord = db.query(PaymentOrder).filter(PaymentOrder.id == _order_pk, PaymentOrder.college_id == user.college_id).with_for_update().one()
                        if locked_ord.status == "created":
                            _finalize_paid_order(db, locked_ord, str(p_item["id"]), datetime.now(UTC))
                            db.commit()
                    break
            order = db.query(PaymentOrder).filter(PaymentOrder.id == _order_pk, PaymentOrder.college_id == user.college_id).one()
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
        if reconcile and fp.status == "pending_payment" and fp.provider_order_id:
            _exp_amt = fp.amount_paise
            _fp_pk, _pass_pk = fp.id, fp.pass_id
            db.commit()  # release read transaction before network call
            try:
                payments = fetch_razorpay_order_payments(oid)
            except RazorpayProviderError:
                payments = []
            for p_item in payments:
                if (
                    isinstance(p_item, dict)
                    and p_item.get("status") == "captured"
                    and int(p_item.get("amount") or -1) == _exp_amt
                    and str(p_item.get("currency") or "").upper() == "INR"
                    and p_item.get("id")
                ):
                    pass_meta = (
                        db.query(FestPass.fest_id)
                        .filter(FestPass.id == _pass_pk, FestPass.college_id == user.college_id)
                        .first()
                    )
                    if pass_meta is not None:
                        fest_row = db.query(Fest).filter(Fest.id == pass_meta[0], Fest.college_id == user.college_id).with_for_update().one()
                        fp_def = db.query(FestPass).filter(FestPass.id == _pass_pk, FestPass.college_id == user.college_id).with_for_update().one()
                        locked_fp = (
                            db.query(FestPassPurchase)
                            .filter(FestPassPurchase.id == _fp_pk, FestPassPurchase.college_id == user.college_id)
                            .with_for_update()
                            .one()
                        )
                        if locked_fp.status == "pending_payment":
                            locked_fp.status = "confirmed"
                            locked_fp.provider_payment_id = str(p_item["id"])
                            locked_fp.paid_at = datetime.now(UTC)
                            locked_fp.reservation_expires_at = None
                            locked_fp.failure_reason = None
                            if not locked_fp.qr_token:
                                locked_fp.qr_token = sign_fest_pass_payload(locked_fp.id, fest_row.id, user.id)
                            notify_user(
                                db,
                                user_id=user.id,
                                college_id=user.college_id,
                                category="event_booking",
                                title=f"Fest Pass Confirmed: {fp_def.name}",
                                body=f"Your pass for {fest_row.name} is now active!",
                                data={"fest_id": str(fest_row.id), "purchase_id": str(locked_fp.id)},
                            )
                            write_audit(
                                db,
                                action="fest.pass_payment_reconciled",
                                entity_type="fest_pass_purchase",
                                entity_id=locked_fp.id,
                                actor_user_id=user.id,
                                college_id=user.college_id,
                            )
                            db.commit()
                    break
            fp = db.query(FestPassPurchase).filter(FestPassPurchase.id == _fp_pk, FestPassPurchase.college_id == user.college_id).one()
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
        if order.status != "created":
            raise HTTPException(status_code=409, detail=f"Order is no longer payable (status: {order.status}).")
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
    # Unlocked lookup first so locks are acquired in canonical order: Fest -> FestPass -> FestPassPurchase.
    meta = (
        db.query(FestPassPurchase.id, FestPassPurchase.pass_id, FestPass.fest_id)
        .join(FestPass, FestPass.id == FestPassPurchase.pass_id)
        .filter(
            FestPassPurchase.provider_order_id == body.provider_order_id,
            FestPassPurchase.college_id == user.college_id,
            FestPassPurchase.user_id == user.id,
        )
        .first()
    )
    if meta is None:
        raise HTTPException(status_code=404, detail="Fest pass order not found.")
    if not verify_payment_signature(body.provider_order_id, body.provider_payment_id, body.razorpay_signature):
        raise HTTPException(status_code=400, detail="Invalid payment signature; fest pass NOT confirmed.")
    purch_pk, pass_pk, fest_pk = meta
    fest = db.query(Fest).filter(Fest.id == fest_pk, Fest.college_id == user.college_id).with_for_update().one()
    fp = db.query(FestPass).filter(FestPass.id == pass_pk, FestPass.college_id == user.college_id).with_for_update().one()
    purch = (
        db.query(FestPassPurchase)
        .filter(
            FestPassPurchase.id == purch_pk,
            FestPassPurchase.college_id == user.college_id,
            FestPassPurchase.user_id == user.id,
        )
        .with_for_update()
        .one()
    )
    if purch.status == "confirmed":
        if not purch.qr_token:
            purch.qr_token = sign_fest_pass_payload(purch.id, fest.id, user.id)
            db.commit()
        return {"status": "confirmed", "purchase_id": str(purch.id), "qr_payload": purch.qr_token}
    if purch.status not in ("pending_payment", "payment_failed", "expired"):
        raise HTTPException(status_code=409, detail=f"Fest pass order cannot be confirmed (status: {purch.status}).")
    now = datetime.now(UTC)
    purch.status = "confirmed"
    purch.provider_payment_id = body.provider_payment_id
    purch.paid_at = now
    purch.reservation_expires_at = None
    purch.failure_reason = None
    if not purch.qr_token:
        purch.qr_token = sign_fest_pass_payload(purch.id, fest.id, user.id)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="You already hold an active confirmed pass for this fest.") from None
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
    _cid, _uid, _pid, _qr = purch.college_id, user.id, str(purch.id), purch.qr_token
    db.commit()
    emit_sync(college_id=_cid, domains=("events", "wallet", "notifications"), user_ids=(_uid,))
    return {"status": "confirmed", "purchase_id": _pid, "qr_payload": _qr}


@router.post("/fest-fail")
def fail_fest_pass_payment(
    body: PaymentFailRequest,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    # Unlocked lookup first so locks are acquired in canonical order: Fest -> FestPass -> FestPassPurchase.
    meta = (
        db.query(FestPassPurchase.id, FestPassPurchase.pass_id, FestPass.fest_id)
        .join(FestPass, FestPass.id == FestPassPurchase.pass_id)
        .filter(
            FestPassPurchase.provider_order_id == body.provider_order_id,
            FestPassPurchase.college_id == user.college_id,
            FestPassPurchase.user_id == user.id,
        )
        .first()
    )
    if meta is None:
        raise HTTPException(status_code=404, detail="Fest pass order not found.")
    purch_pk, pass_pk, fest_pk = meta
    db.query(Fest).filter(Fest.id == fest_pk, Fest.college_id == user.college_id).with_for_update().one()
    db.query(FestPass).filter(FestPass.id == pass_pk, FestPass.college_id == user.college_id).with_for_update().one()
    purch = (
        db.query(FestPassPurchase)
        .filter(
            FestPassPurchase.id == purch_pk,
            FestPassPurchase.college_id == user.college_id,
            FestPassPurchase.user_id == user.id,
        )
        .with_for_update()
        .one()
    )
    if purch.status == "confirmed":
        raise HTTPException(status_code=409, detail="Fest pass is already confirmed.")
    if purch.status == "refunded":
        raise HTTPException(status_code=409, detail="Fest pass has already been refunded.")
    if purch.status == "cancelled":
        raise HTTPException(status_code=409, detail="Fest pass has already been cancelled.")
    if purch.status in ("expired", "payment_failed"):
        return {"status": purch.status, "seat_released": False}
    purch.status = "payment_failed"
    purch.failure_reason = (body.reason or "cancelled_by_student")[:240]
    purch.reservation_expires_at = None
    write_audit(db, action="fest.pass_payment_failed", entity_type="fest_pass_purchase", entity_id=purch.id, actor_user_id=user.id, college_id=purch.college_id)
    _cid, _uid = purch.college_id, user.id
    db.commit()
    emit_sync(college_id=_cid, domains=("events", "wallet"), user_ids=(_uid,))
    return {"status": "payment_failed", "seat_released": True}


@router.post("/webhook")
async def razorpay_webhook(
    request: Request,
    x_razorpay_signature: str = Header(default=""),
    x_razorpay_event_id: str = Header(default=""),
    db: Session = Depends(get_db),
):
    """Idempotent Razorpay webhook receiver (signature, amount, currency, and payment_link verified)."""
    raw_body = await request.body()
    if not verify_webhook_signature(raw_body, x_razorpay_signature):
        raise HTTPException(status_code=400, detail="Invalid webhook signature.")

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise HTTPException(status_code=400, detail="Invalid JSON payload.") from None

    event_type = str(payload.get("event", "unknown"))
    payload_obj = payload.get("payload") or {}
    payment_entity = (payload_obj.get("payment") or {}).get("entity", {})
    payment_link_entity = (payload_obj.get("payment_link") or {}).get("entity", {})

    order_id = str(payment_entity.get("order_id") or payment_link_entity.get("reference_id") or "").strip()
    payment_id = str(payment_entity.get("id") or "").strip()
    raw_amount = payment_entity.get("amount") if payment_entity.get("amount") is not None else payment_link_entity.get("amount")
    raw_currency = payment_entity.get("currency") or payment_link_entity.get("currency")
    event_key = x_razorpay_event_id.strip() or f"{event_type}:{order_id}:{payment_id}"

    if not order_id:
        raise HTTPException(status_code=400, detail="Missing order_id in webhook payload.")

    with temporary_system_rls_context(db):
        if db.query(PaymentWebhookEvent.event_key).filter(PaymentWebhookEvent.event_key == event_key).first() is not None:
            return {"status": "duplicate_ignored", "event_key": event_key}

        # Unlocked lookup first so we acquire row locks strictly in canonical order.
        order_meta = (
            db.query(PaymentOrder.id, PaymentOrder.registration_id, PaymentOrder.college_id, EventRegistration.event_id)
            .join(EventRegistration, EventRegistration.id == PaymentOrder.registration_id)
            .filter(PaymentOrder.provider_order_id == order_id)
            .first()
        )
        fest_meta = (
            db.query(FestPassPurchase.id, FestPassPurchase.pass_id, FestPassPurchase.college_id, FestPass.fest_id)
            .join(FestPass, FestPass.id == FestPassPurchase.pass_id)
            .filter(FestPassPurchase.provider_order_id == order_id)
            .first()
            if order_meta is None
            else None
        )
        if order_meta is None and fest_meta is None:
            raise HTTPException(status_code=404, detail="Order not found.")

        order: PaymentOrder | None = None
        reg: EventRegistration | None = None
        ev: Event | None = None
        fest_purch: FestPassPurchase | None = None
        fest_row: Fest | None = None
        fp_def: FestPass | None = None

        if order_meta is not None:
            o_pk, r_pk, target_college_id, e_pk = order_meta
            ev = db.query(Event).filter(Event.id == e_pk, Event.college_id == target_college_id).with_for_update().one()
            reg = db.query(EventRegistration).filter(EventRegistration.id == r_pk, EventRegistration.college_id == target_college_id).with_for_update().one()
            order = db.query(PaymentOrder).filter(PaymentOrder.id == o_pk, PaymentOrder.college_id == target_college_id).with_for_update().one()
            expected_amount = order.amount_paise
            expected_currency = (order.currency or "INR").upper()
        else:
            fp_pk, pass_pk, target_college_id, fest_pk = fest_meta  # type: ignore[misc]
            fest_row = db.query(Fest).filter(Fest.id == fest_pk, Fest.college_id == target_college_id).with_for_update().one()
            fp_def = db.query(FestPass).filter(FestPass.id == pass_pk, FestPass.college_id == target_college_id).with_for_update().one()
            fest_purch = db.query(FestPassPurchase).filter(FestPassPurchase.id == fp_pk, FestPassPurchase.college_id == target_college_id).with_for_update().one()
            expected_amount = fest_purch.amount_paise
            expected_currency = "INR"

        # Strictly verify payment ID, amount & currency on capture/payment_link.paid webhooks
        # BEFORE inserting PaymentWebhookEvent so malformed retries remain recoverable.
        is_capture_event = event_type in ("payment.captured", "payment_link.paid")
        if is_capture_event and not payment_id:
            raise HTTPException(
                status_code=400,
                detail="Missing payment ID in capture webhook payload.",
            )
        if is_capture_event:
            try:
                paid_amount = int(raw_amount) if raw_amount is not None else -1
            except (TypeError, ValueError):
                paid_amount = -1
            paid_currency = str(raw_currency or "").strip().upper()
            if paid_amount != expected_amount or paid_currency != expected_currency:
                write_audit(
                    db,
                    action="payment.webhook_mismatch_rejected",
                    entity_type="payment_order" if order is not None else "fest_pass_purchase",
                    entity_id=order.id if order is not None else fest_purch.id,  # type: ignore[union-attr]
                    college_id=target_college_id,
                    metadata={
                        "event_type": event_type,
                        "expected_amount": expected_amount,
                        "received_amount": paid_amount,
                        "expected_currency": expected_currency,
                        "received_currency": paid_currency,
                    },
                )
                db.commit()
                raise HTTPException(
                    status_code=400,
                    detail="Webhook payment amount or currency does not match order.",
                )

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
        if order is not None and reg is not None and ev is not None:
            if is_capture_event and payment_id:
                reg, _ = _finalize_paid_order(db, order, payment_id, now)
                _sync_ev_id = reg.event_id
            elif event_type in ("payment.failed", "payment_link.cancelled", "payment_link.expired") and order.status == "created":
                order.status = "failed"
                _sync_ev_id = ev.id
                if reg.status == "pending_payment":
                    reg.status = "expired"
                    reg.reservation_expires_at = None
                    db.flush()
                    promote_next_waitlisted(db, ev, now)
        elif fest_purch is not None:
            if is_capture_event and payment_id and fest_purch.status in ("pending_payment", "payment_failed", "expired"):
                try:
                    with db.begin_nested():
                        fest_purch.status = "confirmed"
                        fest_purch.provider_payment_id = payment_id
                        fest_purch.paid_at = now
                        fest_purch.reservation_expires_at = None
                        fest_purch.failure_reason = None
                        if fest_row is not None and not fest_purch.qr_token:
                            fest_purch.qr_token = sign_fest_pass_payload(fest_purch.id, fest_row.id, fest_purch.user_id)
                        db.flush()
                except IntegrityError:
                    # Another active confirmed pass already exists for this user/pass; do not issue duplicate.
                    fest_purch.failure_reason = "duplicate_confirmed_pass_prevented"
                else:
                    if fest_row is not None and fp_def is not None:
                        notify_user(
                            db,
                            user_id=fest_purch.user_id,
                            college_id=target_college_id,
                            category="event_booking",
                            title=f"Fest Pass Confirmed: {fp_def.name}",
                            body=f"Your pass for {fest_row.name} is now active!",
                            data={"fest_id": str(fest_row.id), "purchase_id": str(fest_purch.id)},
                        )
                    write_audit(
                        db,
                        action="fest.pass_payment_confirmed",
                        entity_type="fest_pass_purchase",
                        entity_id=fest_purch.id,
                        actor_user_id=fest_purch.user_id,
                        college_id=target_college_id,
                        metadata={"provider_order_id": order_id, "provider_payment_id": payment_id, "via": "webhook"},
                    )
            elif event_type == "payment.failed" and fest_purch.status == "pending_payment":
                fest_purch.status = "payment_failed"
                fest_purch.failure_reason = str(payment_entity.get("error_description") or "payment_failed")[:240]
                fest_purch.reservation_expires_at = None
            elif event_type in ("payment_link.cancelled", "payment_link.expired") and fest_purch.status == "pending_payment":
                fest_purch.status = "expired"
                fest_purch.reservation_expires_at = None

        db.commit()
    emit_sync(college_id=target_college_id, domains=("events", "wallet", "notifications"), event_id=_sync_ev_id)
    return {"status": "processed", "event_key": event_key}
