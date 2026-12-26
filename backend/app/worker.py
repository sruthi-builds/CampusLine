"""Background worker for Stage 1 scheduled jobs (graduation disabling) and future stages.

Run continuously:
    python -m app.worker
Run one sweep (useful in cron / tests):
    python -m app.worker --once
"""

from __future__ import annotations

import argparse
import time
from datetime import UTC, datetime, timedelta

from sqlalchemy import inspect
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import SessionLocal, set_rls_context
from app.models.stage1 import StudentProfile, User, UserSession
from app.models.stage2 import STUDENT_GRADUATION_REVOKED_ROLES, ClubRole
from app.services.audit import write_audit


def run_graduation_sweep(db: Session, *, as_of: datetime | None = None) -> int:
    """Disable student accounts whose graduation cutoff date has passed and revoke their sessions."""
    settings = get_settings()
    now = as_of or datetime.now(UTC)

    set_rls_context(db, is_system=True)

    # Graduated if grad_year < current year, OR same year and past cutoff month/day.
    cutoff_passed_this_year = (now.month, now.day) > (
        settings.graduation_cutoff_month,
        settings.graduation_cutoff_day,
    )
    max_graduated_year = now.year if cutoff_passed_this_year else now.year - 1

    candidates = (
        db.query(User, StudentProfile)
        .join(StudentProfile, StudentProfile.user_id == User.id)
        .filter(
            User.role == "student",
            User.status.notin_(["graduated", "disabled"]),
            StudentProfile.grad_year <= max_graduated_year,
        )
        .all()
    )

    has_club_roles = inspect(db.get_bind()).has_table("club_roles")

    count = 0
    for user, profile in candidates:
        user.status = "graduated"
        user.disabled_reason = f"Graduated (class of {profile.grad_year})"
        db.query(UserSession).filter(
            UserSession.user_id == user.id,
            UserSession.revoked_at.is_(None),
        ).update({"revoked_at": now})

        revoked_roles = 0
        if has_club_roles:
            revoked_roles = (
                db.query(ClubRole)
                .filter(
                    ClubRole.user_id == user.id,
                    ClubRole.removed_at.is_(None),
                    ClubRole.role.in_(STUDENT_GRADUATION_REVOKED_ROLES),
                )
                .update(
                    {
                        "removed_at": now,
                        "removal_reason": f"Student graduated (class of {profile.grad_year})",
                    },
                    synchronize_session=False,
                )
            )

        write_audit(
            db,
            action="worker.student_graduated_disabled",
            entity_type="user",
            entity_id=user.id,
            college_id=user.college_id,
            metadata={
                "grad_year": profile.grad_year,
                "cutoff_year": max_graduated_year,
                "club_roles_revoked": revoked_roles,
            },
        )
        count += 1

    if count > 0:
        db.commit()
    return count


def release_expired_reservations_and_waitlist(db: Session, *, as_of: datetime | None = None) -> int:
    """Release expired pending_payment holds and expired waitlist offers, promoting the next student."""
    from app.api.events import promote_next_waitlisted
    from app.models.stage3 import Event, EventRegistration, PaymentOrder, WaitlistOffer

    if not inspect(db.get_bind()).has_table("event_registrations"):
        return 0

    now = as_of or datetime.now(UTC)
    set_rls_context(db, is_system=True)
    released = 0

    expired_regs = (
        db.query(EventRegistration)
        .filter(
            EventRegistration.status.in_(("pending_payment", "waitlist_offered")),
            EventRegistration.reservation_expires_at.is_not(None),
            EventRegistration.reservation_expires_at <= now,
        )
        .all()
    )
    for reg in expired_regs:
        ev = db.query(Event).filter(Event.id == reg.event_id).with_for_update().first()
        if ev is None:
            continue
        if reg.status == "pending_payment":
            db.query(PaymentOrder).filter(
                PaymentOrder.registration_id == reg.id, PaymentOrder.status == "created"
            ).update({"status": "expired"})
        elif reg.status == "waitlist_offered":
            db.query(WaitlistOffer).filter(
                WaitlistOffer.registration_id == reg.id, WaitlistOffer.status == "offered"
            ).update({"status": "expired", "responded_at": now})
        reg.status = "expired"
        reg.reservation_expires_at = None
        db.flush()
        promote_next_waitlisted(db, ev, now)
        released += 1

    if released > 0:
        db.commit()
    return released


def send_upcoming_event_reminders(db: Session, *, as_of: datetime | None = None, window_hours: int = 24) -> int:
    """Send in-app + email-outbox reminders for confirmed events starting within window_hours, respecting preferences."""
    from app.models.stage1 import Notification
    from app.models.stage3 import Event, EventRegistration
    from app.models.stage4 import NotificationPreference
    from app.services.email_service import send_email

    if not inspect(db.get_bind()).has_table("event_registrations"):
        return 0

    now = as_of or datetime.now(UTC)
    horizon = now + timedelta(hours=window_hours)
    set_rls_context(db, is_system=True)

    rows = (
        db.query(EventRegistration, Event, User)
        .join(Event, Event.id == EventRegistration.event_id)
        .join(User, User.id == EventRegistration.user_id)
        .filter(
            EventRegistration.status == "confirmed",
            Event.is_cancelled.is_(False),
            Event.start_at > now,
            Event.start_at <= horizon,
            User.status == "active",
        )
        .all()
    )
    has_prefs = inspect(db.get_bind()).has_table("notification_preferences")
    sent = 0
    for reg, ev, user in rows:
        pref = (
            db.query(NotificationPreference).filter(NotificationPreference.user_id == user.id).first()
            if has_prefs
            else None
        )
        if pref is not None and not pref.event_reminders_enabled:
            continue

        # Dedup check: avoid sending duplicate 24h reminders for the same registration.
        existing_notes = (
            db.query(Notification)
            .filter(Notification.user_id == user.id, Notification.category == "event_reminder")
            .all()
        )
        if any((n.data_json or {}).get("registration_id") == str(reg.id) for n in existing_notes):
            continue

        if pref is None or pref.in_app_enabled:
            db.add(
                Notification(
                    college_id=user.college_id,
                    user_id=user.id,
                    category="event_reminder",
                    title=f"Upcoming Event: {ev.title}",
                    body=f"Starts at {ev.start_at.isoformat()} · Venue: {ev.venue}",
                    data_json={"registration_id": str(reg.id), "event_id": str(ev.id)},
                )
            )
        if pref is None or pref.email_enabled:
            try:
                send_email(
                    to_email=user.email,
                    subject=f"Reminder: {ev.title} starts soon",
                    body_text=f"Hi {user.name},\n\nYour registered event '{ev.title}' starts at {ev.start_at.isoformat()} at {ev.venue}.\nOpen your CampusLine Wallet for your signed QR pass.",
                )
            except OSError as exc:
                # Keep the in-app notification even if SMTP is temporarily unreachable.
                print(f"[worker] Event reminder email skipped for {user.id}: {exc}")
        sent += 1

    if sent > 0:
        db.commit()
    return sent


def main() -> None:
    parser = argparse.ArgumentParser(description="CampusLine background job worker")
    parser.add_argument("--once", action="store_true", help="Run one sweep and exit")
    args = parser.parse_args()

    settings = get_settings()
    print(f"CampusLine worker started (poll={settings.worker_poll_seconds}s, once={args.once})")

    while True:
        with SessionLocal() as db:
            disabled = run_graduation_sweep(db)
            if disabled:
                print(f"[{datetime.now(UTC).isoformat()}] Disabled {disabled} graduated student(s).")
            released = release_expired_reservations_and_waitlist(db)
            if released:
                print(f"[{datetime.now(UTC).isoformat()}] Released {released} expired reservation(s).")
            reminded = send_upcoming_event_reminders(db)
            if reminded:
                print(f"[{datetime.now(UTC).isoformat()}] Sent {reminded} event reminder(s).")
        if args.once:
            break
        time.sleep(settings.worker_poll_seconds)


if __name__ == "__main__":
    main()
