"""Workstream B: Faculty/coordinator club management, application review, roles, and handovers.

Security & concurrency guarantees:
- All mutations call `configure_mutation_timeouts(db)` and follow canonical lock order:
  `clubs` -> `club_handovers` / `club_applications` -> `club_roles` (ORDER BY id ASC).
- `OperationalError` (55P03 / 40P01) rolls back cleanly via `handle_pg_concurrency_error()`.
- Every response DTO is serialized BEFORE `db.commit()` so `SET LOCAL` RLS GUCs stay active.
- `faculty_advisor` is read-only (`VIEW_PRIVATE` only) unless explicitly granted allowlisted flags.
- `club_head` holds `MANAGE_APPLICATION_FORMS` (via dedicated `PUT /application-form`),
  `REVIEW_APPLICATIONS`, `MANAGE_EVENTS`, `MANAGE_FORUMS`, `SCAN_QR`, `CREATE_ACTIVITY`,
  `MANAGE_VERTICALS`, NEVER `EDIT_CLUB`, role management, payments, or handovers.
- `senior_core`, `junior_core`, and `custom` hold only explicitly delegated non-faculty flags.
- Sole active `faculty`/`college_admin` coordinator protection enforced via `assert_not_sole_faculty_coordinator()`.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.api.deps import require_college_admin, require_college_member, require_faculty_or_admin
from app.core.database import (
    configure_mutation_timeouts,
    get_db,
    handle_pg_concurrency_error,
    temporary_system_rls_context,
)
from app.models.stage1 import User
from app.models.stage2 import (
    Club,
    ClubApplication,
    ClubFollow,
    ClubHandover,
    ClubRole,
    ClubRoleInvitation,
)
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
    FACULTY_CLUB_ROLES,
    ClubCapability,
    assert_not_sole_faculty_coordinator,
    get_active_roles,
    get_effective_capabilities,
    is_college_admin_for_college,
    require_club_read_private,
    validate_delegated_permissions,
)
from app.services.club_lifecycle import (
    evaluate_club_lifecycle,
    initiate_designated_club_head_invitations,
    sync_club_lifecycle_and_visibility,
)
from app.services.content_moderation import moderate_str, moderate_text
from app.services.sync_hub import emit_sync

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
    active_roles, caps = get_effective_capabilities(
        db, club.id, club.college_id, user.id, user_role=user.role
    )
    if capability not in caps:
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
        approval_status=club.approval_status,  # type: ignore[arg-type]
        verticals_configured=club.verticals_configured_at is not None,
        verticals_configured_at=club.verticals_configured_at,
        designated_club_head_ids=[str(x) for x in (club.designated_club_head_ids_json or [])],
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


def _validate_designated_club_heads(
    db: Session,
    college_id: UUID,
    raw_ids: list[UUID],
    *,
    actor_id: UUID,
) -> list[UUID]:
    head_ids = list(dict.fromkeys(raw_ids or []))
    if actor_id in head_ids:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Self-appointment is not allowed. Another authorised administrator must designate club heads.",
        )
    if not head_ids:
        return []
    stu_rows = (
        db.query(User)
        .filter(
            User.id.in_(head_ids),
            User.college_id == college_id,
            User.status == "active",
        )
        .all()
    )
    stu_map = {u.id: u for u in stu_rows}
    for hid in head_ids:
        huser = stu_map.get(hid)
        if huser is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="One or more selected club-head students were not found or are inactive in your college.",
            )
        if huser.role != "student":
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"User {huser.name} is a {huser.role} and cannot be designated as a student Club Head.",
            )
    return head_ids


def _generate_unique_club_slug(db: Session, college_id: UUID, name: str) -> str:
    import re

    base = re.sub(r"[^a-z0-9]+", "-", name.strip().lower()).strip("-")[:88] or "club"
    if len(base) < 2:
        base = f"{base}-club"
    candidate = base
    n = 2
    while (
        db.query(Club.id)
        .filter(Club.college_id == college_id, Club.slug == candidate)
        .first()
        is not None
    ):
        suffix = f"-{n}"
        candidate = f"{base[: 100 - len(suffix)]}{suffix}"
        n += 1
    return candidate


@router.post("", response_model=ClubDetailOut, status_code=status.HTTP_201_CREATED)
def create_club(
    body: ClubCreateRequest,
    user: User = Depends(require_college_admin),
    db: Session = Depends(get_db),
):
    """College Admin only: atomically create a club (auto-slug, invitation-only membership)
    and its single student-only Open Club Forum.

    Any selected Faculty Coordinators and Faculty Advisors receive `pending` appointment
    invitations that grant ZERO permissions until explicitly accepted.
    """
    from app.models.stage4 import Forum

    college_id = user.college_id
    assert college_id is not None

    coord_ids = list(dict.fromkeys(body.faculty_coordinator_ids or []))
    advisor_ids = list(dict.fromkeys(body.faculty_advisor_ids or []))
    head_ids = _validate_designated_club_heads(db, college_id, body.club_head_ids or [], actor_id=user.id)
    if not coord_ids:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="At least one proposed Faculty Coordinator must be selected when creating a club.",
        )
    if user.id in coord_ids or user.id in advisor_ids:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Self-appointment is not allowed during club creation. Another authorised administrator must invite you.",
        )
    overlap = set(coord_ids) & set(advisor_ids)
    if overlap:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="A faculty member cannot be selected as both Faculty Coordinator and Faculty Advisor in the same club creation request.",
        )

    all_invited_ids = coord_ids + advisor_ids
    faculty_targets: dict[UUID, User] = {}
    if all_invited_ids:
        rows = (
            db.query(User)
            .filter(
                User.id.in_(all_invited_ids),
                User.college_id == college_id,
                User.status == "active",
            )
            .all()
        )
        faculty_targets = {u.id: u for u in rows}
        for tid in all_invited_ids:
            tuser = faculty_targets.get(tid)
            if tuser is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="One or more selected faculty accounts were not found or are inactive in your college.",
                )
            if tuser.role not in ("faculty", "college_admin"):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=f"User {tuser.name} is a {tuser.role} and cannot be appointed as a faculty coordinator or advisor.",
                )

    if body.slug:
        slug = body.slug.strip().lower()
        existing = (
            db.query(Club.id)
            .filter(Club.college_id == college_id, Club.slug == slug)
            .first()
        )
        if existing is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A club with this slug already exists in your college.",
            )
    else:
        slug = _generate_unique_club_slug(db, college_id, body.name)

    club = Club(
        college_id=college_id,
        name=moderate_str(body.name.strip()),
        slug=slug,
        short_tagline=moderate_text(body.short_tagline.strip()) if body.short_tagline else None,
        description=moderate_str(body.description),
        category=body.category.strip(),
        ticket_color=body.ticket_color,
        joining_mode="application",
        application_form_json=body.application_form_json,
        designated_club_head_ids_json=[str(hid) for hid in head_ids],
        is_active=False,
        approval_status="pending_approval",
        created_by_user_id=user.id,
    )
    try:
        with db.begin_nested():
            db.add(club)
            db.flush()
            with temporary_system_rls_context(db):
                db.add(
                    Forum(
                        college_id=college_id,
                        club_id=club.id,
                        name=f"{club.name} Open Forum"[:120],
                        description="Student-only open club discussion space. Joining does not grant club membership.",
                        visibility="public",
                        posting_policy="everyone",
                        forum_type="general",
                        created_by_user_id=user.id,
                    )
                )
                db.flush()

            note_clean = moderate_text(body.coordinator_note.strip()) if body.coordinator_note else None
            invite_expires_at = datetime.now(UTC) + timedelta(days=7)
            for tid in coord_ids:
                inv = ClubRoleInvitation(
                    college_id=college_id,
                    club_id=club.id,
                    from_user_id=user.id,
                    to_user_id=tid,
                    role="faculty_coordinator",
                    note=note_clean,
                    permissions_json={},
                    status="pending",
                    expires_at=invite_expires_at,
                )
                db.add(inv)
                db.flush()
                notify_user(
                    db,
                    user_id=tid,
                    college_id=college_id,
                    category="club_role_invite",
                    title=f"Coordinator Invitation: {club.name}",
                    body=f"{user.name} invited you to become Faculty Coordinator for {club.name}.",
                    data={"invitation_id": str(inv.id), "club_id": str(club.id), "role": "faculty_coordinator", "status": "pending"},
                )
                write_audit(
                    db,
                    action="club.role_invitation_sent",
                    entity_type="club_role_invitation",
                    entity_id=inv.id,
                    actor_user_id=user.id,
                    college_id=college_id,
                    metadata={"club_id": str(club.id), "to_user_id": str(tid), "role": "faculty_coordinator"},
                )

            for tid in advisor_ids:
                inv = ClubRoleInvitation(
                    college_id=college_id,
                    club_id=club.id,
                    from_user_id=user.id,
                    to_user_id=tid,
                    role="faculty_advisor",
                    note=note_clean,
                    permissions_json={},
                    status="pending",
                    expires_at=invite_expires_at,
                )
                db.add(inv)
                db.flush()
                notify_user(
                    db,
                    user_id=tid,
                    college_id=college_id,
                    category="club_role_invite",
                    title=f"Advisor Invitation: {club.name}",
                    body=f"{user.name} invited you to become Faculty Advisor for {club.name}.",
                    data={"invitation_id": str(inv.id), "club_id": str(club.id), "role": "faculty_advisor", "status": "pending"},
                )
                write_audit(
                    db,
                    action="club.role_invitation_sent",
                    entity_type="club_role_invitation",
                    entity_id=inv.id,
                    actor_user_id=user.id,
                    college_id=college_id,
                    metadata={"club_id": str(club.id), "to_user_id": str(tid), "role": "faculty_advisor"},
                )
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
        metadata={
            "slug": club.slug,
            "joining_mode": club.joining_mode,
            "invited_coordinator_count": len(coord_ids),
            "invited_advisor_count": len(advisor_ids),
        },
    )
    db.flush()
    response = _serialize_club_detail(db, club, user)
    db.commit()
    return response


@router.patch("/{club_id}", response_model=ClubDetailOut)
def update_club(
    club_id: UUID,
    body: ClubUpdateRequest,
    user: User = Depends(require_faculty_or_admin),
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
                if field == "is_active" and val is True:
                    if club.approval_status != "approved":
                        raise HTTPException(
                            status_code=status.HTTP_409_CONFLICT,
                            detail="Cannot activate a club before its required faculty coordinator approval is completed.",
                        )
                    lc = evaluate_club_lifecycle(db, club)
                    if not lc["eligible_for_visibility"]:
                        raise HTTPException(
                            status_code=status.HTTP_409_CONFLICT,
                            detail="Cannot activate a club until faculty coordinator approval and all club-head acceptances are complete.",
                        )
                cleaned = val.strip() if isinstance(val, str) and field in ("name", "short_tagline", "category") else val
                if isinstance(cleaned, str) and field in ("name", "short_tagline", "description"):
                    cleaned = moderate_str(cleaned)
                setattr(club, field, cleaned)
                changes[field] = cleaned
        if body.application_form_json is not None:
            club.application_form_json = body.application_form_json
            changes["application_form_json_count"] = len(body.application_form_json)
        if body.club_head_ids is not None:
            cleaned_heads = _validate_designated_club_heads(db, club.college_id, body.club_head_ids, actor_id=user.id)
            club.designated_club_head_ids_json = [str(uid) for uid in cleaned_heads]
            changes["designated_club_head_ids_count"] = len(cleaned_heads)
            if club.approval_status == "approved":
                initiate_designated_club_head_invitations(db, club, actor_user_id=user.id, actor_name=user.name)
                sync_club_lifecycle_and_visibility(db, club, actor_user_id=user.id)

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


@router.put("/{club_id}/designated-heads", response_model=ClubDetailOut)
def update_designated_club_heads(
    club_id: UUID,
    body: ClubUpdateRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Set or replace designated student club-head candidates (College Admin or Faculty Coordinator)."""
    club = _lock_club_in_college(db, club_id, user)
    is_admin = is_college_admin_for_college(user, club.college_id)
    if not is_admin:
        _, caps = get_effective_capabilities(db, club.id, club.college_id, user.id, user_role=user.role)
        if ClubCapability.MANAGE_STUDENT_COORDS not in caps:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Missing permission to designate club heads.")
    cleaned_heads = _validate_designated_club_heads(db, club.college_id, body.club_head_ids or [], actor_id=user.id)
    club.designated_club_head_ids_json = [str(uid) for uid in cleaned_heads]
    if club.approval_status == "approved":
        initiate_designated_club_head_invitations(db, club, actor_user_id=user.id, actor_name=user.name)
        sync_club_lifecycle_and_visibility(db, club, actor_user_id=user.id)
    write_audit(
        db,
        action="club.designated_heads_updated",
        entity_type="club",
        entity_id=club.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"count": len(cleaned_heads)},
    )
    response = _serialize_club_detail(db, club, user)
    db.commit()
    return response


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
    user: User = Depends(require_faculty_or_admin),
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
    """List club members and roles (advisor read-only and same-college admin allowed)."""
    if is_college_admin_for_college(user, user.college_id):
        club = db.query(Club).filter(Club.id == club_id, Club.college_id == user.college_id).first()
        if club is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Club not found")
    else:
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


@router.get("/{club_id}/invitations")
def list_club_invitations(
    club_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """List role invitations (pending/accepted/declined/cancelled) for a club."""
    if is_college_admin_for_college(user, user.college_id):
        club = db.query(Club).filter(Club.id == club_id, Club.college_id == user.college_id).first()
        if club is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Club not found")
    else:
        club, _ = require_club_read_private(db, club_id, user)
    rows = (
        db.query(ClubRoleInvitation, User.name, User.email)
        .join(User, User.id == ClubRoleInvitation.to_user_id)
        .filter(ClubRoleInvitation.college_id == club.college_id, ClubRoleInvitation.club_id == club.id)
        .order_by(ClubRoleInvitation.created_at.desc())
        .all()
    )
    return [
        {
            "id": str(inv.id),
            "club_id": str(inv.club_id),
            "to_user_id": str(inv.to_user_id),
            "to_name": tname,
            "to_email": temail,
            "role": inv.role,
            "custom_title": inv.custom_title,
            "note": inv.note,
            "permissions_json": inv.permissions_json or {},
            "status": inv.status,
            "created_at": inv.created_at.isoformat(),
            "responded_at": inv.responded_at.isoformat() if inv.responded_at else None,
        }
        for inv, tname, temail in rows
    ]


@router.get("/{club_id}/applications", response_model=PageOut[ClubApplicationOut])
def list_club_applications(
    club_id: UUID,
    status_filter: ApplicationStatus | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """List membership applications for a club (advisor read-only and same-college admin allowed)."""
    if is_college_admin_for_college(user, user.college_id):
        club = db.query(Club).filter(Club.id == club_id, Club.college_id == user.college_id).first()
        if club is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Club not found")
    else:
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
                    ClubRole.role.in_(("member", "club_head", "senior_core", "junior_core", "custom")),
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
    if target_role in FACULTY_CLUB_ROLES:
        return ClubCapability.MANAGE_FACULTY_ROLES
    return ClubCapability.MANAGE_STUDENT_COORDS


@router.post("/{club_id}/roles", response_model=ClubRoleOut, status_code=status.HTTP_201_CREATED)
def appoint_club_role(
    club_id: UUID,
    body: ClubRoleAppointRequest,
    user: User = Depends(require_faculty_or_admin),
    db: Session = Depends(get_db),
):
    """Coordinator/advisor appointments require invitation acceptance (no silent direct additions)."""
    validate_delegated_permissions(body.role, body.permissions_json)
    needed = _role_management_capability(body.role)

    try:
        configure_mutation_timeouts(db)
        club = _lock_club_in_college(db, club_id, user)
        _, caps = get_effective_capabilities(db, club.id, club.college_id, user.id, user_role=user.role)
        allowed = (needed in caps) or (is_college_admin_for_college(user, club.college_id) and body.role in FACULTY_CLUB_ROLES)
        if not allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Missing required club capability: {needed.value}",
            )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Direct coordinator/advisor appointments are disabled. Send an invitation via POST /manage/clubs/{club_id}/invitations instead.",
        )
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.patch("/{club_id}/roles/{role_id}", response_model=ClubRoleOut)
def update_club_role_title(
    club_id: UUID,
    role_id: UUID,
    body: ClubRoleTitleUpdateRequest,
    user: User = Depends(require_faculty_or_admin),
    db: Session = Depends(get_db),
):
    """Update display-only `custom_title` and/or delegated `permissions_json` on an active role.

    Authority:
    - Faculty roles (`faculty_coordinator`, `faculty_advisor`): active same-college `college_admin`
      OR explicit `MANAGE_FACULTY_ROLES` delegation.
    - Student leadership roles (`club_head`, `senior_core`, `junior_core`, `custom`): active
      `faculty_coordinator` (`MANAGE_STUDENT_COORDS`).
    - Self-delegation is always blocked.
    """
    try:
        configure_mutation_timeouts(db)
        club = _lock_club_in_college(db, club_id, user)
        _, caps = get_effective_capabilities(db, club.id, club.college_id, user.id, user_role=user.role)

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

        is_admin = is_college_admin_for_college(user, club.college_id)
        needed = _role_management_capability(role_row.role)
        allowed = (needed in caps) or (is_admin and role_row.role in FACULTY_CLUB_ROLES)
        if not allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Missing required club capability: {needed.value}",
            )

        changes: dict[str, object] = {"club_id": str(club.id)}
        if body.custom_title is not None:
            role_row.custom_title = body.custom_title.strip() if body.custom_title else None
            changes["custom_title"] = role_row.custom_title
        if body.permissions_json is not None:
            if role_row.user_id == user.id:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Cannot modify your own delegated permissions.",
                )
            cleaned = validate_delegated_permissions(role_row.role, body.permissions_json)
            if "manage_faculty_roles" in cleaned and not is_admin:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Only a College Administrator can delegate manage_faculty_roles.",
                )
            role_row.permissions_json = cleaned
            changes["permissions_json"] = cleaned

        member = db.query(User).filter(User.id == role_row.user_id, User.college_id == club.college_id).one()
        write_audit(
            db,
            action="club.role_updated",
            entity_type="club_role",
            entity_id=role_row.id,
            actor_user_id=user.id,
            college_id=club.college_id,
            metadata=changes,
        )
        if body.permissions_json is not None:
            notify_user(
                db,
                user_id=member.id,
                college_id=club.college_id,
                category="club_role_update",
                title=f"Permissions updated: {club.name}",
                body=f"Your responsibilities for {club.name} ({role_row.role.replace('_', ' ')}) were updated.",
                data={"club_id": str(club.id), "role": role_row.role},
            )
        db.flush()
        response = _serialize_role(role_row, club_name=club.name, member=member)
        db.commit()
        return response
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.delete("/{club_id}/roles/{role_id}", response_model=ClubRoleOut)
async def remove_club_role(
    club_id: UUID,
    role_id: UUID,
    body: ClubRoleRemoveRequest | None = None,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Soft-remove an active club role, protect sole coordinator, and revoke dependent restricted forum access."""
    from app.api.forums import hub
    from app.models.stage4 import Forum, ForumMember

    try:
        configure_mutation_timeouts(db)
        club = _lock_club_in_college(db, club_id, user)
        _, caps = get_effective_capabilities(db, club.id, club.college_id, user.id, user_role=user.role)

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
        is_admin = is_college_admin_for_college(user, club.college_id)
        needed = _role_management_capability(role_row.role)
        allowed = is_self or (needed in caps) or (is_admin and role_row.role in FACULTY_CLUB_ROLES)
        if not allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Missing required club capability: {needed.value}",
            )

        if role_row.role == "faculty_coordinator":
            assert_not_sole_faculty_coordinator(db, club.id, club.college_id, role_row.user_id)

        role_row.removed_at = datetime.now(UTC)
        role_row.removed_by_user_id = user.id
        role_row.removal_reason = body.removal_reason.strip() if body and body.removal_reason else None
        sync_club_lifecycle_and_visibility(db, club, actor_user_id=user.id)

        # Revoke restricted club forum memberships dependent on the removed appointment.
        member = db.query(User).filter(User.id == role_row.user_id, User.college_id == club.college_id).one()
        remaining_roles = get_active_roles(db, club.id, club.college_id, member.id, user_role=member.role)
        revoke_types: list[str] = []
        if role_row.role in ("faculty_coordinator", "faculty_advisor") and not (
            remaining_roles & {"faculty_coordinator", "faculty_advisor"}
        ):
            revoke_types.append("faculty_coordinators")
            revoke_types.append("faculty_advisors")
        if role_row.role == "club_head" and "club_head" not in remaining_roles:
            revoke_types.append("student_coordinators")
            revoke_types.append("faculty_coordinators")
            from app.models.stage2 import ClubTeam, ClubTeamMember

            has_vertical = (
                db.query(ClubTeamMember.team_id)
                .join(ClubTeam, ClubTeam.id == ClubTeamMember.team_id)
                .filter(
                    ClubTeam.club_id == club.id,
                    ClubTeamMember.user_id == member.id,
                    ClubTeamMember.status == "accepted",
                )
                .first()
                is not None
            )
            if not has_vertical:
                revoke_types.append("organizing")

        removed_forum_ids: list[UUID] = []
        if revoke_types:
            forums = (
                db.query(Forum.id)
                .filter(
                    Forum.college_id == club.college_id,
                    Forum.club_id == club.id,
                    Forum.forum_type.in_(revoke_types),
                )
                .all()
            )
            for (fid,) in forums:
                deleted = (
                    db.query(ForumMember)
                    .filter(
                        ForumMember.college_id == club.college_id,
                        ForumMember.forum_id == fid,
                        ForumMember.user_id == member.id,
                    )
                    .delete()
                )
                if deleted:
                    removed_forum_ids.append(fid)
                    write_audit(
                        db,
                        action="forum.member_removed",
                        entity_type="forum",
                        entity_id=fid,
                        actor_user_id=user.id,
                        college_id=club.college_id,
                        metadata={
                            "removed_user_id": str(member.id),
                            "reason": "club_role_removed",
                            "removed_role": role_row.role,
                        },
                    )

        # If faculty lost their last faculty_coordinator appointment and is not college admin, revoke Administrator Forum.
        if (
            role_row.role == "faculty_coordinator"
            and member.role != "college_admin"
            and db.query(ClubRole.id)
            .filter(
                ClubRole.college_id == club.college_id,
                ClubRole.user_id == member.id,
                ClubRole.role == "faculty_coordinator",
                ClubRole.removed_at.is_(None),
            )
            .first()
            is None
        ):
            admin_forums = (
                db.query(Forum.id)
                .filter(
                    Forum.college_id == club.college_id,
                    Forum.club_id.is_(None),
                    Forum.forum_type == "college_faculty",
                )
                .all()
            )
            for (fid,) in admin_forums:
                deleted = (
                    db.query(ForumMember)
                    .filter(
                        ForumMember.college_id == club.college_id,
                        ForumMember.forum_id == fid,
                        ForumMember.user_id == member.id,
                    )
                    .delete()
                )
                if deleted:
                    removed_forum_ids.append(fid)
                    write_audit(
                        db,
                        action="forum.member_removed",
                        entity_type="forum",
                        entity_id=fid,
                        actor_user_id=user.id,
                        college_id=club.college_id,
                        metadata={"removed_user_id": str(member.id), "reason": "last_faculty_appointment_removed"},
                    )

        if not is_self:
            notify_user(
                db,
                user_id=member.id,
                college_id=club.college_id,
                category="club_role_revoked",
                title=f"Position ended: {club.name}",
                body=f"Your {role_row.role.replace('_', ' ')} appointment for {club.name} was revoked.",
                data={"club_id": str(club.id), "role": role_row.role, "status": "revoked"},
            )
        write_audit(
            db,
            action="club.role_removed",
            entity_type="club_role",
            entity_id=role_row.id,
            actor_user_id=user.id,
            college_id=club.college_id,
            metadata={
                "club_id": str(club.id),
                "role": role_row.role,
                "self_leave": is_self,
                "removed_forum_ids": [str(x) for x in removed_forum_ids],
            },
        )
        db.flush()
        # Revoke active event_scanners duties in this club if user has no remaining active club roles.
        if not remaining_roles:
            from app.models.stage3 import Event, EventScanner

            club_ev_ids = [
                eid
                for (eid,) in db.query(Event.id)
                .filter(Event.college_id == club.college_id, Event.club_id == club.id)
                .all()
            ]
            if club_ev_ids:
                db.query(EventScanner).filter(
                    EventScanner.college_id == club.college_id,
                    EventScanner.event_id.in_(club_ev_ids),
                    EventScanner.user_id == member.id,
                    EventScanner.revoked_at.is_(None),
                ).update({"revoked_at": datetime.now(UTC)}, synchronize_session=False)

        response = _serialize_role(role_row, club_name=club.name, member=member)
        _cid, _club_id, _mid, _uid = club.college_id, club.id, member.id, user.id
        db.commit()
        for fid in removed_forum_ids:
            await hub.disconnect_user(f"forum:{fid}", _mid)
        emit_sync(
            college_id=_cid,
            domains=("appointments", "responsibilities", "clubs", "forums", "events", "notifications"),
            user_ids=(_mid, _uid),
            club_id=_club_id,
        )
        return response
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.get("/handovers/incoming", response_model=list[ClubHandoverOut])
def list_incoming_handovers(
    user: User = Depends(require_faculty_or_admin),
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
    """List coordinator handover history for a club (advisor read-only and same-college admin allowed)."""
    if is_college_admin_for_college(user, user.college_id):
        club = db.query(Club).filter(Club.id == club_id, Club.college_id == user.college_id).first()
        if club is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Club not found")
    else:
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
    user: User = Depends(require_faculty_or_admin),
    db: Session = Depends(get_db),
):
    """Initiate a pending faculty coordinator handover to another active `faculty` or `college_admin` user."""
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
        if target.role not in ("faculty", "college_admin") or target.status != "active":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Handover target must be an active faculty or college administrator in your college.",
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
    user: User = Depends(require_faculty_or_admin),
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
    user: User = Depends(require_faculty_or_admin),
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
