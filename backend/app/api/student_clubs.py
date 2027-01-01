"""Workstream A: Student-facing club discovery, visits, follows, and membership applications.

Security & contract guarantees:
- All endpoints enforce live JWT/session auth + authoritative DB role/status/college checks.
- Client-supplied college IDs or user IDs are never accepted or trusted.
- Cross-college club/application lookups return 404 Not Found.
- Following (`club_follows`) is strictly separate from official membership (`club_roles`).
- Official membership requires an approved `club_applications` row (no open-join endpoint
  exists in the Stage 2A `0002_stage2_clubs` schema).
- Application answers are strictly validated against the club's current `application_form_json`
  and concurrent duplicate pending submissions resolve cleanly to 409 Conflict via the DB
  partial unique index `uq_club_applications_pending`.
- Unauthorized withdrawal or access to another student's application returns 404 Not Found.
"""

from __future__ import annotations

import math
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.api.deps import require_college_member, require_student
from app.core.database import (
    configure_mutation_timeouts,
    get_db,
    handle_pg_concurrency_error,
)
from app.models.stage1 import User
from app.models.stage2 import Club, ClubApplication, ClubFollow, ClubRole, ClubVisit
from app.schemas.stage2 import (
    ApplicationStatus,
    ClubApplicationCreateRequest,
    ClubApplicationOut,
    ClubDetailOut,
    ClubFollowOut,
    ClubRoleOut,
    ClubSummaryOut,
    ClubVisitOut,
    PageOut,
)
from app.services.audit import write_audit
from app.services.club_authz import (
    CLUB_ROLE_ALLOWED_USER_ROLES,
    get_club_in_college,
)

router = APIRouter(prefix="/clubs", tags=["clubs"])

_MAX_TEXT_ANSWER_LEN = 2000


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _is_role_compatible(club_role: str, user_role: str) -> bool:
    return user_role in CLUB_ROLE_ALLOWED_USER_ROLES.get(club_role, frozenset())


def _extract_field_options(field: dict[str, Any]) -> list[str] | None:
    raw_opts = field.get("options")
    if raw_opts is None:
        return None
    if not isinstance(raw_opts, list):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Club application form configuration is invalid; please contact the club.",
        )
    allowed: list[str] = []
    for opt in raw_opts:
        if isinstance(opt, str):
            allowed.append(opt)
        elif isinstance(opt, dict) and isinstance(opt.get("value"), str):
            allowed.append(opt["value"])
        else:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Club application form configuration is invalid; please contact the club.",
            )
    return allowed


def _validate_answers_against_form(
    form_json: Any,
    answers_json: dict[str, Any],
) -> dict[str, Any]:
    """Validate student-submitted answers against the club's current `application_form_json`."""
    if not isinstance(form_json, list):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Club application form configuration is invalid; please contact the club.",
        )

    field_map: dict[str, dict[str, Any]] = {}
    for entry in form_json:
        if not isinstance(entry, dict):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Club application form configuration is invalid; please contact the club.",
            )
        field_key = entry.get("id") or entry.get("key") or entry.get("name")
        if not isinstance(field_key, str) or not field_key.strip():
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Club application form configuration is invalid; please contact the club.",
            )
        field_key = field_key.strip()
        if field_key in field_map:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Club application form configuration is invalid; please contact the club.",
            )
        field_map[field_key] = entry

    unknown_keys = sorted(set(answers_json.keys()) - set(field_map.keys()))
    if unknown_keys:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=(
                "Application contains unknown or outdated form field(s): "
                + ", ".join(unknown_keys)
                + ". Refresh the club form and try again."
            ),
        )

    sanitized: dict[str, Any] = {}
    for key, field in field_map.items():
        label = field.get("label") if isinstance(field.get("label"), str) and field.get("label") else key
        required = bool(field.get("required", False))
        field_type = str(field.get("type", "text")).strip().lower()
        present = key in answers_json
        raw_val = answers_json.get(key)

        if raw_val is None or not present:
            if required:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Required field '{label}' is missing.",
                )
            continue

        if field_type in ("text", "textarea", "short_text", "long_text"):
            if not isinstance(raw_val, str):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Field '{label}' must be text.",
                )
            cleaned = raw_val.strip()
            if required and not cleaned:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Required field '{label}' cannot be empty.",
                )
            max_len = field.get("max_length")
            effective_max = (
                int(max_len)
                if isinstance(max_len, int) and 0 < max_len <= _MAX_TEXT_ANSWER_LEN
                else _MAX_TEXT_ANSWER_LEN
            )
            if len(cleaned) > effective_max:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Field '{label}' must be at most {effective_max} characters.",
                )
            sanitized[key] = cleaned
        elif field_type == "number":
            if (
                isinstance(raw_val, bool)
                or not isinstance(raw_val, (int, float))
                or not math.isfinite(raw_val)
            ):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Field '{label}' must be a valid finite number.",
                )
            sanitized[key] = raw_val
        elif field_type in ("boolean", "checkbox"):
            if not isinstance(raw_val, bool):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Field '{label}' must be true or false.",
                )
            if required and raw_val is not True:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Required field '{label}' must be checked.",
                )
            sanitized[key] = raw_val
        elif field_type in ("select", "single_select", "radio"):
            if not isinstance(raw_val, str) or not raw_val.strip():
                if required or not isinstance(raw_val, str):
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail=f"Field '{label}' must be a selected option.",
                    )
                continue
            allowed = _extract_field_options(field)
            if allowed is not None and raw_val not in allowed:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Field '{label}' has an invalid selection. Refresh the form and try again.",
                )
            sanitized[key] = raw_val
        elif field_type == "multi_select":
            if not isinstance(raw_val, list) or not all(isinstance(item, str) for item in raw_val):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Field '{label}' must be a list of selected options.",
                )
            if required and len(raw_val) == 0:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Select at least one option for '{label}'.",
                )
            allowed = _extract_field_options(field)
            if allowed is not None:
                invalid_items = [item for item in raw_val if item not in allowed]
                if invalid_items:
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail=f"Field '{label}' contains invalid option(s): {', '.join(invalid_items)}.",
                    )
            # Deduplicate while preserving order.
            sanitized[key] = list(dict.fromkeys(raw_val))
        else:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Club application form uses unsupported field type '{field_type}'.",
            )

    return sanitized


def _load_club_metrics(
    db: Session,
    *,
    college_id: UUID,
    user: User,
    club_ids: list[UUID],
) -> tuple[
    dict[UUID, int],
    dict[UUID, int],
    set[UUID],
    dict[UUID, list[str]],
    dict[UUID, datetime],
]:
    if not club_ids:
        return {}, {}, set(), {}, {}

    follower_counts = {
        row[0]: row[1]
        for row in db.query(ClubFollow.club_id, func.count(ClubFollow.user_id))
        .join(User, (User.id == ClubFollow.user_id) & (User.college_id == ClubFollow.college_id))
        .filter(
            ClubFollow.college_id == college_id,
            ClubFollow.club_id.in_(club_ids),
            User.status == "active",
        )
        .group_by(ClubFollow.club_id)
        .all()
    }

    member_counts = {
        row[0]: row[1]
        for row in db.query(ClubRole.club_id, func.count(func.distinct(ClubRole.user_id)))
        .join(User, (User.id == ClubRole.user_id) & (User.college_id == ClubRole.college_id))
        .filter(
            ClubRole.college_id == college_id,
            ClubRole.club_id.in_(club_ids),
            ClubRole.removed_at.is_(None),
            User.status == "active",
        )
        .group_by(ClubRole.club_id)
        .all()
    }

    followed_ids = {
        row[0]
        for row in db.query(ClubFollow.club_id)
        .filter(
            ClubFollow.college_id == college_id,
            ClubFollow.user_id == user.id,
            ClubFollow.club_id.in_(club_ids),
        )
        .all()
    }

    my_roles_map: dict[UUID, list[str]] = {cid: [] for cid in club_ids}
    role_rows = (
        db.query(ClubRole.club_id, ClubRole.role)
        .filter(
            ClubRole.college_id == college_id,
            ClubRole.user_id == user.id,
            ClubRole.club_id.in_(club_ids),
            ClubRole.removed_at.is_(None),
        )
        .order_by(ClubRole.created_at.asc())
        .all()
    )
    for cid, role_name in role_rows:
        if _is_role_compatible(role_name, user.role) and role_name not in my_roles_map[cid]:
            my_roles_map[cid].append(role_name)

    visit_map = {
        row[0]: row[1]
        for row in db.query(ClubVisit.club_id, ClubVisit.last_visited_at)
        .filter(
            ClubVisit.college_id == college_id,
            ClubVisit.user_id == user.id,
            ClubVisit.club_id.in_(club_ids),
        )
        .all()
    }

    return follower_counts, member_counts, followed_ids, my_roles_map, visit_map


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


@router.get("", response_model=PageOut[ClubSummaryOut])
def list_clubs(
    q: str = Query(default="", max_length=120),
    category: str | None = Query(default=None, max_length=64),
    following_only: bool = Query(default=False),
    member_only: bool = Query(default=False),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """List clubs in the caller's college, ordered by most recently visited first."""
    college_id = user.college_id
    assert college_id is not None

    visit_subq = (
        db.query(
            ClubVisit.club_id.label("club_id"),
            ClubVisit.last_visited_at.label("last_visited_at"),
        )
        .filter(ClubVisit.college_id == college_id, ClubVisit.user_id == user.id)
        .subquery()
    )

    query = (
        db.query(Club, visit_subq.c.last_visited_at)
        .outerjoin(visit_subq, visit_subq.c.club_id == Club.id)
        .filter(Club.college_id == college_id)
    )

    if not member_only:
        query = query.filter(Club.is_active.is_(True))

    search = q.strip()
    if search:
        pattern = f"%{_escape_like(search)}%"
        query = query.filter(
            or_(
                Club.name.ilike(pattern, escape="\\"),
                Club.short_tagline.ilike(pattern, escape="\\"),
                Club.category.ilike(pattern, escape="\\"),
                Club.slug.ilike(pattern, escape="\\"),
            )
        )

    if category and category.strip():
        query = query.filter(func.lower(Club.category) == category.strip().lower())

    if following_only:
        followed_subq = (
            db.query(ClubFollow.club_id)
            .filter(ClubFollow.college_id == college_id, ClubFollow.user_id == user.id)
            .subquery()
        )
        query = query.filter(Club.id.in_(db.query(followed_subq.c.club_id)))

    if member_only:
        allowed_club_roles = [
            cr for cr, allowed_users in CLUB_ROLE_ALLOWED_USER_ROLES.items() if user.role in allowed_users
        ]
        member_subq = (
            db.query(ClubRole.club_id)
            .filter(
                ClubRole.college_id == college_id,
                ClubRole.user_id == user.id,
                ClubRole.removed_at.is_(None),
                ClubRole.role.in_(allowed_club_roles),
            )
            .subquery()
        )
        query = query.filter(Club.id.in_(db.query(member_subq.c.club_id)))

    total = query.count()
    rows = (
        query.order_by(
            visit_subq.c.last_visited_at.desc().nulls_last(),
            Club.name.asc(),
            Club.id.asc(),
        )
        .offset(offset)
        .limit(limit)
        .all()
    )

    club_ids = [club.id for club, _ in rows]
    follower_counts, member_counts, followed_ids, my_roles_map, _ = _load_club_metrics(
        db,
        college_id=college_id,
        user=user,
        club_ids=club_ids,
    )

    items = [
        ClubSummaryOut(
            id=club.id,
            college_id=club.college_id,
            name=club.name,
            slug=club.slug,
            short_tagline=club.short_tagline,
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
            follower_count=follower_counts.get(club.id, 0),
            member_count=member_counts.get(club.id, 0),
            is_following=(club.id in followed_ids),
            my_roles=my_roles_map.get(club.id, []),  # type: ignore[arg-type]
            last_visited_at=last_visited_at,
        )
        for club, last_visited_at in rows
    ]
    return PageOut(items=items, total=total, limit=limit, offset=offset)


@router.get("/my/applications", response_model=PageOut[ClubApplicationOut])
def list_my_applications(
    status_filter: ApplicationStatus | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    """List only the authenticated student's own club membership applications."""
    college_id = user.college_id
    assert college_id is not None

    query = (
        db.query(ClubApplication, Club.name)
        .join(Club, (Club.id == ClubApplication.club_id) & (Club.college_id == ClubApplication.college_id))
        .filter(
            ClubApplication.college_id == college_id,
            ClubApplication.user_id == user.id,
        )
    )
    if status_filter is not None:
        query = query.filter(ClubApplication.status == status_filter)

    total = query.count()
    rows = (
        query.order_by(ClubApplication.created_at.desc(), ClubApplication.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )
    items = [_serialize_application(app_row, club_name=club_name, applicant=user) for app_row, club_name in rows]
    return PageOut(items=items, total=total, limit=limit, offset=offset)


@router.get("/my/memberships", response_model=list[ClubRoleOut])
def list_my_memberships(
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """List active, canonical-role-compatible club memberships/roles for the caller."""
    college_id = user.college_id
    assert college_id is not None

    rows = (
        db.query(ClubRole, Club.name)
        .join(Club, (Club.id == ClubRole.club_id) & (Club.college_id == ClubRole.college_id))
        .filter(
            ClubRole.college_id == college_id,
            ClubRole.user_id == user.id,
            ClubRole.removed_at.is_(None),
        )
        .order_by(ClubRole.created_at.desc(), ClubRole.id.desc())
        .all()
    )

    items: list[ClubRoleOut] = []
    for role_row, club_name in rows:
        if not _is_role_compatible(role_row.role, user.role):
            continue
        items.append(
            ClubRoleOut(
                id=role_row.id,
                college_id=role_row.college_id,
                club_id=role_row.club_id,
                club_name=club_name,
                user_id=role_row.user_id,
                user_name=user.name,
                user_email=user.email,
                user_role=user.role,
                role=role_row.role,  # type: ignore[arg-type]
                custom_title=role_row.custom_title,
                permissions_json=role_row.permissions_json or {},
                created_at=role_row.created_at,
                removed_at=role_row.removed_at,
                removal_reason=role_row.removal_reason,
            )
        )
    return items


@router.get("/{club_id}", response_model=ClubDetailOut)
def get_club_detail(
    club_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Fetch public discovery details for a single club within the caller's college."""
    club = get_club_in_college(db, club_id, user)
    follower_counts, member_counts, followed_ids, my_roles_map, visit_map = _load_club_metrics(
        db,
        college_id=club.college_id,
        user=user,
        club_ids=[club.id],
    )

    pending_app_id: UUID | None = None
    if user.role == "student":
        pending_app_id = (
            db.query(ClubApplication.id)
            .filter(
                ClubApplication.college_id == club.college_id,
                ClubApplication.club_id == club.id,
                ClubApplication.user_id == user.id,
                ClubApplication.status == "pending",
            )
            .scalar()
        )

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
        follower_count=follower_counts.get(club.id, 0),
        member_count=member_counts.get(club.id, 0),
        is_following=(club.id in followed_ids),
        my_roles=my_roles_map.get(club.id, []),  # type: ignore[arg-type]
        my_pending_application_id=pending_app_id,
        last_visited_at=visit_map.get(club.id),
        created_by_user_id=club.created_by_user_id,
        created_at=club.created_at,
        updated_at=club.updated_at,
    )


@router.post("/{club_id}/visit", response_model=ClubVisitOut)
def record_club_visit(
    club_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Upsert the caller's most recent visit timestamp for ticket-counter ordering."""
    club = get_club_in_college(db, club_id, user)
    target_club_id = club.id
    if not club.is_active:
        allowed_club_roles = [
            cr for cr, allowed_users in CLUB_ROLE_ALLOWED_USER_ROLES.items() if user.role in allowed_users
        ]
        existing_role = (
            db.query(ClubRole.id)
            .filter(
                ClubRole.college_id == club.college_id,
                ClubRole.club_id == target_club_id,
                ClubRole.user_id == user.id,
                ClubRole.removed_at.is_(None),
                ClubRole.role.in_(allowed_club_roles),
            )
            .first()
        )
        if existing_role is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This club is currently inactive and cannot record new visits.",
            )
    now = datetime.now(UTC)

    visit = (
        db.query(ClubVisit)
        .filter(
            ClubVisit.college_id == club.college_id,
            ClubVisit.club_id == target_club_id,
            ClubVisit.user_id == user.id,
        )
        .first()
    )
    if visit is not None:
        visit.last_visited_at = now
        response = ClubVisitOut(club_id=target_club_id, last_visited_at=now)
        db.commit()
        return response

    try:
        with db.begin_nested():
            visit = ClubVisit(
                user_id=user.id,
                club_id=target_club_id,
                college_id=club.college_id,
                last_visited_at=now,
            )
            db.add(visit)
            db.flush()
    except IntegrityError:
        visit = (
            db.query(ClubVisit)
            .filter(
                ClubVisit.college_id == club.college_id,
                ClubVisit.club_id == target_club_id,
                ClubVisit.user_id == user.id,
            )
            .one()
        )
        visit.last_visited_at = now

    response = ClubVisitOut(club_id=target_club_id, last_visited_at=now)
    db.commit()
    return response


@router.post("/{club_id}/follow", response_model=ClubFollowOut)
def follow_club(
    club_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Idempotently follow a club without ever granting official club membership."""
    club = get_club_in_college(db, club_id, user)
    target_club_id = club.id

    existing = (
        db.query(ClubFollow)
        .filter(
            ClubFollow.college_id == club.college_id,
            ClubFollow.club_id == target_club_id,
            ClubFollow.user_id == user.id,
        )
        .first()
    )
    if existing is not None:
        return ClubFollowOut(club_id=target_club_id, is_following=True)

    if not club.is_active:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This club is currently inactive and cannot be followed.",
        )

    created = False
    try:
        with db.begin_nested():
            db.add(
                ClubFollow(
                    club_id=target_club_id,
                    user_id=user.id,
                    college_id=club.college_id,
                )
            )
            db.flush()
            created = True
    except IntegrityError:
        created = False

    if created:
        write_audit(
            db,
            action="club.followed",
            entity_type="club",
            entity_id=target_club_id,
            actor_user_id=user.id,
            college_id=club.college_id,
        )
    response = ClubFollowOut(club_id=target_club_id, is_following=True)
    db.commit()
    return response


@router.delete("/{club_id}/follow", response_model=ClubFollowOut)
def unfollow_club(
    club_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Idempotently unfollow a club without affecting official club roles."""
    club = get_club_in_college(db, club_id, user)
    target_club_id = club.id

    existing = (
        db.query(ClubFollow)
        .filter(
            ClubFollow.college_id == club.college_id,
            ClubFollow.club_id == target_club_id,
            ClubFollow.user_id == user.id,
        )
        .first()
    )
    if existing is not None:
        db.delete(existing)
        write_audit(
            db,
            action="club.unfollowed",
            entity_type="club",
            entity_id=target_club_id,
            actor_user_id=user.id,
            college_id=club.college_id,
        )
        db.commit()

    return ClubFollowOut(club_id=target_club_id, is_following=False)


@router.post(
    "/{club_id}/join",
    response_model=ClubRoleOut,
    status_code=status.HTTP_201_CREATED,
)
def join_open_club(
    club_id: UUID,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    """Directly join an active club configured with `joining_mode='open'`.

    Follows the canonical lock order: `clubs` -> `club_applications` -> `club_roles`.
    """
    college_id = user.college_id
    assert college_id is not None

    try:
        configure_mutation_timeouts(db)
        club = (
            db.query(Club)
            .filter(Club.id == club_id, Club.college_id == college_id)
            .with_for_update()
            .first()
        )
        if club is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Club not found",
            )
        if not club.is_active:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This club is currently inactive and not accepting new members.",
            )
        if club.joining_mode != "open":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This club requires a membership application to join.",
            )

        # Lock any legacy pending applications before touching `club_roles` (canonical order).
        pending_apps = (
            db.query(ClubApplication)
            .filter(
                ClubApplication.college_id == club.college_id,
                ClubApplication.club_id == club.id,
                ClubApplication.user_id == user.id,
                ClubApplication.status == "pending",
            )
            .order_by(ClubApplication.id.asc())
            .with_for_update()
            .all()
        )

        existing_role = (
            db.query(ClubRole.id)
            .filter(
                ClubRole.college_id == club.college_id,
                ClubRole.club_id == club.id,
                ClubRole.user_id == user.id,
                ClubRole.role.in_(("member", "club_head", "senior_core", "junior_core", "custom")),
                ClubRole.removed_at.is_(None),
            )
            .with_for_update()
            .first()
        )
        if existing_role is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="You are already an active member of this club.",
            )

        now = datetime.now(UTC)
        for pending in pending_apps:
            pending.status = "withdrawn"
            pending.reviewed_at = now
            pending.review_note = "Automatically closed after direct open join."

        role_row = ClubRole(
            college_id=club.college_id,
            club_id=club.id,
            user_id=user.id,
            role="member",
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
                detail="You are already an active member of this club.",
            ) from None

        write_audit(
            db,
            action="club.joined_open",
            entity_type="club_role",
            entity_id=role_row.id,
            actor_user_id=user.id,
            college_id=club.college_id,
            metadata={
                "club_id": str(club.id),
                "closed_pending_applications": len(pending_apps),
            },
        )
        # Serialize BEFORE commit so SET LOCAL RLS GUCs remain active under FORCE RLS.
        response = ClubRoleOut(
            id=role_row.id,
            college_id=role_row.college_id,
            club_id=role_row.club_id,
            club_name=club.name,
            user_id=role_row.user_id,
            user_name=user.name,
            user_email=user.email,
            user_role=user.role,
            role=role_row.role,  # type: ignore[arg-type]
            custom_title=role_row.custom_title,
            permissions_json=role_row.permissions_json or {},
            created_at=role_row.created_at,
            removed_at=role_row.removed_at,
            removal_reason=role_row.removal_reason,
        )
        db.commit()
        return response
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.post(
    "/{club_id}/applications",
    response_model=ClubApplicationOut,
    status_code=status.HTTP_201_CREATED,
)
def submit_club_application(
    club_id: UUID,
    body: ClubApplicationCreateRequest,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    """Submit a membership application validated against the club's current form."""
    college_id = user.college_id
    assert college_id is not None

    try:
        configure_mutation_timeouts(db)
        club = (
            db.query(Club)
            .filter(Club.id == club_id, Club.college_id == college_id)
            .with_for_update()
            .first()
        )
        if club is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Club not found",
            )

        if not club.is_active:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This club is currently inactive and not accepting applications.",
            )

        if club.joining_mode == "open":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This club uses open joining. Use the Join action instead of submitting an application.",
            )

        existing_member_role = (
            db.query(ClubRole.id)
            .filter(
                ClubRole.college_id == club.college_id,
                ClubRole.club_id == club.id,
                ClubRole.user_id == user.id,
                ClubRole.role.in_(("member", "club_head", "senior_core", "junior_core", "custom")),
                ClubRole.removed_at.is_(None),
            )
            .first()
        )
        if existing_member_role is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="You are already an active member of this club.",
            )

        existing_pending = (
            db.query(ClubApplication.id)
            .filter(
                ClubApplication.college_id == club.college_id,
                ClubApplication.club_id == club.id,
                ClubApplication.user_id == user.id,
                ClubApplication.status == "pending",
            )
            .first()
        )
        if existing_pending is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="You already have a pending application for this club.",
            )

        sanitized_answers = _validate_answers_against_form(
            club.application_form_json or [],
            body.answers_json,
        )

        app_row = ClubApplication(
            college_id=club.college_id,
            club_id=club.id,
            user_id=user.id,
            answers_json=sanitized_answers,
            status="pending",
        )
        try:
            with db.begin_nested():
                db.add(app_row)
                db.flush()
        except IntegrityError:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="You already have a pending application for this club.",
            ) from None

        write_audit(
            db,
            action="club.application_submitted",
            entity_type="club_application",
            entity_id=app_row.id,
            actor_user_id=user.id,
            college_id=club.college_id,
            metadata={"club_id": str(club.id)},
        )
        # Serialize BEFORE commit: SET LOCAL RLS GUCs clear on commit, so post-commit db.refresh()
        # would fail under FORCE ROW LEVEL SECURITY for the restricted `campusline_app` role.
        response = _serialize_application(app_row, club_name=club.name, applicant=user)
        db.commit()
        return response
    except OperationalError as exc:
        handle_pg_concurrency_error(db, exc)
        raise


@router.delete("/{club_id}/applications/{app_id}", response_model=ClubApplicationOut)
def withdraw_club_application(
    club_id: UUID,
    app_id: UUID,
    user: User = Depends(require_student),
    db: Session = Depends(get_db),
):
    """Withdraw the caller's own pending club application (non-owners receive 404)."""
    club = get_club_in_college(db, club_id, user)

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
    if app_row is None or app_row.user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Application not found",
        )
    if app_row.status != "pending":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Only pending applications can be withdrawn (current status: {app_row.status}).",
        )

    app_row.status = "withdrawn"
    write_audit(
        db,
        action="club.application_withdrawn",
        entity_type="club_application",
        entity_id=app_row.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"club_id": str(club.id)},
    )
    db.flush()
    # Serialize BEFORE commit so SET LOCAL RLS GUCs remain active.
    response = _serialize_application(app_row, club_name=club.name, applicant=user)
    db.commit()
    return response
