"""Background worker for scheduled CampusLine jobs.

Features:
- PostgreSQL advisory locks (`pg_try_advisory_xact_lock`) preventing duplicate execution
  across overlapping worker instances.
- Durable deduplication & retry/backoff via `background_jobs` (never duplicates reminder
  emails even when `in_app_enabled=False` and `email_enabled=True`).
- Safe SMTP exception handling (`OSError`, `SMTPException`, `SSLError`, `RuntimeError`).
- Expiry & release of stale `pending_payment` event and fest-pass holds (canonical lock order).
- Resilient loop with heartbeat row (`dedup_key='worker:heartbeat'`) and clean shutdown.

Run continuously:
    python -m app.worker
Run one sweep (useful in cron / tests):
    python -m app.worker --once
"""

from __future__ import annotations

import argparse
import signal
import smtplib
import ssl
import time
from datetime import UTC, datetime, timedelta

from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import SessionLocal, set_rls_context
from app.models.stage1 import BackgroundJob, Notification, StudentProfile, User, UserSession
from app.models.stage2 import (
    STUDENT_GRADUATION_REVOKED_ROLES,
    ClubRole,
    ClubRoleInvitation,
    ClubTeamMember,
)
from app.services.audit import write_audit

# Dedicated 64-bit PostgreSQL advisory lock key for CampusLine worker sweeps.
WORKER_ADVISORY_LOCK_KEY = 4208190017
MAX_JOB_ATTEMPTS = 5
WORKER_HEARTBEAT_KEY = "worker:heartbeat"


def _try_advisory_lock(db: Session, lock_key: int = WORKER_ADVISORY_LOCK_KEY) -> bool:
    """Acquire a transaction-scoped PG advisory lock; returns True on SQLite/non-PG."""
    if db.bind is None or db.bind.dialect.name != "postgresql":
        return True
    acquired = db.execute(
        text("SELECT pg_try_advisory_xact_lock(:k)"),
        {"k": lock_key},
    ).scalar()
    return bool(acquired)


def _utc(dt: datetime) -> datetime:
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)


def _backoff_seconds(attempts: int) -> int:
    return min(3600, 60 * (2 ** max(0, attempts - 1)))


def record_worker_heartbeat(db: Session, *, status: str = "ok", details: dict | None = None, as_of: datetime | None = None) -> None:
    if not inspect(db.get_bind()).has_table("background_jobs"):
        return
    now = as_of or datetime.now(UTC)
    set_rls_context(db, is_system=True)
    row = db.query(BackgroundJob).filter(BackgroundJob.dedup_key == WORKER_HEARTBEAT_KEY).first()
    payload = {"status": status, "updated_at": now.isoformat(), **(details or {})}
    if row is None:
        row = BackgroundJob(
            job_type="worker_heartbeat",
            dedup_key=WORKER_HEARTBEAT_KEY,
            payload_json=payload,
            run_at=now,
            locked_at=None,
            attempts=0,
            last_error=None if status == "ok" else str((details or {}).get("error", "")),
            completed_at=now,
        )
        db.add(row)
    else:
        row.payload_json = payload
        row.completed_at = now
        row.run_at = now
        row.last_error = None if status == "ok" else str((details or {}).get("error", ""))
    db.commit()


def send_upcoming_graduation_reminders(db: Session, *, as_of: datetime | None = None, lead_days: int = 30) -> int:
    """Send advance in-app notifications to students graduating within `lead_days` of the next cutoff."""
    settings = get_settings()
    now = as_of or datetime.now(UTC)
    set_rls_context(db, is_system=True)
    if not _try_advisory_lock(db, WORKER_ADVISORY_LOCK_KEY + 1):
        return 0

    try:
        cutoff_this_year = datetime(
            now.year,
            settings.graduation_cutoff_month,
            settings.graduation_cutoff_day,
            tzinfo=UTC,
        )
    except ValueError:
        cutoff_this_year = datetime(now.year, settings.graduation_cutoff_month, 28, tzinfo=UTC)

    days_left = (cutoff_this_year.date() - now.date()).days
    if days_left < 0 or days_left > lead_days:
        return 0

    has_bg_jobs = inspect(db.get_bind()).has_table("background_jobs")
    candidates = (
        db.query(User, StudentProfile)
        .join(StudentProfile, StudentProfile.user_id == User.id)
        .filter(
            User.role == "student",
            User.status == "active",
            StudentProfile.grad_year == now.year,
        )
        .all()
    )
    sent = 0
    for user, profile in candidates:
        dedup_key = f"grad_reminder:{user.id}:{profile.grad_year}"
        if (
            has_bg_jobs
            and db.query(BackgroundJob.id).filter(BackgroundJob.dedup_key == dedup_key).first() is not None
        ):
            continue
        already = (
            db.query(Notification.id)
            .filter(
                Notification.user_id == user.id,
                Notification.category == "graduation_reminder",
            )
            .first()
        )
        if already is not None:
            continue
        if has_bg_jobs:
            try:
                with db.begin_nested():
                    db.add(
                        BackgroundJob(
                            job_type="graduation_reminder",
                            dedup_key=dedup_key,
                            payload_json={"user_id": str(user.id), "grad_year": profile.grad_year},
                            run_at=now,
                            attempts=1,
                            completed_at=now,
                        )
                    )
                    db.flush()
            except IntegrityError:
                continue
        db.add(
            Notification(
                college_id=user.college_id,
                user_id=user.id,
                category="graduation_reminder",
                title="Upcoming Graduation Account Transition",
                body=(
                    f"Your class of {profile.grad_year} graduation cutoff is in {days_left} day(s). "
                    "Contact your college administrator if your graduation year needs correction."
                ),
                data_json={"grad_year": profile.grad_year, "days_left": days_left},
            )
        )
        sent += 1
    if sent > 0:
        db.commit()
    return sent


def run_graduation_sweep(db: Session, *, as_of: datetime | None = None) -> int:
    """Disable student accounts whose graduation cutoff date has passed and revoke their sessions."""
    settings = get_settings()
    now = as_of or datetime.now(UTC)

    set_rls_context(db, is_system=True)
    if not _try_advisory_lock(db, WORKER_ADVISORY_LOCK_KEY + 2):
        return 0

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

    # Check table existence BEFORE entering the write loop so SQLite StaticPool
    # never issues an implicit ROLLBACK mid-transaction.
    inspector = inspect(db.get_bind())
    has_club_roles = inspector.has_table("club_roles")
    has_team_members = inspector.has_table("club_team_members")
    has_role_invites = inspector.has_table("club_role_invitations")
    has_forums = inspector.has_table("forums") and inspector.has_table("forum_members")
    has_event_scanners = inspector.has_table("event_scanners")

    count = 0
    revoked_user_ids: list = []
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

        cancelled_invites = 0
        if has_role_invites:
            cancelled_invites = (
                db.query(ClubRoleInvitation)
                .filter(
                    ClubRoleInvitation.to_user_id == user.id,
                    ClubRoleInvitation.status == "pending",
                )
                .update({"status": "cancelled", "responded_at": now}, synchronize_session=False)
            )

        removed_teams = 0
        if has_team_members:
            removed_teams = (
                db.query(ClubTeamMember)
                .filter(
                    ClubTeamMember.user_id == user.id,
                    ClubTeamMember.status.in_(("invited", "accepted")),
                )
                .update({"status": "removed", "responded_at": now}, synchronize_session=False)
            )

        removed_restricted_forums = 0
        if has_forums and user.college_id is not None:
            from app.models.stage4 import Forum, ForumMember

            restricted_fids = [
                row[0]
                for row in db.query(Forum.id)
                .filter(
                    Forum.college_id == user.college_id,
                    (Forum.visibility != "public") | (Forum.forum_type != "general"),
                )
                .all()
            ]
            if restricted_fids:
                removed_restricted_forums = (
                    db.query(ForumMember)
                    .filter(
                        ForumMember.user_id == user.id,
                        ForumMember.forum_id.in_(restricted_fids),
                    )
                    .delete(synchronize_session=False)
                )

        if has_event_scanners:
            from app.models.stage3 import EventScanner

            db.query(EventScanner).filter(
                EventScanner.user_id == user.id,
                EventScanner.revoked_at.is_(None),
            ).update({"revoked_at": now}, synchronize_session=False)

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
                "invitations_cancelled": cancelled_invites,
                "team_memberships_removed": removed_teams,
                "restricted_forums_removed": removed_restricted_forums,
            },
        )
        revoked_user_ids.append(user.id)
        count += 1

    if count > 0:
        db.commit()
        from app.services.sync_hub import sync_hub

        for uid in revoked_user_ids:
            sync_hub.disconnect_user(uid, code=4403)
    return count


def release_expired_reservations_and_waitlist(db: Session, *, as_of: datetime | None = None) -> int:
    """Release expired pending_payment holds and expired waitlist offers, promoting the next student."""
    from app.api.events import promote_next_waitlisted
    from app.models.stage3 import Event, EventRegistration, PaymentOrder, WaitlistOffer

    if not inspect(db.get_bind()).has_table("event_registrations"):
        return 0

    now = as_of or datetime.now(UTC)
    set_rls_context(db, is_system=True)
    if not _try_advisory_lock(db, WORKER_ADVISORY_LOCK_KEY + 3):
        return 0
    released = 0

    expired_ids = [
        (eid, rid)
        for eid, rid in db.query(EventRegistration.event_id, EventRegistration.id)
        .filter(
            EventRegistration.status.in_(("pending_payment", "waitlist_offered")),
            EventRegistration.reservation_expires_at.is_not(None),
            EventRegistration.reservation_expires_at <= now,
        )
        .order_by(EventRegistration.event_id.asc(), EventRegistration.reservation_expires_at.asc(), EventRegistration.id.asc())
        .all()
    ]
    for ev_id, reg_id in expired_ids:
        ev = db.query(Event).filter(Event.id == ev_id).with_for_update().first()
        if ev is None:
            continue
        reg = db.query(EventRegistration).filter(EventRegistration.id == reg_id).with_for_update().first()
        if reg is None or reg.status not in ("pending_payment", "waitlist_offered"):
            continue
        exp = reg.reservation_expires_at
        if exp is None or _utc(exp) > now:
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


def release_expired_fest_pass_holds(db: Session, *, as_of: datetime | None = None) -> int:
    """Expire stale `pending_payment` fest pass holds using canonical locks (Fest -> FestPass -> Purchase)."""
    from app.models.stage4 import Fest, FestPass, FestPassPurchase

    if not inspect(db.get_bind()).has_table("fest_pass_purchases"):
        return 0

    now = as_of or datetime.now(UTC)
    set_rls_context(db, is_system=True)
    if not _try_advisory_lock(db, WORKER_ADVISORY_LOCK_KEY + 4):
        return 0

    expired_meta = (
        db.query(FestPass.fest_id, FestPassPurchase.pass_id, FestPassPurchase.id)
        .join(FestPass, FestPass.id == FestPassPurchase.pass_id)
        .filter(
            FestPassPurchase.status == "pending_payment",
            FestPassPurchase.reservation_expires_at.is_not(None),
            FestPassPurchase.reservation_expires_at <= now,
        )
        .order_by(FestPass.fest_id.asc(), FestPassPurchase.pass_id.asc(), FestPassPurchase.id.asc())
        .all()
    )
    released = 0
    for fest_id, pass_id, purch_id in expired_meta:
        db.query(Fest).filter(Fest.id == fest_id).with_for_update().first()
        db.query(FestPass).filter(FestPass.id == pass_id).with_for_update().first()
        purch = db.query(FestPassPurchase).filter(FestPassPurchase.id == purch_id).with_for_update().first()
        if purch is None or purch.status != "pending_payment":
            continue
        if purch.reservation_expires_at is None or _utc(purch.reservation_expires_at) > now:
            continue
        purch.status = "expired"
        purch.reservation_expires_at = None
        write_audit(
            db,
            action="worker.fest_pass_hold_expired",
            entity_type="fest_pass_purchase",
            entity_id=purch.id,
            college_id=purch.college_id,
            metadata={"pass_id": str(pass_id), "fest_id": str(fest_id)},
        )
        released += 1

    if released > 0:
        db.commit()
    return released


STALE_LOCK_MINUTES = 5


def _claim_due_email_jobs(db: Session, *, as_of: datetime, limit: int = 50) -> list[dict]:
    """Phase 1: claim due (or stale-crashed) email jobs, commit, and release all locks BEFORE SMTP I/O."""
    if not inspect(db.get_bind()).has_table("background_jobs"):
        return []
    set_rls_context(db, is_system=True)
    if not _try_advisory_lock(db, WORKER_ADVISORY_LOCK_KEY + 6):
        return []

    stale_before = as_of - timedelta(minutes=STALE_LOCK_MINUTES)
    due = (
        db.query(BackgroundJob)
        .filter(
            BackgroundJob.job_type == "event_reminder_email",
            BackgroundJob.completed_at.is_(None),
            BackgroundJob.run_at <= as_of,
            (BackgroundJob.locked_at.is_(None)) | (BackgroundJob.locked_at <= stale_before),
        )
        .order_by(BackgroundJob.run_at.asc())
        .limit(limit)
        .with_for_update()
        .all()
    )
    claimed: list[dict] = []
    for job in due:
        payload = job.payload_json or {}
        to_email = str(payload.get("to_email") or "").strip()
        if not to_email:
            job.completed_at = as_of
            job.locked_at = None
            job.last_error = "Missing recipient email"
            continue
        job.locked_at = as_of
        job.attempts = (job.attempts or 0) + 1
        claimed.append(
            {
                "id": job.id,
                "attempts": job.attempts,
                "to_email": to_email,
                "subject": str(payload.get("subject") or "Event reminder"),
                "body_text": str(payload.get("body_text") or ""),
            }
        )
    # Commit immediately so row locks and pg_try_advisory_xact_lock are released BEFORE SMTP network I/O.
    db.commit()
    return claimed


def _record_email_job_result(db: Session, *, job_id, attempts: int, error_name: str | None, now: datetime) -> None:
    """Phase 2: persist delivery outcome or backoff schedule in a short transaction."""
    set_rls_context(db, is_system=True)
    job = db.query(BackgroundJob).filter(BackgroundJob.id == job_id).with_for_update().first()
    if job is None:
        return
    job.locked_at = None
    if error_name is None:
        job.completed_at = now
        job.last_error = None
    else:
        job.last_error = error_name
        if attempts >= MAX_JOB_ATTEMPTS:
            job.completed_at = now
        else:
            job.run_at = now + timedelta(seconds=_backoff_seconds(attempts))
    db.commit()


def process_retryable_jobs(db: Session, *, as_of: datetime | None = None, limit: int = 50) -> int:
    """Process due `event_reminder_email` jobs strictly OUTSIDE all DB transactions and advisory locks."""
    from app.services.email_service import send_email

    now = as_of or datetime.now(UTC)
    claimed = _claim_due_email_jobs(db, as_of=now, limit=limit)
    succeeded = 0
    for item in claimed:
        error_name: str | None = None
        try:
            send_email(
                to_email=item["to_email"],
                subject=item["subject"],
                body_text=item["body_text"],
            )
            succeeded += 1
        except (OSError, smtplib.SMTPException, ssl.SSLError, RuntimeError) as exc:
            error_name = type(exc).__name__
            print(f"[worker] Reminder email attempt {item['attempts']}/{MAX_JOB_ATTEMPTS} failed ({error_name})")
        _record_email_job_result(
            db,
            job_id=item["id"],
            attempts=item["attempts"],
            error_name=error_name,
            now=now,
        )
    return succeeded


def send_upcoming_event_reminders(db: Session, *, as_of: datetime | None = None, window_hours: int = 24) -> int:
    """Enqueue in-app + email reminders for confirmed events starting within `window_hours`.

    Phase 1 inserts `Notification` and `background_jobs` rows atomically and commits BEFORE
    any SMTP I/O; Phase 2 delivers queued emails outside DB transactions and advisory locks.
    Deduplicates durably via `background_jobs.dedup_key` even when `in_app_enabled=False`.
    """
    from app.models.stage1 import Notification
    from app.models.stage3 import Event, EventRegistration
    from app.models.stage4 import NotificationPreference

    inspector = inspect(db.get_bind())
    if not inspector.has_table("event_registrations"):
        return 0
    has_prefs = inspector.has_table("notification_preferences")
    has_bg_jobs = inspector.has_table("background_jobs")

    now = as_of or datetime.now(UTC)
    horizon = now + timedelta(hours=window_hours)
    set_rls_context(db, is_system=True)
    if not _try_advisory_lock(db, WORKER_ADVISORY_LOCK_KEY + 5):
        return 0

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
    enqueued = 0
    queued_email_count = 0
    legacy_emails: list[dict] = []
    for reg, ev, user in rows:
        pref = (
            db.query(NotificationPreference).filter(NotificationPreference.user_id == user.id).first()
            if has_prefs
            else None
        )
        if pref is not None and not pref.event_reminders_enabled:
            continue

        dedup_in_app = f"event_reminder:in_app:{reg.id}"
        dedup_email = f"event_reminder:email:{reg.id}"

        want_in_app = pref is None or pref.in_app_enabled
        want_email = pref is None or pref.email_enabled

        if not has_bg_jobs:
            existing_notes = (
                db.query(Notification)
                .filter(Notification.user_id == user.id, Notification.category == "event_reminder")
                .all()
            )
            if any((n.data_json or {}).get("registration_id") == str(reg.id) for n in existing_notes):
                continue

        did_any = False
        if want_in_app:
            already_in_app = (
                has_bg_jobs
                and db.query(BackgroundJob.id).filter(BackgroundJob.dedup_key == dedup_in_app).first() is not None
            )
            if not already_in_app:
                inserted_job = True
                if has_bg_jobs:
                    try:
                        with db.begin_nested():
                            db.add(
                                BackgroundJob(
                                    job_type="event_reminder_in_app",
                                    dedup_key=dedup_in_app,
                                    payload_json={"registration_id": str(reg.id), "event_id": str(ev.id)},
                                    run_at=now,
                                    attempts=1,
                                    completed_at=now,
                                )
                            )
                            db.flush()
                    except IntegrityError:
                        inserted_job = False
                if inserted_job:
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
                    did_any = True

        if want_email:
            already_email = (
                has_bg_jobs
                and db.query(BackgroundJob.id).filter(BackgroundJob.dedup_key == dedup_email).first() is not None
            )
            if not already_email:
                email_payload = {
                    "registration_id": str(reg.id),
                    "event_id": str(ev.id),
                    "to_email": user.email,
                    "subject": f"Reminder: {ev.title} starts soon",
                    "body_text": (
                        f"Hi {user.name},\n\n"
                        f"Your registered event '{ev.title}' starts at {ev.start_at.isoformat()} at {ev.venue}.\n"
                        "Open your CampusLine Wallet for your signed QR pass."
                    ),
                }
                if has_bg_jobs:
                    job = BackgroundJob(
                        job_type="event_reminder_email",
                        dedup_key=dedup_email,
                        payload_json=email_payload,
                        run_at=now,
                        attempts=0,
                    )
                    try:
                        with db.begin_nested():
                            db.add(job)
                            db.flush()
                        queued_email_count += 1
                        did_any = True
                    except IntegrityError:
                        pass
                else:
                    legacy_emails.append({"user_id": user.id, **email_payload})
                    did_any = True

        if did_any:
            enqueued += 1

    # Commit Phase 1 (releases advisory lock and all DB locks BEFORE sending any email!).
    db.commit()

    if queued_email_count > 0:
        process_retryable_jobs(db, as_of=now)

    if legacy_emails:
        from app.services.email_service import send_email

        for item in legacy_emails:
            try:
                send_email(to_email=item["to_email"], subject=item["subject"], body_text=item["body_text"])
            except (OSError, smtplib.SMTPException, ssl.SSLError, RuntimeError) as exc:
                print(f"[worker] Event reminder email skipped for {item['user_id']}: {type(exc).__name__}")

    return enqueued


def run_worker_cycle(db: Session, *, as_of: datetime | None = None) -> dict[str, int]:
    """Execute one complete idempotent worker sweep and persist heartbeat."""
    now = as_of or datetime.now(UTC)
    stats = {
        "disabled": run_graduation_sweep(db, as_of=now),
        "grad_warned": send_upcoming_graduation_reminders(db, as_of=now),
        "released_events": release_expired_reservations_and_waitlist(db, as_of=now),
        "released_fests": release_expired_fest_pass_holds(db, as_of=now),
        "retried_jobs": process_retryable_jobs(db, as_of=now),
        "reminded": send_upcoming_event_reminders(db, as_of=now),
    }
    record_worker_heartbeat(db, status="ok", details=stats, as_of=now)
    return stats


def main() -> None:
    parser = argparse.ArgumentParser(description="CampusLine background job worker")
    parser.add_argument("--once", action="store_true", help="Run one sweep and exit")
    args = parser.parse_args()

    stopping = False

    def _handle_stop(signum, frame):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, _handle_stop)
    signal.signal(signal.SIGINT, _handle_stop)

    settings = get_settings()
    print(f"CampusLine worker started (poll={settings.worker_poll_seconds}s, once={args.once})")
    consecutive_errors = 0

    while not stopping:
        try:
            with SessionLocal() as db:
                stats = run_worker_cycle(db)
                if any(stats.values()):
                    print(f"[{datetime.now(UTC).isoformat()}] Worker sweep: {stats}")
            consecutive_errors = 0
        except Exception as exc:
            consecutive_errors += 1
            wait_s = min(300, max(5, 5 * (2 ** (consecutive_errors - 1))))
            print(f"[{datetime.now(UTC).isoformat()}] Worker cycle error ({type(exc).__name__}); retrying in {wait_s}s.")
            try:
                with SessionLocal() as hb_db:
                    record_worker_heartbeat(hb_db, status="error", details={"error": type(exc).__name__})
            except Exception as hb_exc:  # noqa: BLE001
                print(f"[worker] Heartbeat write failed ({type(hb_exc).__name__}).")
            if args.once:
                raise
            time.sleep(wait_s)
            continue
        if args.once:
            break
        time.sleep(settings.worker_poll_seconds)


if __name__ == "__main__":
    main()
