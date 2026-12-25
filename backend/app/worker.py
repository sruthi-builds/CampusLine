"""Background worker for Stage 1 scheduled jobs (graduation disabling) and future stages.

Run continuously:
    python -m app.worker
Run one sweep (useful in cron / tests):
    python -m app.worker --once
"""

from __future__ import annotations

import argparse
import time
from datetime import UTC, datetime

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
        if args.once:
            break
        time.sleep(settings.worker_poll_seconds)


if __name__ == "__main__":
    main()
