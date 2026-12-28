"""Centralized club authorization, delegated permissions, and concurrency-safe governance helpers.

Primary account roles (always kept separate from organisational positions):
- `founder`
- `college_admin`
- `faculty`
- `student`

Organisational club positions (`club_roles.role`):
- `faculty_coordinator`  -> club control (NO default `SCAN_QR`; explicit event scanner duty required)
- `faculty_advisor`      -> `VIEW_PRIVATE` by default + explicit allowlisted oversight flags in `permissions_json`
- `club_head`            -> club operations (`VIEW_PRIVATE`, `REVIEW_APPLICATIONS`, `MANAGE_APPLICATION_FORMS`,
                            `MANAGE_EVENTS`, `MANAGE_FORUMS`, `CREATE_ACTIVITY`, `MANAGE_VERTICALS`)
                            + non-faculty delegated flags (NO default `SCAN_QR`)
- `senior_core`          -> `VIEW_PRIVATE` + ONLY explicitly delegated non-faculty flags in `permissions_json`
- `junior_core`          -> ONLY explicitly delegated non-faculty flags in `permissions_json`
- `custom`               -> ONLY explicitly delegated non-faculty flags in `permissions_json`
- `member`               -> ordinary club member (no management authority)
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
    """Explicitly enumerated club capabilities."""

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
    CREATE_ACTIVITY = "create_activity"
    MANAGE_VERTICALS = "manage_verticals"
    MODERATE_OPEN_FORUM = "moderate_open_forum"


ROLE_CAPABILITIES: dict[str, frozenset[ClubCapability]] = {
    "faculty_coordinator": frozenset(
        c
        for c in ClubCapability
        if c not in (ClubCapability.MANAGE_FACULTY_ROLES, ClubCapability.SCAN_QR)
    ),
    "faculty_advisor": frozenset({ClubCapability.VIEW_PRIVATE}),
    "club_head": frozenset(
        {
            ClubCapability.VIEW_PRIVATE,
            ClubCapability.REVIEW_APPLICATIONS,
            ClubCapability.MANAGE_APPLICATION_FORMS,
            ClubCapability.MANAGE_EVENTS,
            ClubCapability.MANAGE_FORUMS,
            ClubCapability.CREATE_ACTIVITY,
            ClubCapability.MANAGE_VERTICALS,
        }
    ),
    "senior_core": frozenset({ClubCapability.VIEW_PRIVATE}),
    "junior_core": frozenset(),
    "custom": frozenset(),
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

ALL_DELEGATABLE_FACULTY_FLAGS: frozenset[str] = frozenset(c.value for c in ClubCapability)
ALL_DELEGATABLE_STUDENT_FLAGS: frozenset[str] = frozenset(
    c.value for c in ClubCapability if c not in FACULTY_ONLY_CAPABILITIES
)

CLUB_ROLE_ALLOWED_USER_ROLES: dict[str, frozenset[str]] = {
    "faculty_coordinator": frozenset({"faculty", "college_admin"}),
    "faculty_advisor": frozenset({"faculty", "college_admin"}),
    "club_head": frozenset({"student"}),
    "senior_core": frozenset({"student"}),
    "junior_core": frozenset({"student"}),
    "custom": frozenset({"student"}),
    "member": frozenset({"student"}),
}

FACULTY_CLUB_ROLES: frozenset[str] = frozenset({"faculty_coordinator", "faculty_advisor"})
STUDENT_LEADERSHIP_ROLES: frozenset[str] = frozenset({"club_head", "senior_core", "junior_core", "custom"})


def _is_club_role_compatible(club_role: str, user_role: str) -> bool:
    return user_role in CLUB_ROLE_ALLOWED_USER_ROLES.get(club_role, frozenset())


def validate_delegated_permissions(club_role: str, permissions_json: object) -> dict[str, bool]:
    """Validate explicit delegated permission flags against role allowlist."""
    if permissions_json is None:
        return {}
    if not isinstance(permissions_json, dict):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="permissions_json must be a JSON object mapping capability names to booleans.",
        )
    allowed = (
        ALL_DELEGATABLE_FACULTY_FLAGS
        if club_role in FACULTY_CLUB_ROLES
        else ALL_DELEGATABLE_STUDENT_FLAGS
    )
    cleaned: dict[str, bool] = {}
    for key, val in permissions_json.items():
        if not isinstance(key, str) or key not in allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Permission '{key}' cannot be delegated to role '{club_role}'.",
            )
        if not isinstance(val, bool):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Permission flag '{key}' must be a boolean.",
            )
        if val:
            cleaned[key] = True
    return cleaned


def assert_empty_permissions_json(permissions_json: object) -> dict:
    """Backwards-compatible strict validator for legacy endpoints expecting `{}`."""
    if not isinstance(permissions_json, dict) or len(permissions_json) != 0:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Custom permissions_json flags are not allowed on this endpoint; value must be {}.",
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
    """Recovery-only lookup for stuck-coordinator reassignment by an active founder."""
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


def get_active_role_rows(
    db: Session,
    club_id: UUID,
    college_id: UUID,
    user_id: UUID,
    user_role: str | None = None,
) -> list[ClubRole]:
    """Return active, canonical-role-compatible `ClubRole` rows for an active user."""
    rows = (
        db.query(ClubRole, User.role)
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
    result: list[ClubRole] = []
    for role_row, db_user_role in rows:
        if user_role is not None and db_user_role != user_role:
            continue
        if _is_club_role_compatible(role_row.role, db_user_role):
            result.append(role_row)
    return result


def get_active_roles(
    db: Session,
    club_id: UUID,
    college_id: UUID,
    user_id: UUID,
    user_role: str | None = None,
) -> set[str]:
    """Return active canonical role names for an active user within a club."""
    return {
        r.role
        for r in get_active_role_rows(db, club_id, college_id, user_id, user_role=user_role)
    }


def get_capabilities_for_roles(roles: set[str]) -> set[ClubCapability]:
    """Compute baseline capabilities strictly from canonical role names."""
    caps: set[ClubCapability] = set()
    for role in roles:
        caps.update(ROLE_CAPABILITIES.get(role, frozenset()))
    return caps


def get_effective_capabilities(
    db: Session,
    club_id: UUID,
    college_id: UUID,
    user_id: UUID,
    user_role: str | None = None,
) -> tuple[set[str], set[ClubCapability]]:
    """Compute active role names AND effective capabilities (baseline + explicit delegated JSON flags).

    Also folds in explicit non-faculty delegated flags from accepted vertical memberships
    (`club_team_members.permissions_json`) for active students so Senior Core / Vertical Head
    delegations take effect and revoke immediately when changed or removed.
    """
    from app.models.stage2 import ClubTeam, ClubTeamMember

    rows = get_active_role_rows(db, club_id, college_id, user_id, user_role=user_role)
    roles: set[str] = set()
    caps: set[ClubCapability] = set()
    for r in rows:
        roles.add(r.role)
        caps.update(ROLE_CAPABILITIES.get(r.role, frozenset()))
        allowed = (
            ALL_DELEGATABLE_FACULTY_FLAGS
            if r.role in FACULTY_CLUB_ROLES
            else ALL_DELEGATABLE_STUDENT_FLAGS
        )
        perms = r.permissions_json or {}
        if isinstance(perms, dict):
            for k, v in perms.items():
                if v is True and k in allowed:
                    caps.add(ClubCapability(k))
    # Accepted vertical membership explicit delegations (students only; never faculty-only caps
    # and never club-wide `manage_verticals`, which must remain scoped strictly to its own vertical).
    resolved_role = user_role
    if resolved_role is None:
        resolved_role = db.query(User.role).filter(User.id == user_id, User.college_id == college_id).scalar()
    if resolved_role == "student":
        v_rows = (
            db.query(ClubTeamMember.permissions_json)
            .join(ClubTeam, (ClubTeam.id == ClubTeamMember.team_id) & (ClubTeam.college_id == ClubTeamMember.college_id))
            .join(User, (User.id == ClubTeamMember.user_id) & (User.college_id == ClubTeamMember.college_id))
            .filter(
                ClubTeam.club_id == club_id,
                ClubTeam.college_id == college_id,
                ClubTeamMember.user_id == user_id,
                ClubTeamMember.status == "accepted",
                User.status == "active",
            )
            .all()
        )
        for (vperms,) in v_rows:
            if isinstance(vperms, dict):
                for k, v in vperms.items():
                    if (
                        v is True
                        and k in ALL_DELEGATABLE_STUDENT_FLAGS
                        and k != ClubCapability.MANAGE_VERTICALS.value
                    ):
                        caps.add(ClubCapability(k))
    return roles, caps


def is_college_admin_for_college(user: User, college_id: UUID) -> bool:
    """True if user is an active primary/additional College Administrator of `college_id`."""
    return (
        user.status == "active"
        and user.role == "college_admin"
        and user.college_id is not None
        and user.college_id == college_id
    )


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
    """Require the caller to hold an active club role (or explicit delegated permission) granting `capability`."""
    club = get_club_in_college(db, club_id, user)
    active_roles, caps = get_effective_capabilities(
        db, club.id, club.college_id, user.id, user_role=user.role
    )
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
    """Row-lock all active `faculty_coordinator` rows for a club inside the current transaction."""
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
    """Lock active faculty coordinators and block removing the last usable coordinator."""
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
                User.role.in_(("faculty", "college_admin")),
                User.status == "active",
            )
            .all()
        }
    if not eligible_user_ids:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "The only active faculty coordinator cannot leave or be removed until "
                "another active faculty or college administrator accepts a handover."
            ),
        )
    return locked_rows
