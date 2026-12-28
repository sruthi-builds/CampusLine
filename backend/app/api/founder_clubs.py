"""Founder-only stuck-coordinator recovery endpoint using scoped Stage 2B recovery RLS.

Guarantees:
- Uses `temporary_founder_recovery_rls_context()` for ALL `clubs` / `club_roles` access.
- Stamps `appointed_by_founder_id` and `removed_by_founder_id` (validated by DB trigger + RLS).
- Inserts the replacement coordinator BEFORE soft-removing the old coordinator so a club
  cannot be left with zero coordinators.
- Writes audit log and notifies both faculty accounts inside a minimal system context.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.api.deps import require_founder
from app.core.database import (
    configure_mutation_timeouts,
    get_db,
    handle_pg_concurrency_error,
    temporary_founder_recovery_rls_context,
    temporary_system_rls_context,
)
from app.models.stage1 import User
from app.models.stage2 import Club, ClubRole
from app.schemas.stage2 import (
    FounderCoordinatorReassignOut,
    FounderCoordinatorReassignRequest,
)
from app.services.audit import notify_user, write_audit

router = APIRouter(prefix="/founder/clubs", tags=["founder-clubs"])


@router.post("/{club_id}/reassign-coordinator", response_model=FounderCoordinatorReassignOut)
def reassign_club_coordinator(
    club_id: UUID,
    body: FounderCoordinatorReassignRequest,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    """Emergency founder reassignment of a stuck faculty coordinator."""
    if body.remove_existing_user_id and body.remove_existing_user_id == body.new_faculty_user_id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="New coordinator and removed coordinator must be different users.",
        )

    try:
        configure_mutation_timeouts(db)
        with temporary_founder_recovery_rls_context(
            db, founder_user_id=founder.id, club_id=club_id
        ):
            club = db.query(Club).filter(Club.id == club_id).first()
            if club is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Club not found")
            target_college_id = club.college_id
            club_name = club.name

            # Minimal system context solely to verify the target faculty user exists & is active.
            with temporary_system_rls_context(db):
                new_fac = (
                    db.query(User)
                    .filter(User.id == body.new_faculty_user_id, User.college_id == target_college_id)
                    .first()
                )
            if new_fac is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Replacement faculty user not found in this club's college.",
                )
            if new_fac.role not in ("faculty", "college_admin") or new_fac.status != "active":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Replacement coordinator must be an active faculty or college administrator user.",
                )

            existing_roles = (
                db.query(ClubRole)
                .filter(
                    ClubRole.college_id == target_college_id,
                    ClubRole.club_id == club_id,
                    ClubRole.role == "faculty_coordinator",
                    ClubRole.removed_at.is_(None),
                )
                .order_by(ClubRole.id.asc())
                .with_for_update()
                .all()
            )
            already_new = next((r for r in existing_roles if r.user_id == body.new_faculty_user_id), None)
            if already_new is not None:
                appointed_role_id = already_new.id
            else:
                new_role = ClubRole(
                    college_id=target_college_id,
                    club_id=club_id,
                    user_id=body.new_faculty_user_id,
                    role="faculty_coordinator",
                    permissions_json={},
                    appointed_by_founder_id=founder.id,
                )
                try:
                    with db.begin_nested():
                        db.add(new_role)
                        db.flush()
                except IntegrityError:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="Target user already holds an active faculty coordinator role.",
                    ) from None
                appointed_role_id = new_role.id

            removed_role_id: UUID | None = None
            if body.remove_existing_user_id is not None:
                old_role = next(
                    (r for r in existing_roles if r.user_id == body.remove_existing_user_id),
                    None,
                )
                if old_role is None:
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail="Existing active faculty coordinator role not found for removal.",
                    )
                old_role.removed_at = datetime.now(UTC)
                old_role.removed_by_founder_id = founder.id
                old_role.removal_reason = body.reason.strip()
                db.flush()
                removed_role_id = old_role.id

        # Minimal system context solely for audit log and notifications.
        with temporary_system_rls_context(db):
            notify_user(
                db,
                user_id=body.new_faculty_user_id,
                college_id=target_college_id,
                category="club_recovery",
                title=f"Assigned Faculty Coordinator: {club_name}",
                body=f"A CampusLine founder assigned you as faculty coordinator for {club_name}. Reason: {body.reason.strip()}",
                data={"club_id": str(club_id)},
            )
            if body.remove_existing_user_id is not None:
                notify_user(
                    db,
                    user_id=body.remove_existing_user_id,
                    college_id=target_college_id,
                    category="club_recovery",
                    title=f"Coordinator Role Updated: {club_name}",
                    body=f"A CampusLine founder reassigned your faculty coordinator role for {club_name}. Reason: {body.reason.strip()}",
                    data={"club_id": str(club_id)},
                )
            write_audit(
                db,
                action="club.founder_coordinator_reassigned",
                entity_type="club",
                entity_id=club_id,
                actor_user_id=founder.id,
                college_id=target_college_id,
                metadata={
                    "new_faculty_user_id": str(body.new_faculty_user_id),
                    "remove_existing_user_id": str(body.remove_existing_user_id) if body.remove_existing_user_id else None,
                    "reason": body.reason.strip(),
                },
            )
            db.flush()

        response = FounderCoordinatorReassignOut(
            club_id=club_id,
            appointed_role_id=appointed_role_id,
            removed_role_id=removed_role_id,
        )
        db.commit()
        return response
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise
