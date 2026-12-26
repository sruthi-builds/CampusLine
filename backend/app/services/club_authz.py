"""Centralized club authorization and concurrency-safe governance helpers.

Security invariants:
- `custom_title` (e.g. "President", "Secretary") is strictly display-only and NEVER grants
  permissions.
- `permissions_json` MUST remain `{}` for all roles until explicit flags are approved in a
  reviewed migration.
- `advisor` is strictly read-only (`VIEW_PRIVATE` only).
- `student_coordinator` receives only the explicitly approved capabilities listed in
  `ROLE_CAPABILITIES["student_coordinator"]`.
- Founders are NOT granted general access to private club endpoints; only the dedicated
  `get_club_for_founder_recovery()` helper permits founder lookup for stuck-coordinator
  recovery.
- Cross-college lookups return 404 Not Found to avoid disclosing existence of other colleges'
  clubs.
- Sole faculty coordinator removal is guarded inside the active transaction via
  `SELECT ... FOR UPDATE`.
"""

from __future__ import annotations

from enum import StrEnum
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.core.database import temporary_founder_recovery_rls_context
from app.models.stage1 import User
from app.models.stage2 import Club, ClubRole


class ClubCapability(StrEnum):
    """Explicitly enumerated club capabilities (never inferred from custom titles or JSON)."""

    VIEW_PRIVATE = "view_private"
    REVIEW_APPLICATIONS = "review_applications"
    MANAGE_APPLICATION_FORMS = "manage_application_forms"
    EDIT_CLUB = "edit_club"
    MANAGE_STUDENT_COORDS = "manage_student_coords"
    MANAGE_FACULTY_ROLES = "manage_faculty_roles"
    TOGGLE_PAYMENTS = "toggle_payments"
    INITIATE_HANDOVER = "initiate_handover"
    MANAGE_EVENTS = "manage_events"
    MANAGE_FORUMS = "manage_forums"
    SCAN_QR = "scan_qr"


ROLE_CAPABILITIES: dict[str, frozenset[ClubCapability]] = {
    "faculty_coordinator": frozenset(ClubCapability),
    "advisor": frozenset({ClubCapability.VIEW_PRIVATE}),
    "student_coordinator": frozenset(
        {
            ClubCapability.VIEW_PRIVATE,
            ClubCapability.REVIEW_APPLICATIONS,
            ClubCapability.MANAGE_APPLICATION_FORMS,
            ClubCapability.MANAGE_EVENTS,
            ClubCapability.MANAGE_FORUMS,
            ClubCapability.SCAN_QR,
        }
    ),
    "member": frozenset(),
}

FACULTY_ONLY_CAPABILITIES: frozenset[ClubCapability] = frozenset(
    {
        ClubCapability.EDIT_CLUB,
        ClubCapability.MANAGE_STUDENT_COORDS,
        ClubCapability.MANAGE_FACULTY_ROLES,
        ClubCapability.TOGGLE_PAYMENTS,
        ClubCapability.INITIATE_HANDOVER,
    }
)


CLUB_ROLE_ALLOWED_USER_ROLES: dict[str, frozenset[str]] = {
    "faculty_coordinator": frozenset({"faculty_mgmt"}),
    "advisor": frozenset({"faculty_mgmt"}),
    "student_coordinator": frozenset({"student"}),
    "member": frozenset({"student"}),
}


def _is_club_role_compatible(club_role: str, user_role: str) -> bool:
    return user_role in CLUB_ROLE_ALLOWED_USER_ROLES.get(club_role, frozenset())


def assert_empty_permissions_json(permissions_json: object) -> dict:
    """Enforce the Stage 2 strict `{}` allowlist before any database write."""
    if not isinstance(permissions_json, dict) or len(permissions_json) != 0:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Custom permissions_json flags are not allowed; value must be {}.",
        )
    return {}


def _require_college_actor(user: User) -> UUID:
    if user.status != "active":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Verification required. Current account status: {user.status}",
        )
    if user.role == "founder" or user.college_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="College account required for club access.",
        )
    return user.college_id


def get_club_in_college(db: Session, club_id: UUID, user: User) -> Club:
    """Fetch a club strictly within the caller's own college (returns 404 across colleges)."""
    college_id = _require_college_actor(user)
    club = (
        db.query(Club)
        .filter(Club.id == club_id, Club.college_id == college_id)
        .first()
    )
    if club is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Club not found",
        )
    return club


def get_club_for_founder_recovery(db: Session, club_id: UUID, founder: User) -> Club:
    """Recovery-only lookup for stuck-coordinator reassignment by an active founder.

    Do NOT call this helper from general club-reading, member, application, or forum endpoints.
    Note: Stage 2A RLS (`0002_stage2_clubs.py`) currently permits `app.is_founder = 'true'` on
    Stage 2 tables, so `club_authz.py` is the authoritative application-layer founder boundary
    until a future reviewed migration narrows the RLS policy. Uses `temporary_system_rls_context()`
    so recovery lookup works safely even if called without pre-bound `app.is_founder`, and
    restores transaction-local GUCs immediately on exit.
    """
    if founder.role != "founder" or founder.status != "active" or founder.college_id is not None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Active founder access required for recovery operation.",
        )
    with temporary_founder_recovery_rls_context(
        db, founder_user_id=founder.id, club_id=club_id
    ):
        club = db.query(Club).filter(Club.id == club_id).first()
    if club is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Club not found",
        )
    return club


def get_active_roles(
    db: Session,
    club_id: UUID,
    college_id: UUID,
    user_id: UUID,
    user_role: str | None = None,
) -> set[str]:
    """Return active, canonical-role-compatible role names for an active user within a club.

    Joins `users` to enforce `User.status == 'active'` and role compatibility
    (`faculty_coordinator`/`advisor` -> `faculty_mgmt`; `student_coordinator`/`member` -> `student`)
    so mismatched or disabled accounts can never derive club capabilities.
    """
    rows = (
        db.query(ClubRole.role, User.role)
        .join(
            User,
            (User.id == ClubRole.user_id) & (User.college_id == ClubRole.college_id),
        )
        .filter(
            ClubRole.club_id == club_id,
            ClubRole.college_id == college_id,
            ClubRole.user_id == user_id,
            ClubRole.removed_at.is_(None),
            User.status == "active",
        )
        .all()
    )
    roles: set[str] = set()
    for club_role, db_user_role in rows:
        if user_role is not None and db_user_role != user_role:
            continue
        if _is_club_role_compatible(club_role, db_user_role):
            roles.add(club_role)
    return roles


def get_capabilities_for_roles(roles: set[str]) -> set[ClubCapability]:
    """Compute effective capabilities strictly from canonical role names."""
    caps: set[ClubCapability] = set()
    for role in roles:
        caps.update(ROLE_CAPABILITIES.get(role, frozenset()))
    return caps


def require_club_roles(
    db: Session,
    club_id: UUID,
    user: User,
    allowed_roles: set[str] | frozenset[str],
) -> tuple[Club, set[str]]:
    """Require the caller to hold at least one active canonical role in `allowed_roles`."""
    club = get_club_in_college(db, club_id, user)
    active_roles = get_active_roles(db, club.id, club.college_id, user.id, user_role=user.role)
    if not (active_roles & set(allowed_roles)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Insufficient club role for this action.",
        )
    return club, active_roles


def require_club_capability(
    db: Session,
    club_id: UUID,
    user: User,
    capability: ClubCapability,
) -> tuple[Club, set[str]]:
    """Require the caller to hold an active club role granting `capability`."""
    club = get_club_in_college(db, club_id, user)
    active_roles = get_active_roles(db, club.id, club.college_id, user.id, user_role=user.role)
    caps = get_capabilities_for_roles(active_roles)
    if capability not in caps:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Missing required club capability: {capability.value}",
        )
    return club, active_roles


def require_club_read_private(
    db: Session,
    club_id: UUID,
    user: User,
) -> tuple[Club, set[str]]:
    """Require read-only access to private club management views (no founder bypass)."""
    return require_club_capability(db, club_id, user, ClubCapability.VIEW_PRIVATE)


def lock_active_faculty_coordinators(
    db: Session,
    club_id: UUID,
    college_id: UUID,
) -> list[ClubRole]:
    """Row-lock all active `faculty_coordinator` rows for a club inside the current transaction.

    Prevents concurrent removals from leaving a club without any active faculty coordinator.
    """
    return (
        db.query(ClubRole)
        .filter(
            ClubRole.club_id == club_id,
            ClubRole.college_id == college_id,
            ClubRole.role == "faculty_coordinator",
            ClubRole.removed_at.is_(None),
        )
        .order_by(ClubRole.id.asc())
        .with_for_update()
        .all()
    )


def assert_not_sole_faculty_coordinator(
    db: Session,
    club_id: UUID,
    college_id: UUID,
    target_user_id: UUID,
) -> list[ClubRole]:
    """Lock active faculty coordinators and block removing the last usable coordinator.

    Locks ONLY `club_roles` rows (via `lock_active_faculty_coordinators`) to avoid unintended
    row locks on `users`, then separately verifies that at least one other coordinator row
    belongs to an **active** `faculty_mgmt` account in the same college.
    Raises 409 Conflict if removing `target_user_id` would leave zero active `faculty_mgmt`
    coordinators. Must be called inside the same transaction that performs the role soft-removal.
    """
    locked_rows = lock_active_faculty_coordinators(db, club_id, college_id)
    candidate_user_ids = {r.user_id for r in locked_rows if r.user_id != target_user_id}
    eligible_user_ids: set[UUID] = set()
    if candidate_user_ids:
        eligible_user_ids = {
            row[0]
            for row in db.query(User.id)
            .filter(
                User.id.in_(candidate_user_ids),
                User.college_id == college_id,
                User.role == "faculty_mgmt",
                User.status == "active",
            )
            .all()
        }
    if not eligible_user_ids:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "The only active faculty coordinator cannot leave or be removed until "
                "another active faculty or management user accepts a handover."
            ),
        )
    return locked_rows
