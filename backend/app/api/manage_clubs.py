"""Workstream B: Faculty/coordinator club management, application review, roles, and handovers.

Security & concurrency guarantees:
- All mutations call `configure_mutation_timeouts(db)` and follow canonical lock order:
  `clubs` -> `club_handovers` / `club_applications` -> `club_roles` (ORDER BY id ASC).
- `OperationalError` (55P03 / 40P01) rolls back cleanly via `handle_pg_concurrency_error()`.
- Every response DTO is serialized BEFORE `db.commit()` so `SET LOCAL` RLS GUCs stay active.
- `advisor` is strictly read-only (`VIEW_PRIVATE` only).
- `student_coordinator` holds `MANAGE_APPLICATION_FORMS` (via dedicated `PUT /application-form`)
  and `REVIEW_APPLICATIONS`, NEVER `EDIT_CLUB`, role management, payments, or handovers.
- `permissions_json` is strictly `{}` for all roles.
- Sole active `faculty_mgmt` coordinator protection enforced via `assert_not_sole_faculty_coordinator()`.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.api.deps import require_college_member, require_faculty_mgmt
from app.core.database import (
    configure_mutation_timeouts,
    get_db,
    handle_pg_concurrency_error,
)
from app.models.stage1 import User
from app.models.stage2 import Club, ClubApplication, ClubFollow, ClubHandover, ClubRole
from app.schemas.stage2 import (
    ApplicationStatus,
    ClubApplicationDecisionRequest,
    ClubApplicationFormUpdateRequest,
    ClubApplicationOut,
    ClubCreateRequest,
    ClubDetailOut,
    ClubHandoverCancelRequest,
    ClubHandoverCreateRequest,
    ClubHandoverOut,
    ClubHandoverRespondRequest,
    ClubPaymentsToggleRequest,
    ClubRoleAppointRequest,
    ClubRoleOut,
    ClubRoleRemoveRequest,
    ClubRoleTitleUpdateRequest,
    ClubUpdateRequest,
    PageOut,
)
from app.services.audit import notify_user, write_audit
from app.services.club_authz import (
    CLUB_ROLE_ALLOWED_USER_ROLES,
    ClubCapability,
    assert_empty_permissions_json,
    assert_not_sole_faculty_coordinator,
    get_active_roles,
    get_capabilities_for_roles,
    require_club_read_private,
)

router = APIRouter(prefix="/manage/clubs", tags=["manage-clubs"])


def _lock_club_in_college(db: Session, club_id: UUID, user: User) -> Club:
    if user.status != "active" or user.role == "founder" or user.college_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Active college account required.",
        )
    club = (
        db.query(Club)
        .filter(Club.id == club_id, Club.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if club is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Club not found",
        )
    return club


def _require_locked_club_capability(
    db: Session,
    club_id: UUID,
    user: User,
    capability: ClubCapability,
) -> tuple[Club, set[str]]:
    """Lock `clubs` FIRST (canonical lock order), then verify caller's active capability."""
    club = _lock_club_in_college(db, club_id, user)
    active_roles = get_active_roles(db, club.id, club.college_id, user.id, user_role=user.role)
    if capability not in get_capabilities_for_roles(active_roles):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Missing required club capability: {capability.value}",
        )
    return club, active_roles


def _serialize_club_detail(db: Session, club: Club, user: User) -> ClubDetailOut:
    follower_count = (
        db.query(func.count(ClubFollow.user_id))
        .join(User, (User.id == ClubFollow.user_id) & (User.college_id == ClubFollow.college_id))
        .filter(
            ClubFollow.college_id == club.college_id,
            ClubFollow.club_id == club.id,
            User.status == "active",
        )
        .scalar()
        or 0
    )
    member_count = (
        db.query(func.count(func.distinct(ClubRole.user_id)))
        .join(User, (User.id == ClubRole.user_id) & (User.college_id == ClubRole.college_id))
        .filter(
            ClubRole.college_id == club.college_id,
            ClubRole.club_id == club.id,
            ClubRole.removed_at.is_(None),
            User.status == "active",
        )
        .scalar()
        or 0
    )
    is_following = (
        db.query(ClubFollow.club_id)
        .filter(
            ClubFollow.college_id == club.college_id,
            ClubFollow.club_id == club.id,
            ClubFollow.user_id == user.id,
        )
        .first()
        is not None
    )
    active_roles = sorted(get_active_roles(db, club.id, club.college_id, user.id, user_role=user.role))
    return ClubDetailOut(
        id=club.id,
        college_id=club.college_id,
        name=club.name,
        slug=club.slug,
        short_tagline=club.short_tagline,
        description=club.description,
        category=club.category,
        ticket_color=club.ticket_color,
        logo_file_id=club.logo_file_id,
        payments_disabled=club.payments_disabled,
        is_active=club.is_active,
        joining_mode=club.joining_mode,  # type: ignore[arg-type]
        application_form_json=club.application_form_json or [],
        follower_count=follower_count,
        member_count=member_count,
        is_following=is_following,
        my_roles=active_roles,  # type: ignore[arg-type]
        my_pending_application_id=None,
        last_visited_at=None,
        created_by_user_id=club.created_by_user_id,
        created_at=club.created_at,
        updated_at=club.updated_at,
    )


def _serialize_role(role_row: ClubRole, *, club_name: str | None, member: User) -> ClubRoleOut:
    return ClubRoleOut(
        id=role_row.id,
        college_id=role_row.college_id,
        club_id=role_row.club_id,
        club_name=club_name,
        user_id=role_row.user_id,
        user_name=member.name,
        user_email=member.email,
        user_role=member.role,
        role=role_row.role,  # type: ignore[arg-type]
        custom_title=role_row.custom_title,
        permissions_json=role_row.permissions_json or {},
        created_at=role_row.created_at,
        removed_at=role_row.removed_at,
        removal_reason=role_row.removal_reason,
    )


def _serialize_application(app_row: ClubApplication, *, club_name: str | None, applicant: User) -> ClubApplicationOut:
    return ClubApplicationOut(
        id=app_row.id,
        college_id=app_row.college_id,
        club_id=app_row.club_id,
        club_name=club_name,
        user_id=app_row.user_id,
        applicant_name=applicant.name,
        applicant_email=applicant.email,
        answers_json=app_row.answers_json or {},
        status=app_row.status,  # type: ignore[arg-type]
        reviewed_by_user_id=app_row.reviewed_by_user_id,
        review_note=app_row.review_note,
        created_at=app_row.created_at,
        reviewed_at=app_row.reviewed_at,
    )


def _serialize_handover(h: ClubHandover, *, club_name: str | None) -> ClubHandoverOut:
    return ClubHandoverOut(
        id=h.id,
        college_id=h.college_id,
        club_id=h.club_id,
        club_name=club_name,
        from_user_id=h.from_user_id,
        to_user_id=h.to_user_id,
        status=h.status,  # type: ignore[arg-type]
        note=h.note,
        created_at=h.created_at,
        responded_at=h.responded_at,
    )


@router.post("", response_model=ClubDetailOut, status_code=status.HTTP_201_CREATED)
def create_club(
    body: ClubCreateRequest,
    user: User = Depends(require_faculty_mgmt),
    db: Session = Depends(get_db),
):
    """Atomically create a club and assign the creator as its initial `faculty_coordinator`."""
    college_id = user.college_id
    assert college_id is not None

    existing = (
        db.query(Club.id)
        .filter(Club.college_id == college_id, Club.slug == body.slug)
        .first()
    )
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A club with this slug already exists in your college.",
        )

    club = Club(
        college_id=college_id,
        name=body.name.strip(),
        slug=body.slug,
        short_tagline=body.short_tagline.strip() if body.short_tagline else None,
        description=body.description,
        category=body.category.strip(),
        ticket_color=body.ticket_color,
        joining_mode=body.joining_mode,
        application_form_json=body.application_form_json,
        created_by_user_id=user.id,
    )
    try:
        with db.begin_nested():
            db.add(club)
            db.flush()
            coord_role = ClubRole(
                college_id=college_id,
                club_id=club.id,
                user_id=user.id,
                role="faculty_coordinator",
                permissions_json={},
                appointed_by_user_id=user.id,
            )
            db.add(coord_role)
            db.flush()
    except IntegrityError:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A club with this slug already exists in your college.",
        ) from None

    write_audit(
        db,
        action="club.created",
        entity_type="club",
        entity_id=club.id,
        actor_user_id=user.id,
        college_id=college_id,
        metadata={"slug": club.slug, "joining_mode": club.joining_mode},
    )
    db.flush()
    response = _serialize_club_detail(db, club, user)
    db.commit()
    return response


@router.patch("/{club_id}", response_model=ClubDetailOut)
def update_club(
    club_id: UUID,
    body: ClubUpdateRequest,
    user: User = Depends(require_faculty_mgmt),
    db: Session = Depends(get_db),
):
    """Update club settings, metadata, active flag, or joining mode (faculty coordinator only)."""
    try:
        configure_mutation_timeouts(db)
        club, _ = _require_locked_club_capability(db, club_id, user, ClubCapability.EDIT_CLUB)

        changes: dict[str, object] = {}
        for field in ("name", "short_tagline", "description", "category", "ticket_color", "joining_mode", "is_active"):
            val = getattr(body, field)
            if val is not None:
                setattr(club, field, val.strip() if isinstance(val, str) and field in ("name", "short_tagline", "category") else val)
                changes[field] = val
        if body.application_form_json is not None:
            club.application_form_json = body.application_form_json
            changes["application_form_json_count"] = len(body.application_form_json)

        if changes:
            write_audit(
                db,
                action="club.updated",
                entity_type="club",
                entity_id=club.id,
                actor_user_id=user.id,
                college_id=club.college_id,
                metadata=changes,
            )
        db.flush()
        response = _serialize_club_detail(db, club, user)
        db.commit()
        return response
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.put("/{club_id}/application-form", response_model=ClubDetailOut)
def update_application_form(
    club_id: UUID,
    body: ClubApplicationFormUpdateRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Update the club's application form (faculty coordinator OR student coordinator)."""
    try:
        configure_mutation_timeouts(db)
        club, _ = _require_locked_club_capability(
            db, club_id, user, ClubCapability.MANAGE_APPLICATION_FORMS
        )
        club.application_form_json = body.application_form_json
        write_audit(
            db,
            action="club.application_form_updated",
            entity_type="club",
            entity_id=club.id,
            actor_user_id=user.id,
            college_id=club.college_id,
            metadata={"field_count": len(body.application_form_json)},
        )
        db.flush()
        response = _serialize_club_detail(db, club, user)
        db.commit()
        return response
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.patch("/{club_id}/payments")
def toggle_club_payments(
    club_id: UUID,
    body: ClubPaymentsToggleRequest,
    user: User = Depends(require_faculty_mgmt),
    db: Session = Depends(get_db),
):
    """Enable or disable club payments (faculty coordinator only)."""
    try:
        configure_mutation_timeouts(db)
        club, _ = _require_locked_club_capability(db, club_id, user, ClubCapability.TOGGLE_PAYMENTS)
        club.payments_disabled = body.payments_disabled
        write_audit(
            db,
            action="club.payments_toggled",
            entity_type="club",
            entity_id=club.id,
            actor_user_id=user.id,
            college_id=club.college_id,
            metadata={"payments_disabled": body.payments_disabled},
        )
        result = {"club_id": str(club.id), "payments_disabled": club.payments_disabled}
        db.commit()
        return result
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.get("/{club_id}/members", response_model=PageOut[ClubRoleOut])
def list_club_members(
    club_id: UUID,
    include_removed: bool = Query(default=False),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """List club members and roles (advisor read-only access allowed)."""
    club, _ = require_club_read_private(db, club_id, user)
    query = (
        db.query(ClubRole, User)
        .join(User, (User.id == ClubRole.user_id) & (User.college_id == ClubRole.college_id))
        .filter(ClubRole.college_id == club.college_id, ClubRole.club_id == club.id)
    )
    if not include_removed:
        query = query.filter(ClubRole.removed_at.is_(None))
    total = query.count()
    rows = query.order_by(ClubRole.created_at.asc(), ClubRole.id.asc()).offset(offset).limit(limit).all()
    items = [_serialize_role(role_row, club_name=club.name, member=member) for role_row, member in rows]
    return PageOut(items=items, total=total, limit=limit, offset=offset)


@router.get("/{club_id}/applications", response_model=PageOut[ClubApplicationOut])
def list_club_applications(
    club_id: UUID,
    status_filter: ApplicationStatus | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """List membership applications for a club (advisor read-only access allowed)."""
    club, _ = require_club_read_private(db, club_id, user)
    query = (
        db.query(ClubApplication, User)
        .join(User, (User.id == ClubApplication.user_id) & (User.college_id == ClubApplication.college_id))
        .filter(ClubApplication.college_id == club.college_id, ClubApplication.club_id == club.id)
    )
    if status_filter is not None:
        query = query.filter(ClubApplication.status == status_filter)
    total = query.count()
    rows = query.order_by(ClubApplication.created_at.desc(), ClubApplication.id.desc()).offset(offset).limit(limit).all()
    items = [_serialize_application(a, club_name=club.name, applicant=u) for a, u in rows]
    return PageOut(items=items, total=total, limit=limit, offset=offset)


@router.post("/{club_id}/applications/{app_id}/decision", response_model=ClubApplicationOut)
def decide_club_application(
    club_id: UUID,
    app_id: UUID,
    body: ClubApplicationDecisionRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Approve or reject a pending application (faculty coordinator or student coordinator)."""
    try:
        configure_mutation_timeouts(db)
        club, _ = _require_locked_club_capability(
            db, club_id, user, ClubCapability.REVIEW_APPLICATIONS
        )
        app_row = (
            db.query(ClubApplication)
            .filter(
                ClubApplication.id == app_id,
                ClubApplication.college_id == club.college_id,
                ClubApplication.club_id == club.id,
            )
            .with_for_update()
            .first()
        )
        if app_row is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Application not found")
        if app_row.status != "pending":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Application is already {app_row.status}.",
            )

        applicant = (
            db.query(User)
            .filter(User.id == app_row.user_id, User.college_id == club.college_id)
            .first()
        )
        if applicant is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Applicant not found")

        now = datetime.now(UTC)
        app_row.status = body.decision
        app_row.reviewed_by_user_id = user.id
        app_row.review_note = body.review_note.strip() if body.review_note else None
        app_row.reviewed_at = now

        if body.decision == "approved":
            if applicant.role != "student" or applicant.status != "active":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Applicant must be an active student account to be approved.",
                )
            existing_member = (
                db.query(ClubRole.id)
                .filter(
                    ClubRole.college_id == club.college_id,
                    ClubRole.club_id == club.id,
                    ClubRole.user_id == applicant.id,
                    ClubRole.role.in_(("member", "student_coordinator")),
                    ClubRole.removed_at.is_(None),
                )
                .with_for_update()
                .first()
            )
            if existing_member is None:
                try:
                    with db.begin_nested():
                        db.add(
                            ClubRole(
                                college_id=club.college_id,
                                club_id=club.id,
                                user_id=applicant.id,
                                role="member",
                                permissions_json={},
                                appointed_by_user_id=user.id,
                            )
                        )
                        db.flush()
                except IntegrityError:
                    pass

        notify_user(
            db,
            user_id=applicant.id,
            college_id=club.college_id,
            category="club_application",
            title=f"Application {body.decision}: {club.name}",
            body=(
                f"Your membership application to {club.name} was {body.decision}."
                + (f" Note: {app_row.review_note}" if app_row.review_note else "")
            ),
            data={"club_id": str(club.id), "application_id": str(app_row.id), "status": body.decision},
        )
        write_audit(
            db,
            action="club.application_decided",
            entity_type="club_application",
            entity_id=app_row.id,
            actor_user_id=user.id,
            college_id=club.college_id,
            metadata={"club_id": str(club.id), "decision": body.decision},
        )
        db.flush()
        response = _serialize_application(app_row, club_name=club.name, applicant=applicant)
        db.commit()
        return response
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


def _role_management_capability(target_role: str) -> ClubCapability:
    if target_role in ("faculty_coordinator", "advisor"):
        return ClubCapability.MANAGE_FACULTY_ROLES
    return ClubCapability.MANAGE_STUDENT_COORDS


@router.post("/{club_id}/roles", response_model=ClubRoleOut, status_code=status.HTTP_201_CREATED)
def appoint_club_role(
    club_id: UUID,
    body: ClubRoleAppointRequest,
    user: User = Depends(require_faculty_mgmt),
    db: Session = Depends(get_db),
):
    """Appoint a faculty or student coordinator role (faculty coordinator only, empty permissions_json)."""
    assert_empty_permissions_json(body.permissions_json)
    needed = _role_management_capability(body.role)

    try:
        configure_mutation_timeouts(db)
        club, _ = _require_locked_club_capability(db, club_id, user, needed)

        target_user = (
            db.query(User)
            .filter(User.id == body.user_id, User.college_id == club.college_id)
            .first()
        )
        if target_user is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found in your college")
        if target_user.status != "active":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Target user account is not active.",
            )
        allowed_user_roles = CLUB_ROLE_ALLOWED_USER_ROLES.get(body.role, frozenset())
        if target_user.role not in allowed_user_roles:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Role '{body.role}' requires a user with role: {', '.join(sorted(allowed_user_roles))}.",
            )

        existing = (
            db.query(ClubRole.id)
            .filter(
                ClubRole.college_id == club.college_id,
                ClubRole.club_id == club.id,
                ClubRole.user_id == target_user.id,
                ClubRole.role == body.role,
                ClubRole.removed_at.is_(None),
            )
            .with_for_update()
            .first()
        )
        if existing is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="User already holds this active role in the club.",
            )

        role_row = ClubRole(
            college_id=club.college_id,
            club_id=club.id,
            user_id=target_user.id,
            role=body.role,
            custom_title=body.custom_title.strip() if body.custom_title else None,
            permissions_json={},
            appointed_by_user_id=user.id,
        )
        try:
            with db.begin_nested():
                db.add(role_row)
                db.flush()
        except IntegrityError:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="User already holds this active role in the club.",
            ) from None

        write_audit(
            db,
            action="club.role_appointed",
            entity_type="club_role",
            entity_id=role_row.id,
            actor_user_id=user.id,
            college_id=club.college_id,
            metadata={"club_id": str(club.id), "target_user_id": str(target_user.id), "role": body.role},
        )
        response = _serialize_role(role_row, club_name=club.name, member=target_user)
        db.commit()
        return response
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.patch("/{club_id}/roles/{role_id}", response_model=ClubRoleOut)
def update_club_role_title(
    club_id: UUID,
    role_id: UUID,
    body: ClubRoleTitleUpdateRequest,
    user: User = Depends(require_faculty_mgmt),
    db: Session = Depends(get_db),
):
    """Update display-only `custom_title` on an active role (never changes permissions)."""
    try:
        configure_mutation_timeouts(db)
        club = _lock_club_in_college(db, club_id, user)
        active_roles = get_active_roles(db, club.id, club.college_id, user.id, user_role=user.role)
        caps = get_capabilities_for_roles(active_roles)

        role_row = (
            db.query(ClubRole)
            .filter(
                ClubRole.id == role_id,
                ClubRole.college_id == club.college_id,
                ClubRole.club_id == club.id,
                ClubRole.removed_at.is_(None),
            )
            .with_for_update()
            .first()
        )
        if role_row is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active club role not found")

        needed = _role_management_capability(role_row.role)
        if needed not in caps:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Missing required club capability: {needed.value}",
            )

        role_row.custom_title = body.custom_title.strip() if body.custom_title else None
        member = db.query(User).filter(User.id == role_row.user_id, User.college_id == club.college_id).one()
        write_audit(
            db,
            action="club.role_title_updated",
            entity_type="club_role",
            entity_id=role_row.id,
            actor_user_id=user.id,
            college_id=club.college_id,
            metadata={"club_id": str(club.id), "custom_title": role_row.custom_title},
        )
        db.flush()
        response = _serialize_role(role_row, club_name=club.name, member=member)
        db.commit()
        return response
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.delete("/{club_id}/roles/{role_id}", response_model=ClubRoleOut)
def remove_club_role(
    club_id: UUID,
    role_id: UUID,
    body: ClubRoleRemoveRequest | None = None,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Soft-remove an active club role while protecting the sole active faculty coordinator."""
    try:
        configure_mutation_timeouts(db)
        club = _lock_club_in_college(db, club_id, user)
        active_roles = get_active_roles(db, club.id, club.college_id, user.id, user_role=user.role)
        caps = get_capabilities_for_roles(active_roles)

        role_row = (
            db.query(ClubRole)
            .filter(
                ClubRole.id == role_id,
                ClubRole.college_id == club.college_id,
                ClubRole.club_id == club.id,
                ClubRole.removed_at.is_(None),
            )
            .with_for_update()
            .first()
        )
        if role_row is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Active club role not found")

        is_self = role_row.user_id == user.id
        needed = _role_management_capability(role_row.role)
        if not is_self and needed not in caps:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Missing required club capability: {needed.value}",
            )

        if role_row.role == "faculty_coordinator":
            assert_not_sole_faculty_coordinator(db, club.id, club.college_id, role_row.user_id)

        role_row.removed_at = datetime.now(UTC)
        role_row.removed_by_user_id = user.id
        role_row.removal_reason = body.removal_reason.strip() if body and body.removal_reason else None

        member = db.query(User).filter(User.id == role_row.user_id, User.college_id == club.college_id).one()
        write_audit(
            db,
            action="club.role_removed",
            entity_type="club_role",
            entity_id=role_row.id,
            actor_user_id=user.id,
            college_id=club.college_id,
            metadata={"club_id": str(club.id), "role": role_row.role, "self_leave": is_self},
        )
        db.flush()
        response = _serialize_role(role_row, club_name=club.name, member=member)
        db.commit()
        return response
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.get("/handovers/incoming", response_model=list[ClubHandoverOut])
def list_incoming_handovers(
    user: User = Depends(require_faculty_mgmt),
    db: Session = Depends(get_db),
):
    """List pending coordinator handover requests addressed to the caller."""
    college_id = user.college_id
    assert college_id is not None

    rows = (
        db.query(ClubHandover, Club.name)
        .join(Club, (Club.id == ClubHandover.club_id) & (Club.college_id == ClubHandover.college_id))
        .filter(
            ClubHandover.college_id == college_id,
            ClubHandover.to_user_id == user.id,
            ClubHandover.status == "pending",
        )
        .order_by(ClubHandover.created_at.desc(), ClubHandover.id.desc())
        .all()
    )
    return [_serialize_handover(h, club_name=cname) for h, cname in rows]


@router.get("/{club_id}/handovers", response_model=list[ClubHandoverOut])
def list_club_handovers(
    club_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """List coordinator handover history for a club (advisor read-only access allowed)."""
    club, _ = require_club_read_private(db, club_id, user)
    rows = (
        db.query(ClubHandover)
        .filter(ClubHandover.college_id == club.college_id, ClubHandover.club_id == club.id)
        .order_by(ClubHandover.created_at.desc(), ClubHandover.id.desc())
        .all()
    )
    return [_serialize_handover(h, club_name=club.name) for h in rows]


@router.post("/{club_id}/handovers", response_model=ClubHandoverOut, status_code=status.HTTP_201_CREATED)
def initiate_handover(
    club_id: UUID,
    body: ClubHandoverCreateRequest,
    user: User = Depends(require_faculty_mgmt),
    db: Session = Depends(get_db),
):
    """Initiate a pending faculty coordinator handover to another active `faculty_mgmt` user."""
    if body.to_user_id == user.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot initiate a handover to yourself.",
        )
    try:
        configure_mutation_timeouts(db)
        club, _ = _require_locked_club_capability(db, club_id, user, ClubCapability.INITIATE_HANDOVER)

        target = (
            db.query(User)
            .filter(User.id == body.to_user_id, User.college_id == club.college_id)
            .first()
        )
        if target is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Target faculty user not found")
        if target.role != "faculty_mgmt" or target.status != "active":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Handover target must be an active faculty/management user in your college.",
            )

        existing = (
            db.query(ClubHandover.id)
            .filter(
                ClubHandover.college_id == club.college_id,
                ClubHandover.club_id == club.id,
                ClubHandover.from_user_id == user.id,
                ClubHandover.status == "pending",
            )
            .with_for_update()
            .first()
        )
        if existing is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="You already have a pending handover for this club.",
            )

        handover = ClubHandover(
            college_id=club.college_id,
            club_id=club.id,
            from_user_id=user.id,
            to_user_id=target.id,
            status="pending",
            note=body.note.strip() if body.note else None,
        )
        try:
            with db.begin_nested():
                db.add(handover)
                db.flush()
        except IntegrityError:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="You already have a pending handover for this club.",
            ) from None

        notify_user(
            db,
            user_id=target.id,
            college_id=club.college_id,
            category="club_handover",
            title=f"Coordinator handover request: {club.name}",
            body=f"{user.name} asked to hand over faculty coordination for {club.name}.",
            data={"club_id": str(club.id), "handover_id": str(handover.id)},
        )
        write_audit(
            db,
            action="club.handover_initiated",
            entity_type="club_handover",
            entity_id=handover.id,
            actor_user_id=user.id,
            college_id=club.college_id,
            metadata={"club_id": str(club.id), "to_user_id": str(target.id)},
        )
        response = _serialize_handover(handover, club_name=club.name)
        db.commit()
        return response
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.post("/{club_id}/handovers/{handover_id}/respond", response_model=ClubHandoverOut)
def respond_to_handover(
    club_id: UUID,
    handover_id: UUID,
    body: ClubHandoverRespondRequest,
    user: User = Depends(require_faculty_mgmt),
    db: Session = Depends(get_db),
):
    """Target-only accept/decline on a pending handover (`clubs -> club_handovers -> club_roles`)."""
    try:
        configure_mutation_timeouts(db)
        club = _lock_club_in_college(db, club_id, user)

        handover = (
            db.query(ClubHandover)
            .filter(
                ClubHandover.id == handover_id,
                ClubHandover.college_id == club.college_id,
                ClubHandover.club_id == club.id,
            )
            .with_for_update()
            .first()
        )
        if handover is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Handover not found")
        if handover.to_user_id != user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only the handover target can accept or decline this request.",
            )
        if handover.status != "pending":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Handover is already {handover.status}.",
            )

        now = datetime.now(UTC)
        handover.status = body.decision
        handover.responded_at = now
        if body.note is not None:
            handover.note = body.note.strip() or handover.note

        if body.decision == "accepted":
            # Lock relevant club_roles rows in deterministic ID order.
            roles = (
                db.query(ClubRole)
                .filter(
                    ClubRole.college_id == club.college_id,
                    ClubRole.club_id == club.id,
                    ClubRole.role == "faculty_coordinator",
                    ClubRole.removed_at.is_(None),
                )
                .order_by(ClubRole.id.asc())
                .with_for_update()
                .all()
            )
            initiator_role = next((r for r in roles if r.user_id == handover.from_user_id), None)
            if initiator_role is None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Initiator is no longer an active faculty coordinator for this club.",
                )
            target_already_coord = any(r.user_id == user.id for r in roles)
            if not target_already_coord:
                db.add(
                    ClubRole(
                        college_id=club.college_id,
                        club_id=club.id,
                        user_id=user.id,
                        role="faculty_coordinator",
                        permissions_json={},
                        appointed_by_user_id=handover.from_user_id,
                    )
                )
                db.flush()
            initiator_role.removed_at = now
            initiator_role.removed_by_user_id = user.id
            initiator_role.removal_reason = "Handover accepted"

        notify_user(
            db,
            user_id=handover.from_user_id,
            college_id=club.college_id,
            category="club_handover",
            title=f"Handover {body.decision}: {club.name}",
            body=f"{user.name} {body.decision} your faculty coordinator handover for {club.name}.",
            data={"club_id": str(club.id), "handover_id": str(handover.id), "status": body.decision},
        )
        write_audit(
            db,
            action="club.handover_responded",
            entity_type="club_handover",
            entity_id=handover.id,
            actor_user_id=user.id,
            college_id=club.college_id,
            metadata={"club_id": str(club.id), "decision": body.decision},
        )
        db.flush()
        response = _serialize_handover(handover, club_name=club.name)
        db.commit()
        return response
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.post("/{club_id}/handovers/{handover_id}/cancel", response_model=ClubHandoverOut)
def cancel_handover(
    club_id: UUID,
    handover_id: UUID,
    body: ClubHandoverCancelRequest | None = None,
    user: User = Depends(require_faculty_mgmt),
    db: Session = Depends(get_db),
):
    """Initiator-only cancellation of a pending handover."""
    try:
        configure_mutation_timeouts(db)
        club = _lock_club_in_college(db, club_id, user)

        handover = (
            db.query(ClubHandover)
            .filter(
                ClubHandover.id == handover_id,
                ClubHandover.college_id == club.college_id,
                ClubHandover.club_id == club.id,
            )
            .with_for_update()
            .first()
        )
        if handover is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Handover not found")
        if handover.from_user_id != user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only the handover initiator can cancel this request.",
            )
        if handover.status != "pending":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Handover is already {handover.status}.",
            )

        handover.status = "cancelled"
        handover.responded_at = datetime.now(UTC)
        if body and body.note:
            handover.note = body.note.strip() or handover.note

        notify_user(
            db,
            user_id=handover.to_user_id,
            college_id=club.college_id,
            category="club_handover",
            title=f"Handover cancelled: {club.name}",
            body=f"{user.name} cancelled the coordinator handover request for {club.name}.",
            data={"club_id": str(club.id), "handover_id": str(handover.id), "status": "cancelled"},
        )
        write_audit(
            db,
            action="club.handover_cancelled",
            entity_type="club_handover",
            entity_id=handover.id,
            actor_user_id=user.id,
            college_id=club.college_id,
            metadata={"club_id": str(club.id)},
        )
        db.flush()
        response = _serialize_handover(handover, club_name=club.name)
        db.commit()
        return response
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise
