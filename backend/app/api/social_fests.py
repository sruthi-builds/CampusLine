"""Stage 4 API: extended profiles, teammate finder, calendar feed, and college fests/passes."""

from __future__ import annotations

import csv
import io
import uuid
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import (
    require_college_admin,
    require_college_member,
    require_faculty_or_admin,
    require_student,
)
from app.core.config import get_settings
from app.core.database import get_db
from app.models.stage1 import User
from app.models.stage2 import Club
from app.models.stage3 import Event, EventRegistration
from app.models.stage4 import (
    AdminCalendarEntry,
    ExtendedProfile,
    Fest,
    FestCoordinator,
    FestPass,
    FestPassPurchase,
    FestSubEvent,
    PersonalCalendarEntry,
    TeammatePost,
    TeammateRequest,
)
from app.services.audit import write_audit
from app.services.content_moderation import moderate_str, moderate_str_list
from app.services.qr_signing import sign_fest_pass_payload, verify_fest_pass_payload
from app.services.razorpay_service import (
    RazorpayProviderError,
    create_razorpay_order,
    create_razorpay_refund,
    fetch_razorpay_payment_refunds,
)

router = APIRouter(tags=["social-fests-profile"])


class ProfileUpdateRequest(BaseModel):
    headline: str = Field(default="", max_length=160)
    bio: str = Field(default="", max_length=2000)
    skills: list[str] = Field(default_factory=list, max_length=30)
    certifications: list[str] = Field(default_factory=list, max_length=30)
    experience: list[str] = Field(default_factory=list, max_length=30)
    internships: list[str] = Field(default_factory=list, max_length=30)


class TeammatePostCreateRequest(BaseModel):
    event_id: UUID | None = None
    title: str = Field(min_length=2, max_length=140)
    looking_for: str = Field(min_length=2, max_length=240)
    skills: list[str] = Field(default_factory=list, max_length=20)
    max_team_size: int | None = Field(default=None, ge=2, le=20)


class TeammateRequestCreate(BaseModel):
    note: str = Field(default="", max_length=300)


class TeammateRequestDecision(BaseModel):
    decision: str = Field(pattern="^(accepted|declined)$")


class FestCreateRequest(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    description: str = Field(default="", max_length=2000)
    start_at: datetime
    end_at: datetime
    reg_close_at: datetime | None = None
    od_per_day: bool = True
    max_sub_events_per_club: int | None = Field(default=None, ge=1, le=50)
    is_paid: bool = False
    pass_price_paise: int = Field(default=0, ge=0)
    pass_capacity: int = Field(default=500, ge=1, le=50000)
    is_published: bool = True


class FestUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=160)
    description: str | None = Field(default=None, max_length=2000)
    start_at: datetime | None = None
    end_at: datetime | None = None
    reg_close_at: datetime | None = None
    clear_reg_close_at: bool = False
    od_per_day: bool | None = None
    is_published: bool | None = None


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


class FestCoordinatorAssignRequest(BaseModel):
    user_id: UUID


class FestPassCreateRequest(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    pass_type: str = Field(default="common", pattern="^(common|tier|choose_n)$")
    tier: str | None = Field(default=None, max_length=32)
    max_choices: int | None = Field(default=None, ge=1, le=50)
    price_paise: int = Field(default=0, ge=0)
    capacity: int = Field(default=200, ge=1, le=50000)


class FestPassPurchaseRequest(BaseModel):
    selected_event_ids: list[UUID] = Field(default_factory=list)
    idempotency_key: str | None = Field(default=None, max_length=120)


class FestPassScanRequest(BaseModel):
    qr_payload: str = Field(min_length=8, max_length=512)


# --- LinkedIn-inspired Profile ---
@router.get("/profile/me")
def get_my_profile(user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    ext = db.query(ExtendedProfile).filter(ExtendedProfile.user_id == user.id, ExtendedProfile.college_id == user.college_id).first()
    events_attended = db.query(func.count(EventRegistration.id)).filter(
        EventRegistration.college_id == user.college_id,
        EventRegistration.user_id == user.id,
        EventRegistration.status == "confirmed",
    ).scalar() or 0
    from app.models.stage1 import College, CollegeAdminAppointment, IDVerification
    from app.models.stage2 import ClubRole, ClubTeam, ClubTeamMember
    from app.services.club_authz import get_effective_capabilities

    id_photo_locked = bool(
        db.query(IDVerification.id)
        .filter(
            IDVerification.user_id == user.id,
            IDVerification.status.in_(("approved", "pending")),
        )
        .first()
        is not None
    )
    college = db.query(College).filter(College.id == user.college_id).first() if user.college_id else None
    admin_appts = (
        db.query(CollegeAdminAppointment)
        .filter(
            CollegeAdminAppointment.college_id == user.college_id,
            CollegeAdminAppointment.user_id == user.id,
            CollegeAdminAppointment.status.in_(("active", "pending")),
        )
        .all()
    )
    historical_admin_appts = (
        db.query(CollegeAdminAppointment)
        .filter(
            CollegeAdminAppointment.college_id == user.college_id,
            CollegeAdminAppointment.user_id == user.id,
            CollegeAdminAppointment.status.in_(("revoked", "declined")),
        )
        .order_by(CollegeAdminAppointment.created_at.desc())
        .all()
    )
    role_rows = (
        db.query(ClubRole, Club.name)
        .join(Club, Club.id == ClubRole.club_id)
        .filter(
            ClubRole.college_id == user.college_id,
            ClubRole.user_id == user.id,
            ClubRole.removed_at.is_(None),
        )
        .all()
    )
    hist_role_rows = (
        db.query(ClubRole, Club.name)
        .join(Club, Club.id == ClubRole.club_id)
        .filter(
            ClubRole.college_id == user.college_id,
            ClubRole.user_id == user.id,
            ClubRole.removed_at.is_not(None),
        )
        .order_by(ClubRole.removed_at.desc())
        .all()
    )
    club_positions = []
    effective_perms_by_club: dict[str, list[str]] = {}
    for rr, cname in role_rows:
        _, caps = get_effective_capabilities(db, rr.club_id, rr.college_id, user.id, user_role=user.role)
        cap_list = sorted(c.value for c in caps)
        effective_perms_by_club[str(rr.club_id)] = cap_list
        club_positions.append(
            {
                "club_id": str(rr.club_id),
                "club_name": cname,
                "role": rr.role,
                "custom_title": rr.custom_title,
                "permissions": cap_list,
                "delegated_permissions": sorted(k for k, v in (rr.permissions_json or {}).items() if v is True),
                "appointed_at": rr.created_at.isoformat(),
            }
        )
    historical_club_positions = [
        {
            "club_id": str(rr.club_id),
            "club_name": cname,
            "role": rr.role,
            "custom_title": rr.custom_title,
            "created_at": rr.created_at.isoformat(),
            "removed_at": rr.removed_at.isoformat() if rr.removed_at else None,
            "removal_reason": rr.removal_reason,
        }
        for rr, cname in hist_role_rows
    ]
    vert_rows = (
        db.query(ClubTeamMember, ClubTeam, Club.name)
        .join(ClubTeam, ClubTeam.id == ClubTeamMember.team_id)
        .join(Club, Club.id == ClubTeam.club_id)
        .filter(
            ClubTeamMember.college_id == user.college_id,
            ClubTeamMember.user_id == user.id,
            ClubTeamMember.status == "accepted",
        )
        .all()
    )
    hist_vert_rows = (
        db.query(ClubTeamMember, ClubTeam, Club.name)
        .join(ClubTeam, ClubTeam.id == ClubTeamMember.team_id)
        .join(Club, Club.id == ClubTeam.club_id)
        .filter(
            ClubTeamMember.college_id == user.college_id,
            ClubTeamMember.user_id == user.id,
            ClubTeamMember.status.in_(("removed", "declined")),
        )
        .order_by(ClubTeamMember.responded_at.desc())
        .all()
    )
    vertical_memberships = [
        {
            "vertical_id": str(vt.id),
            "vertical_name": vt.name,
            "club_id": str(vt.club_id),
            "club_name": cname,
            "position": vm.position,
            "permissions": vm.permissions_json or {},
        }
        for vm, vt, cname in vert_rows
    ]
    historical_vertical_memberships = [
        {
            "vertical_id": str(vt.id),
            "vertical_name": vt.name,
            "club_id": str(vt.club_id),
            "club_name": cname,
            "position": vm.position,
            "status": vm.status,
            "ended_at": vm.responded_at.isoformat() if vm.responded_at else None,
        }
        for vm, vt, cname in hist_vert_rows
    ]
    return {
        "user_id": str(user.id),
        "name": user.name,
        "email": user.email,
        "role": user.role,
        "primary_role": user.role,
        "college": {
            "id": str(college.id),
            "name": college.name,
            "slug": college.slug,
        } if college else None,
        "active_appointments": [
            {
                "id": str(a.id),
                "position": a.position,
                "status": a.status,
                "permissions": a.permissions_json or {},
            }
            for a in admin_appts
        ],
        "historical_appointments": [
            {
                "id": str(a.id),
                "position": a.position,
                "status": a.status,
                "revoked_at": a.revoked_at.isoformat() if a.revoked_at else None,
                "reason": a.reason,
            }
            for a in historical_admin_appts
        ],
        "club_positions": club_positions,
        "historical_club_positions": historical_club_positions,
        "vertical_memberships": vertical_memberships,
        "historical_vertical_memberships": historical_vertical_memberships,
        "effective_permissions": effective_perms_by_club,
        "headline": ext.headline if ext else "",
        "bio": ext.bio if ext else "",
        "skills": ext.skills_json if ext else [],
        "certifications": ext.certifications_json if ext else [],
        "experience": ext.experience_json if ext else [],
        "internships": [] if user.role == "college_admin" else (ext.internships_json if ext else []),
        "has_avatar": user.avatar_file_id is not None,
        "id_photo_locked": id_photo_locked,
        "can_replace_avatar": True,
        "events_participated": events_attended,
    }


@router.put("/profile/me")
def update_my_profile(body: ProfileUpdateRequest, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    ext = db.query(ExtendedProfile).filter(ExtendedProfile.user_id == user.id, ExtendedProfile.college_id == user.college_id).first()
    if ext is None:
        ext = ExtendedProfile(user_id=user.id, college_id=user.college_id)
        db.add(ext)
    ext.headline = moderate_str(body.headline.strip())
    ext.bio = moderate_str(body.bio.strip())
    ext.skills_json = moderate_str_list([s.strip() for s in body.skills if s.strip()])
    ext.certifications_json = moderate_str_list([s.strip() for s in body.certifications if s.strip()])
    ext.experience_json = moderate_str_list([s.strip() for s in body.experience if s.strip()])
    if user.role != "college_admin":
        ext.internships_json = moderate_str_list([s.strip() for s in body.internships if s.strip()])
    db.commit()
    return {"updated": True}


# --- Flexible College Administrator Personal Calendar (separate from published events/fests) ---
class AdminCalendarEntryCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=2000)
    location: str | None = Field(default=None, max_length=200)
    category: str = Field(default="general", min_length=1, max_length=48)
    start_at: datetime
    end_at: datetime


class AdminCalendarEntryUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    location: str | None = Field(default=None, max_length=200)
    category: str | None = Field(default=None, min_length=1, max_length=48)
    start_at: datetime | None = None
    end_at: datetime | None = None


def _serialize_admin_cal(entry: AdminCalendarEntry) -> dict:
    return {
        "id": str(entry.id),
        "title": entry.title,
        "description": entry.description,
        "location": entry.location or "",
        "venue": entry.location or "",
        "category": entry.category,
        "start_at": entry.start_at.isoformat(),
        "end_at": entry.end_at.isoformat(),
        "item_type": "admin_entry",
        "club_name": entry.category.title(),
        "od_eligible": False,
        "reg_close_at": None,
        "created_at": entry.created_at.isoformat(),
        "updated_at": entry.updated_at.isoformat(),
    }


@router.get("/admin/calendar")
def list_admin_calendar_entries(
    user: User = Depends(require_college_admin),
    db: Session = Depends(get_db),
):
    """List personal general-purpose calendar entries for the authenticated College Administrator."""
    rows = (
        db.query(AdminCalendarEntry)
        .filter(
            AdminCalendarEntry.college_id == user.college_id,
            AdminCalendarEntry.owner_user_id == user.id,
        )
        .order_by(AdminCalendarEntry.start_at.asc())
        .all()
    )
    return [_serialize_admin_cal(r) for r in rows]


@router.post("/admin/calendar", status_code=status.HTTP_201_CREATED)
def create_admin_calendar_entry(
    body: AdminCalendarEntryCreate,
    user: User = Depends(require_college_admin),
    db: Session = Depends(get_db),
):
    """Create a general-purpose College Administrator calendar entry (NEVER publishes a student event)."""
    assert user.college_id is not None
    if body.end_at < body.start_at:
        raise HTTPException(status_code=422, detail="End time must be on or after start time.")
    entry = AdminCalendarEntry(
        college_id=user.college_id,
        owner_user_id=user.id,
        title=moderate_str(body.title.strip()),
        description=moderate_str(body.description.strip()),
        location=moderate_str(body.location.strip()) if body.location and body.location.strip() else None,
        category=body.category.strip().lower() or "general",
        start_at=body.start_at,
        end_at=body.end_at,
    )
    db.add(entry)
    db.flush()
    write_audit(
        db,
        action="admin_calendar.created",
        entity_type="admin_calendar_entry",
        entity_id=entry.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"category": entry.category},
    )
    out = _serialize_admin_cal(entry)
    db.commit()
    return out


@router.patch("/admin/calendar/{entry_id}")
def update_admin_calendar_entry(
    entry_id: UUID,
    body: AdminCalendarEntryUpdate,
    user: User = Depends(require_college_admin),
    db: Session = Depends(get_db),
):
    entry = (
        db.query(AdminCalendarEntry)
        .filter(
            AdminCalendarEntry.id == entry_id,
            AdminCalendarEntry.college_id == user.college_id,
            AdminCalendarEntry.owner_user_id == user.id,
        )
        .first()
    )
    if entry is None:
        raise HTTPException(status_code=404, detail="Calendar entry not found.")
    if body.title is not None:
        entry.title = moderate_str(body.title.strip())
    if body.description is not None:
        entry.description = moderate_str(body.description.strip())
    if body.location is not None:
        entry.location = moderate_str(body.location.strip()) or None
    if body.category is not None:
        entry.category = body.category.strip().lower() or "general"
    if body.start_at is not None:
        entry.start_at = body.start_at
    if body.end_at is not None:
        entry.end_at = body.end_at
    if entry.end_at < entry.start_at:
        raise HTTPException(status_code=422, detail="End time must be on or after start time.")
    write_audit(
        db,
        action="admin_calendar.updated",
        entity_type="admin_calendar_entry",
        entity_id=entry.id,
        actor_user_id=user.id,
        college_id=user.college_id,
    )
    out = _serialize_admin_cal(entry)
    db.commit()
    return out


@router.delete("/admin/calendar/{entry_id}")
def delete_admin_calendar_entry(
    entry_id: UUID,
    user: User = Depends(require_college_admin),
    db: Session = Depends(get_db),
):
    entry = (
        db.query(AdminCalendarEntry)
        .filter(
            AdminCalendarEntry.id == entry_id,
            AdminCalendarEntry.college_id == user.college_id,
            AdminCalendarEntry.owner_user_id == user.id,
        )
        .first()
    )
    if entry is None:
        raise HTTPException(status_code=404, detail="Calendar entry not found.")
    db.delete(entry)
    write_audit(
        db,
        action="admin_calendar.deleted",
        entity_type="admin_calendar_entry",
        entity_id=entry_id,
        actor_user_id=user.id,
        college_id=user.college_id,
    )
    db.commit()
    return {"deleted": True, "id": str(entry_id)}


# --- Personal Calendar Entries (strictly owner-only for any authenticated college member) ---
class PersonalCalendarEntryCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=2000)
    location: str | None = Field(default=None, max_length=200)
    category: str = Field(default="personal", min_length=1, max_length=48)
    start_at: datetime
    end_at: datetime


class PersonalCalendarEntryUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    location: str | None = Field(default=None, max_length=200)
    category: str | None = Field(default=None, min_length=1, max_length=48)
    start_at: datetime | None = None
    end_at: datetime | None = None


def _serialize_personal_cal(entry: PersonalCalendarEntry) -> dict:
    return {
        "id": str(entry.id),
        "title": entry.title,
        "description": entry.description,
        "location": entry.location or "",
        "venue": entry.location or "",
        "category": entry.category,
        "start_at": entry.start_at.isoformat(),
        "end_at": entry.end_at.isoformat(),
        "item_type": "personal_entry",
        "club_name": entry.category.title(),
        "od_eligible": False,
        "reg_close_at": None,
        "created_at": entry.created_at.isoformat(),
        "updated_at": entry.updated_at.isoformat(),
    }


@router.get("/calendar/personal")
def list_personal_calendar_entries(
    start_at: datetime | None = Query(default=None),
    end_at: datetime | None = Query(default=None),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """List personal calendar entries owned exclusively by the authenticated user."""
    assert user.college_id is not None
    q = db.query(PersonalCalendarEntry).filter(
        PersonalCalendarEntry.college_id == user.college_id,
        PersonalCalendarEntry.owner_user_id == user.id,
    )
    if start_at is not None:
        q = q.filter(PersonalCalendarEntry.end_at >= _to_utc(start_at))
    if end_at is not None:
        q = q.filter(PersonalCalendarEntry.start_at <= _to_utc(end_at))
    rows = q.order_by(PersonalCalendarEntry.start_at.asc()).all()
    return [_serialize_personal_cal(r) for r in rows]


@router.post("/calendar/personal", status_code=status.HTTP_201_CREATED)
def create_personal_calendar_entry(
    body: PersonalCalendarEntryCreate,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Create a personal calendar entry owned by the authenticated user (never visible to others)."""
    assert user.college_id is not None
    s_utc = _to_utc(body.start_at)
    e_utc = _to_utc(body.end_at)
    if e_utc < s_utc:
        raise HTTPException(status_code=422, detail="End time must be on or after start time.")
    entry = PersonalCalendarEntry(
        college_id=user.college_id,
        owner_user_id=user.id,
        title=moderate_str(body.title.strip()),
        description=moderate_str(body.description.strip()),
        location=moderate_str(body.location.strip()) if body.location and body.location.strip() else None,
        category=body.category.strip().lower() or "personal",
        start_at=s_utc,
        end_at=e_utc,
    )
    db.add(entry)
    db.flush()
    out = _serialize_personal_cal(entry)
    db.commit()
    return out


@router.patch("/calendar/personal/{entry_id}")
def update_personal_calendar_entry(
    entry_id: UUID,
    body: PersonalCalendarEntryUpdate,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Edit the caller's own personal calendar entry only."""
    assert user.college_id is not None
    entry = (
        db.query(PersonalCalendarEntry)
        .filter(
            PersonalCalendarEntry.id == entry_id,
            PersonalCalendarEntry.college_id == user.college_id,
            PersonalCalendarEntry.owner_user_id == user.id,
        )
        .first()
    )
    if entry is None:
        raise HTTPException(status_code=404, detail="Personal calendar entry not found.")
    if body.title is not None:
        entry.title = moderate_str(body.title.strip())
    if body.description is not None:
        entry.description = moderate_str(body.description.strip())
    if body.location is not None:
        entry.location = moderate_str(body.location.strip()) or None
    if body.category is not None:
        entry.category = body.category.strip().lower() or "personal"
    if body.start_at is not None:
        entry.start_at = _to_utc(body.start_at)
    if body.end_at is not None:
        entry.end_at = _to_utc(body.end_at)
    if _to_utc(entry.end_at) < _to_utc(entry.start_at):
        raise HTTPException(status_code=422, detail="End time must be on or after start time.")
    out = _serialize_personal_cal(entry)
    db.commit()
    return out


@router.delete("/calendar/personal/{entry_id}")
def delete_personal_calendar_entry(
    entry_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Delete the caller's own personal calendar entry only."""
    assert user.college_id is not None
    entry = (
        db.query(PersonalCalendarEntry)
        .filter(
            PersonalCalendarEntry.id == entry_id,
            PersonalCalendarEntry.college_id == user.college_id,
            PersonalCalendarEntry.owner_user_id == user.id,
        )
        .first()
    )
    if entry is None:
        raise HTTPException(status_code=404, detail="Personal calendar entry not found.")
    db.delete(entry)
    db.commit()
    return {"deleted": True, "id": str(entry_id)}


# --- Calendar Feed ---
@router.get("/calendar")
def get_calendar_events(
    scope: str = Query(default="college", pattern="^(personal|bookmarked|college|fests|responsibilities)$"),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    from app.models.stage2 import ClubRole

    if scope == "fests":
        fq = db.query(Fest).filter(Fest.college_id == user.college_id)
        if user.role not in ("faculty", "college_admin"):
            fq = fq.filter(Fest.is_published.is_(True))
        fests = (
            fq.order_by(Fest.start_at.asc())
            .limit(100)
            .all()
        )
        return [
            {
                "id": str(f.id),
                "title": f.name,
                "club_name": "College Fest",
                "venue": "Campus-wide",
                "start_at": f.start_at.isoformat(),
                "end_at": f.end_at.isoformat(),
                "od_eligible": f.od_per_day,
                "item_type": "fest",
                "reg_close_at": f.reg_close_at.isoformat() if f.reg_close_at else None,
            }
            for f in fests
        ]

    q = (
        db.query(Event, Club.name)
        .join(Club, (Club.id == Event.club_id) & (Club.college_id == Event.college_id))
        .filter(Event.college_id == user.college_id, Event.is_cancelled.is_(False))
    )
    if scope == "responsibilities":
        managed_clubs = [
            r[0]
            for r in db.query(ClubRole.club_id)
            .filter(
                ClubRole.college_id == user.college_id,
                ClubRole.user_id == user.id,
                ClubRole.removed_at.is_(None),
                ClubRole.role.in_(("faculty_coordinator", "faculty_advisor", "club_head", "senior_core", "junior_core", "custom")),
            )
            .all()
        ]
        if not managed_clubs:
            return []
        q = q.filter(Event.club_id.in_(managed_clubs))
    else:
        q = q.filter(Event.is_published.is_(True))
        if scope == "personal":
            if user.role != "student":
                # Faculty cannot register as students; show their club responsibilities when requesting personal.
                managed_clubs = [
                    r[0]
                    for r in db.query(ClubRole.club_id)
                    .filter(
                        ClubRole.college_id == user.college_id,
                        ClubRole.user_id == user.id,
                        ClubRole.removed_at.is_(None),
                        ClubRole.role.in_(("faculty_coordinator", "faculty_advisor")),
                    )
                    .all()
                ]
                q = q.filter(Event.club_id.in_(managed_clubs)) if managed_clubs else q.filter(Event.id.is_(None))
            else:
                reg_ids = db.query(EventRegistration.event_id).filter(
                    EventRegistration.college_id == user.college_id,
                    EventRegistration.user_id == user.id,
                    EventRegistration.status.in_(("confirmed", "waitlist_offered", "pending_payment")),
                )
                q = q.filter(Event.id.in_(reg_ids))
        elif scope == "bookmarked":
            from app.models.stage3 import EventBookmark

            bm_ids = db.query(EventBookmark.event_id).filter(
                EventBookmark.college_id == user.college_id,
                EventBookmark.user_id == user.id,
            )
            q = q.filter(Event.id.in_(bm_ids))

    rows = q.order_by(Event.start_at.asc()).limit(200).all()
    items = [
        {
            "id": str(ev.id),
            "title": ev.title,
            "club_name": cname,
            "venue": ev.venue,
            "start_at": ev.start_at.isoformat(),
            "end_at": ev.end_at.isoformat(),
            "od_eligible": ev.od_eligible,
            "item_type": "responsibility" if scope == "responsibilities" else "event",
            "reg_close_at": ev.reg_close_at.isoformat() if ev.reg_close_at else None,
        }
        for ev, cname in rows
    ]
    if scope == "personal":
        personal_rows = (
            db.query(PersonalCalendarEntry)
            .filter(
                PersonalCalendarEntry.college_id == user.college_id,
                PersonalCalendarEntry.owner_user_id == user.id,
            )
            .order_by(PersonalCalendarEntry.start_at.asc())
            .all()
        )
        items.extend(_serialize_personal_cal(p) for p in personal_rows)
        items.sort(key=lambda x: x["start_at"])
    if scope == "college":
        fests = (
            db.query(Fest)
            .filter(Fest.college_id == user.college_id)
            .order_by(Fest.start_at.asc())
            .limit(50)
            .all()
        )
        items.extend(
            {
                "id": str(f.id),
                "title": f.name,
                "club_name": "College Fest",
                "venue": "Campus-wide",
                "start_at": f.start_at.isoformat(),
                "end_at": f.end_at.isoformat(),
                "od_eligible": f.od_per_day,
                "item_type": "fest",
                "reg_close_at": f.reg_close_at.isoformat() if f.reg_close_at else None,
            }
            for f in fests
        )
        items.sort(key=lambda x: x["start_at"])
    return items


# --- Teammate Finder ---
@router.get("/teammates")
def list_teammate_posts(user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    rows = (
        db.query(TeammatePost, User.name)
        .join(User, User.id == TeammatePost.user_id)
        .filter(TeammatePost.college_id == user.college_id, TeammatePost.is_open.is_(True))
        .order_by(TeammatePost.created_at.desc())
        .all()
    )
    return [
        {
            "id": str(p.id),
            "user_id": str(p.user_id),
            "author_name": n,
            "title": p.title,
            "looking_for": p.looking_for,
            "skills": p.skills_json or [],
            "max_team_size": p.max_team_size,
            "event_id": str(p.event_id) if p.event_id else None,
        }
        for p, n in rows
    ]


@router.post("/teammates", status_code=status.HTTP_201_CREATED)
def create_teammate_post(body: TeammatePostCreateRequest, user: User = Depends(require_student), db: Session = Depends(get_db)):
    p = TeammatePost(
        college_id=user.college_id,
        user_id=user.id,
        event_id=body.event_id,
        title=moderate_str(body.title.strip()),
        looking_for=moderate_str(body.looking_for.strip()),
        skills_json=[s.strip() for s in body.skills if s.strip()],
        max_team_size=body.max_team_size,
    )
    db.add(p)
    db.flush()
    out = {"id": str(p.id), "title": p.title}
    db.commit()
    return out


@router.get("/teammates/requests")
def list_my_teammate_requests(user: User = Depends(require_student), db: Session = Depends(get_db)):
    incoming_rows = (
        db.query(TeammateRequest, TeammatePost.title, User.name)
        .join(TeammatePost, TeammatePost.id == TeammateRequest.post_id)
        .join(User, User.id == TeammateRequest.requester_user_id)
        .filter(
            TeammateRequest.college_id == user.college_id,
            TeammatePost.user_id == user.id,
        )
        .order_by(TeammateRequest.created_at.desc())
        .all()
    )
    outgoing_rows = (
        db.query(TeammateRequest, TeammatePost.title, User.name)
        .join(TeammatePost, TeammatePost.id == TeammateRequest.post_id)
        .join(User, User.id == TeammatePost.user_id)
        .filter(
            TeammateRequest.college_id == user.college_id,
            TeammateRequest.requester_user_id == user.id,
        )
        .order_by(TeammateRequest.created_at.desc())
        .all()
    )
    return {
        "incoming": [
            {
                "id": str(r.id),
                "post_id": str(r.post_id),
                "post_title": ptitle,
                "requester_user_id": str(r.requester_user_id),
                "requester_name": rname,
                "note": r.note,
                "status": r.status,
            }
            for r, ptitle, rname in incoming_rows
        ],
        "outgoing": [
            {
                "id": str(r.id),
                "post_id": str(r.post_id),
                "post_title": ptitle,
                "owner_name": oname,
                "note": r.note,
                "status": r.status,
            }
            for r, ptitle, oname in outgoing_rows
        ],
    }


@router.post("/teammates/{post_id}/requests", status_code=status.HTTP_201_CREATED)
def send_teammate_request(post_id: UUID, body: TeammateRequestCreate, user: User = Depends(require_student), db: Session = Depends(get_db)):
    post = db.query(TeammatePost).filter(TeammatePost.id == post_id, TeammatePost.college_id == user.college_id).first()
    if post is None:
        raise HTTPException(status_code=404, detail="Teammate post not found")
    if post.user_id == user.id:
        raise HTTPException(status_code=409, detail="Cannot request your own post.")
    req = TeammateRequest(college_id=user.college_id, post_id=post.id, requester_user_id=user.id, note=moderate_str(body.note.strip()))
    try:
        with db.begin_nested():
            db.add(req)
            db.flush()
    except IntegrityError:
        raise HTTPException(status_code=409, detail="Request already sent.") from None
    out = {"id": str(req.id), "status": req.status}
    db.commit()
    return out


@router.post("/teammates/requests/{request_id}/decision")
def decide_teammate_request(request_id: UUID, body: TeammateRequestDecision, user: User = Depends(require_student), db: Session = Depends(get_db)):
    req = db.query(TeammateRequest).filter(TeammateRequest.id == request_id, TeammateRequest.college_id == user.college_id).with_for_update().first()
    if req is None:
        raise HTTPException(status_code=404, detail="Request not found")
    post = db.query(TeammatePost).filter(TeammatePost.id == req.post_id).one()
    if post.user_id != user.id:
        raise HTTPException(status_code=403, detail="Only the post owner can accept or decline.")
    req.status = body.decision
    db.commit()
    return {"id": str(request_id), "status": req.status}


@router.patch("/teammates/{post_id}/close")
def close_teammate_post(post_id: UUID, user: User = Depends(require_student), db: Session = Depends(get_db)):
    post = db.query(TeammatePost).filter(TeammatePost.id == post_id, TeammatePost.college_id == user.college_id).first()
    if post is None:
        raise HTTPException(status_code=404, detail="Teammate post not found")
    if post.user_id != user.id:
        raise HTTPException(status_code=403, detail="Only the post owner can close this listing.")
    post.is_open = False
    db.commit()
    return {"id": str(post_id), "is_open": False}


# --- Fests & Passes (with Time-Clash Warnings) ---
@router.get("/fests")
def list_fests(
    include_completed: bool = Query(default=False),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    now = datetime.now(UTC)
    fq = db.query(Fest).filter(Fest.college_id == user.college_id)
    if user.role not in ("faculty", "college_admin"):
        fq = fq.filter(Fest.is_published.is_(True))
    if not include_completed:
        fq = fq.filter(Fest.end_at >= now)
    fests = fq.order_by(Fest.start_at.asc()).all()
    out = []
    for f in fests:
        passes = db.query(FestPass).filter(FestPass.fest_id == f.id).all()
        sub_events = (
            db.query(Event, FestSubEvent.tier)
            .join(FestSubEvent, FestSubEvent.event_id == Event.id)
            .filter(FestSubEvent.fest_id == f.id)
            .all()
        )
        out.append(
            {
                "id": str(f.id),
                "name": f.name,
                "description": f.description,
                "start_at": f.start_at.isoformat(),
                "end_at": f.end_at.isoformat(),
                "reg_close_at": f.reg_close_at.isoformat() if f.reg_close_at else None,
                "od_per_day": f.od_per_day,
                "is_paid": f.is_paid,
                "pass_price_paise": f.pass_price_paise,
                "pass_capacity": f.pass_capacity,
                "is_published": f.is_published,
                "can_manage": _can_manage_fest(db, f, user),
                "passes": [
                    {
                        "id": str(p.id),
                        "name": p.name,
                        "pass_type": p.pass_type,
                        "tier": p.tier,
                        "max_choices": p.max_choices,
                        "price_paise": p.price_paise,
                        "capacity": p.capacity,
                        "sold_count": (
                            sold := db.query(func.count(FestPassPurchase.id))
                            .filter(
                                FestPassPurchase.pass_id == p.id,
                                FestPassPurchase.status.in_(("confirmed", "pending_payment")),
                            )
                            .scalar()
                            or 0
                        ),
                        "seats_remaining": max(0, p.capacity - sold),
                    }
                    for p in passes
                ],
                "sub_events": [
                    {"id": str(e.id), "title": e.title, "tier": tier, "start_at": e.start_at.isoformat(), "end_at": e.end_at.isoformat()}
                    for e, tier in sub_events
                ],
            }
        )
    return out


@router.get("/fests/check-conflicts")
def check_fest_conflicts(
    start_at: datetime = Query(...),
    end_at: datetime = Query(...),
    exclude_fest_id: UUID | None = Query(default=None),
    user: User = Depends(require_college_admin),
    db: Session = Depends(get_db),
):
    """Detect overlapping fests and college events for the given UTC window."""
    s_utc = _to_utc(start_at)
    e_utc = _to_utc(end_at)
    if e_utc <= s_utc:
        raise HTTPException(status_code=422, detail="end_at must be after start_at.")

    fq = db.query(Fest).filter(Fest.college_id == user.college_id, Fest.start_at < e_utc, Fest.end_at > s_utc)
    if exclude_fest_id is not None:
        fq = fq.filter(Fest.id != exclude_fest_id)
    conflicts: list[dict] = [
        {
            "id": str(f.id),
            "kind": "fest",
            "title": f.name,
            "start_at": f.start_at.isoformat(),
            "end_at": f.end_at.isoformat(),
            "reason": "overlapping_fest",
        }
        for f in fq.order_by(Fest.start_at.asc()).all()
    ]
    evs = (
        db.query(Event)
        .filter(Event.college_id == user.college_id, Event.is_cancelled.is_(False), Event.start_at < e_utc, Event.end_at > s_utc)
        .order_by(Event.start_at.asc())
        .all()
    )
    for ev in evs:
        conflicts.append(
            {
                "id": str(ev.id),
                "kind": "event",
                "title": ev.title,
                "start_at": ev.start_at.isoformat(),
                "end_at": ev.end_at.isoformat(),
                "reason": "overlapping_event",
            }
        )
    return {"has_conflicts": len(conflicts) > 0, "conflicts": conflicts}


@router.post("/fests", status_code=status.HTTP_201_CREATED)
def create_fest(body: FestCreateRequest, user: User = Depends(require_college_admin), db: Session = Depends(get_db)):
    s_utc = _to_utc(body.start_at)
    e_utc = _to_utc(body.end_at)
    rc_utc = _to_utc(body.reg_close_at) if body.reg_close_at is not None else None
    if e_utc <= s_utc:
        raise HTTPException(status_code=422, detail="end_at must be after start_at.")
    if rc_utc is not None and rc_utc > e_utc:
        raise HTTPException(status_code=422, detail="Registration deadline cannot be after the fest ends.")
    if body.is_paid and body.pass_price_paise <= 0:
        raise HTTPException(status_code=422, detail="Paid fests must specify pass_price_paise > 0.")
    effective_price = body.pass_price_paise if body.is_paid else 0
    f = Fest(
        college_id=user.college_id,
        name=moderate_str(body.name.strip()),
        description=moderate_str(body.description),
        start_at=s_utc,
        end_at=e_utc,
        reg_close_at=rc_utc,
        od_per_day=body.od_per_day,
        max_sub_events_per_club=body.max_sub_events_per_club,
        is_paid=body.is_paid,
        pass_price_paise=effective_price,
        pass_capacity=body.pass_capacity,
        is_published=body.is_published,
        created_by_user_id=user.id,
    )
    db.add(f)
    db.flush()
    gp = FestPass(
        college_id=user.college_id,
        fest_id=f.id,
        name="General Admission Pass",
        pass_type="common",
        price_paise=effective_price,
        capacity=body.pass_capacity,
    )
    db.add(gp)
    db.flush()
    write_audit(db, action="fest.created", entity_type="fest", entity_id=f.id, actor_user_id=user.id, college_id=user.college_id)
    out = {
        "id": str(f.id),
        "name": f.name,
        "start_at": f.start_at.isoformat(),
        "end_at": f.end_at.isoformat(),
        "reg_close_at": f.reg_close_at.isoformat() if f.reg_close_at else None,
        "pass_id": str(gp.id),
        "is_paid": f.is_paid,
        "pass_price_paise": effective_price,
    }
    db.commit()
    return out


@router.patch("/fests/{fest_id}")
def update_fest(
    fest_id: UUID,
    body: FestUpdateRequest,
    user: User = Depends(require_college_admin),
    db: Session = Depends(get_db),
):
    f = (
        db.query(Fest)
        .filter(Fest.id == fest_id, Fest.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if f is None:
        raise HTTPException(status_code=404, detail="Fest not found.")
    if body.name is not None:
        f.name = moderate_str(body.name.strip())
    if body.description is not None:
        f.description = moderate_str(body.description)
    if body.start_at is not None:
        f.start_at = _to_utc(body.start_at)
    if body.end_at is not None:
        f.end_at = _to_utc(body.end_at)
    if body.clear_reg_close_at:
        f.reg_close_at = None
    elif body.reg_close_at is not None:
        f.reg_close_at = _to_utc(body.reg_close_at)
    if body.od_per_day is not None:
        f.od_per_day = body.od_per_day
    if body.is_published is not None:
        f.is_published = body.is_published

    s_utc = _to_utc(f.start_at)
    e_utc = _to_utc(f.end_at)
    rc_utc = _to_utc(f.reg_close_at) if f.reg_close_at is not None else None
    if e_utc <= s_utc:
        raise HTTPException(status_code=422, detail="end_at must be after start_at.")
    if rc_utc is not None and rc_utc > e_utc:
        raise HTTPException(status_code=422, detail="Registration deadline cannot be after the fest ends.")

    write_audit(db, action="fest.updated", entity_type="fest", entity_id=f.id, actor_user_id=user.id, college_id=user.college_id)
    out = {
        "id": str(f.id),
        "name": f.name,
        "description": f.description,
        "start_at": s_utc.isoformat(),
        "end_at": e_utc.isoformat(),
        "reg_close_at": rc_utc.isoformat() if rc_utc else None,
        "od_per_day": f.od_per_day,
        "is_published": f.is_published,
    }
    db.commit()
    return out


@router.get("/fests/{fest_id}/analytics")
def get_fest_analytics(fest_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    f = (
        db.query(Fest)
        .filter(Fest.id == fest_id, Fest.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if f is None:
        raise HTTPException(status_code=404, detail="Fest not found")
    if not _can_manage_fest(db, f, user):
        raise HTTPException(status_code=403, detail="Authorized fest manager access required.")
    rows = (
        db.query(FestPassPurchase, User.name, User.email)
        .join(FestPass, FestPass.id == FestPassPurchase.pass_id)
        .join(User, User.id == FestPassPurchase.user_id)
        .filter(FestPass.fest_id == f.id, FestPassPurchase.college_id == user.college_id)
        .order_by(FestPassPurchase.created_at.desc())
        .all()
    )
    confirmed = [p for p, _, _ in rows if p.status == "confirmed"]
    pending = [p for p, _, _ in rows if p.status == "pending_payment"]
    refunded = [p for p, _, _ in rows if p.status == "refunded"]
    # Privacy rule: College Administrators and organisers only see aggregate registration counts,
    # never individual student payment rows, order IDs, amounts collected, or wallet balances.
    return {
        "fest_id": str(f.id),
        "fest_name": f.name,
        "total_registrations": len(rows),
        "confirmed_passes": len(confirmed),
        "pending_payments": len(pending),
        "refunded_count": len(refunded),
    }


def _can_manage_fest(db: Session, fest: Fest, user: User) -> bool:
    if user.role == "college_admin":
        return True
    return (
        db.query(FestCoordinator.id)
        .filter(FestCoordinator.fest_id == fest.id, FestCoordinator.user_id == user.id, FestCoordinator.college_id == user.college_id)
        .first()
        is not None
    )


@router.post("/fests/{fest_id}/coordinators", status_code=status.HTTP_201_CREATED)
def assign_fest_coordinator(fest_id: UUID, body: FestCoordinatorAssignRequest, user: User = Depends(require_college_admin), db: Session = Depends(get_db)):
    f = (
        db.query(Fest)
        .filter(Fest.id == fest_id, Fest.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if f is None:
        raise HTTPException(status_code=404, detail="Fest not found")
    target = db.query(User).filter(User.id == body.user_id, User.college_id == user.college_id, User.status == "active").first()
    if target is None:
        raise HTTPException(status_code=404, detail="Target user not found in your college.")
    existing = db.query(FestCoordinator).filter(FestCoordinator.fest_id == f.id, FestCoordinator.user_id == target.id).first()
    if existing is None:
        db.add(FestCoordinator(college_id=f.college_id, fest_id=f.id, user_id=target.id, appointed_by_user_id=user.id))
        db.commit()
    return {"fest_id": str(f.id), "user_id": str(target.id), "assigned": True}


@router.delete("/fests/{fest_id}/coordinators/{target_user_id}")
def remove_fest_coordinator(fest_id: UUID, target_user_id: UUID, user: User = Depends(require_college_admin), db: Session = Depends(get_db)):
    db.query(FestCoordinator).filter(FestCoordinator.fest_id == fest_id, FestCoordinator.college_id == user.college_id, FestCoordinator.user_id == target_user_id).delete()
    db.commit()
    return {"removed": True}


@router.get("/fests/{fest_id}/od/export")
def export_fest_od_csv(fest_id: UUID, user: User = Depends(require_faculty_or_admin), db: Session = Depends(get_db)):
    f = (
        db.query(Fest)
        .filter(Fest.id == fest_id, Fest.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if f is None:
        raise HTTPException(status_code=404, detail="Fest not found")
    rows = (
        db.query(EventRegistration, Event.title, Event.start_at, Event.end_at, User.name, User.email)
        .join(FestSubEvent, FestSubEvent.event_id == EventRegistration.event_id)
        .join(Event, Event.id == EventRegistration.event_id)
        .join(User, User.id == EventRegistration.user_id)
        .filter(FestSubEvent.fest_id == f.id, EventRegistration.od_marked.is_(True))
        .order_by(Event.start_at.asc(), User.name.asc())
        .all()
    )
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["fest", "od_per_day", "sub_event", "name", "email", "start_at", "end_at"])
    for _r, etitle, s_at, e_at, uname, uemail in rows:
        w.writerow([f.name, f.od_per_day, etitle, uname, uemail, s_at.isoformat(), e_at.isoformat()])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="fest-{f.id}-od.csv"'},
    )


@router.post("/fests/{fest_id}/sub-events/{event_id}")
def add_fest_sub_event(fest_id: UUID, event_id: UUID, tier: str = Query(default="standard"), user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    f = db.query(Fest).filter(Fest.id == fest_id, Fest.college_id == user.college_id).first()
    ev = db.query(Event).filter(Event.id == event_id, Event.college_id == user.college_id).first()
    if f is None or ev is None:
        raise HTTPException(status_code=404, detail="Fest or event not found")
    if not _can_manage_fest(db, f, user):
        raise HTTPException(status_code=403, detail="Fest coordinator permission required.")
    if f.max_sub_events_per_club is not None:
        club_count = (
            db.query(func.count(FestSubEvent.event_id))
            .join(Event, Event.id == FestSubEvent.event_id)
            .filter(FestSubEvent.fest_id == f.id, Event.club_id == ev.club_id)
            .scalar()
            or 0
        )
        if club_count >= f.max_sub_events_per_club:
            raise HTTPException(status_code=409, detail=f"Club reached fest sub-event limit ({f.max_sub_events_per_club}).")
    if db.query(FestSubEvent).filter(FestSubEvent.fest_id == f.id, FestSubEvent.event_id == ev.id).first() is None:
        db.add(FestSubEvent(college_id=user.college_id, fest_id=f.id, event_id=ev.id, tier=tier))
        db.commit()
    return {"linked": True}


@router.post("/fests/{fest_id}/passes", status_code=status.HTTP_201_CREATED)
def create_fest_pass(fest_id: UUID, body: FestPassCreateRequest, user: User = Depends(require_college_admin), db: Session = Depends(get_db)):
    f = (
        db.query(Fest)
        .filter(Fest.id == fest_id, Fest.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if f is None:
        raise HTTPException(status_code=404, detail="Fest not found")
    existing_count = db.query(func.count(FestPass.id)).filter(FestPass.fest_id == f.id).scalar() or 0
    if existing_count >= 1:
        raise HTTPException(
            status_code=409,
            detail="A fest supports only one general admission pass (FREE or PAID). Multiple pass tiers are disabled.",
        )
    p = FestPass(
        college_id=user.college_id,
        fest_id=f.id,
        name=body.name.strip(),
        pass_type="common",
        tier=None,
        max_choices=None,
        price_paise=body.price_paise,
        capacity=body.capacity,
    )
    db.add(p)
    db.flush()
    out = {"id": str(p.id), "name": p.name}
    db.commit()
    return out


def _compute_fest_pass_state(purch: FestPassPurchase, fest: Fest, now: datetime) -> str:
    """Compute human-accurate pass lifecycle state using payment status, check-in, and fest dates."""
    if purch.status == "cancelled":
        return "cancelled"
    if purch.status == "refunded":
        return "refunded"
    if purch.status == "payment_failed":
        return "payment_failed"
    if purch.status == "expired":
        return "expired"
    if purch.status == "pending_payment":
        if purch.reservation_expires_at is not None and _to_utc(purch.reservation_expires_at) <= now:
            return "expired"
        return "payment_pending"
    if purch.status == "confirmed":
        if purch.checked_in_at is not None:
            return "checked_in"
        if now > _to_utc(fest.end_at):
            return "completed"
        return "valid"
    return purch.status


def _serialize_my_fest_pass(
    purch: FestPassPurchase,
    fp: FestPass,
    fest: Fest,
    holder_name: str,
    holder_email: str,
    now: datetime,
) -> dict:
    pass_state = _compute_fest_pass_state(purch, fest, now)
    qr_payload = purch.qr_token if purch.status == "confirmed" else None
    return {
        "id": str(purch.id),
        "pass_id": str(purch.pass_id),
        "fest_id": str(fest.id),
        "pass_name": fp.name,
        "pass_type": fp.pass_type,
        "fest_name": fest.name,
        "fest_start_at": fest.start_at.isoformat(),
        "fest_end_at": fest.end_at.isoformat(),
        "fest_venue": getattr(fest, "venue", None),
        "holder_name": holder_name,
        "holder_email": holder_email,
        "status": purch.status,
        "pass_state": pass_state,
        "amount_paise": purch.amount_paise,
        "provider": purch.provider,
        "provider_order_id": purch.provider_order_id,
        "provider_payment_id": purch.provider_payment_id,
        "refund_id": purch.refund_id,
        "failure_reason": purch.failure_reason,
        "reservation_expires_at": purch.reservation_expires_at.isoformat() if purch.reservation_expires_at else None,
        "paid_at": purch.paid_at.isoformat() if purch.paid_at else None,
        "checked_in_at": purch.checked_in_at.isoformat() if purch.checked_in_at else None,
        "qr_payload": qr_payload,
        "selected_event_ids": purch.selected_event_ids_json or [],
        "created_at": purch.created_at.isoformat(),
    }


@router.get("/fests/my-passes")
def list_my_fest_passes(user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    rows = (
        db.query(FestPassPurchase, FestPass, Fest)
        .join(FestPass, FestPass.id == FestPassPurchase.pass_id)
        .join(Fest, Fest.id == FestPass.fest_id)
        .filter(
            FestPassPurchase.college_id == user.college_id,
            FestPassPurchase.user_id == user.id,
        )
        .order_by(FestPassPurchase.created_at.desc())
        .all()
    )
    now = datetime.now(UTC)
    backfilled = False
    for purch, _fp, fest in rows:
        if purch.status == "confirmed" and not purch.qr_token:
            purch.qr_token = sign_fest_pass_payload(purch.id, fest.id, user.id)
            backfilled = True
    if backfilled:
        db.commit()
    return [_serialize_my_fest_pass(purch, fp, fest, user.name, user.email, now) for purch, fp, fest in rows]


@router.get("/fests/my-passes/{purchase_id}")
def get_my_fest_pass_detail(purchase_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    row = (
        db.query(FestPassPurchase, FestPass, Fest)
        .join(FestPass, FestPass.id == FestPassPurchase.pass_id)
        .join(Fest, Fest.id == FestPass.fest_id)
        .filter(
            FestPassPurchase.id == purchase_id,
            FestPassPurchase.college_id == user.college_id,
            FestPassPurchase.user_id == user.id,
        )
        .first()
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Fest pass not found.")
    purch, fp, fest = row
    if purch.status == "confirmed" and not purch.qr_token:
        purch.qr_token = sign_fest_pass_payload(purch.id, fest.id, user.id)
        db.commit()
    return _serialize_my_fest_pass(purch, fp, fest, user.name, user.email, datetime.now(UTC))


@router.post("/fests/passes/{pass_id}/purchase", status_code=status.HTTP_201_CREATED)
def purchase_fest_pass(pass_id: UUID, body: FestPassPurchaseRequest, user: User = Depends(require_student), db: Session = Depends(get_db)):
    meta = db.query(FestPass.fest_id).filter(FestPass.id == pass_id, FestPass.college_id == user.college_id).first()
    if meta is None:
        raise HTTPException(status_code=404, detail="Fest pass not found")
    fest = (
        db.query(Fest)
        .filter(Fest.id == meta[0], Fest.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if fest is None or not fest.is_published:
        raise HTTPException(status_code=404, detail="Fest is not available for registration.")
    if datetime.now(UTC) > _to_utc(fest.end_at):
        raise HTTPException(status_code=409, detail="This fest has already ended.")
    if fest.reg_close_at is not None and datetime.now(UTC) > _to_utc(fest.reg_close_at):
        raise HTTPException(status_code=409, detail="Fest registration deadline has passed.")
    p = db.query(FestPass).filter(FestPass.id == pass_id, FestPass.college_id == user.college_id).with_for_update().first()
    if p is None:
        raise HTTPException(status_code=404, detail="Fest pass not found")
    sold = (
        db.query(func.count(FestPassPurchase.id))
        .filter(FestPassPurchase.pass_id == p.id, FestPassPurchase.status.in_(("confirmed", "pending_payment")))
        .scalar()
        or 0
    )
    if sold >= p.capacity:
        raise HTTPException(status_code=409, detail="Fest pass sold out.")
    if p.pass_type == "choose_n" and p.max_choices and len(body.selected_event_ids) > p.max_choices:
        raise HTTPException(status_code=422, detail=f"Select at most {p.max_choices} sub-events.")

    # Detect time clashes across selected sub-events
    clashes: list[str] = []
    if len(body.selected_event_ids) > 1:
        evs = db.query(Event).filter(Event.id.in_(body.selected_event_ids), Event.college_id == user.college_id).order_by(Event.start_at.asc()).all()
        for i in range(len(evs)):
            for j in range(i + 1, len(evs)):
                if evs[i].end_at > evs[j].start_at:
                    clashes.append(f"{evs[i].title} overlaps with {evs[j].title}")

    now = datetime.now(UTC)
    idem_key = (body.idempotency_key or "").strip() or None

    # Idempotency-key replay check (prevents double-click / network-retry duplicates)
    if idem_key is not None:
        existing_idem = (
            db.query(FestPassPurchase)
            .filter(
                FestPassPurchase.college_id == user.college_id,
                FestPassPurchase.user_id == user.id,
                FestPassPurchase.idempotency_key == idem_key,
            )
            .first()
        )
        if existing_idem is not None:
            if existing_idem.status == "confirmed":
                if not existing_idem.qr_token:
                    existing_idem.qr_token = sign_fest_pass_payload(existing_idem.id, fest.id, user.id)
                    db.commit()
                return {
                    "id": str(existing_idem.id),
                    "pass_id": str(existing_idem.pass_id),
                    "status": existing_idem.status,
                    "amount_paise": existing_idem.amount_paise,
                    "payment_order": None,
                    "qr_payload": existing_idem.qr_token,
                    "time_clashes": clashes,
                    "resumed": True,
                }
            if existing_idem.status == "pending_payment" and existing_idem.provider_order_id and (
                existing_idem.reservation_expires_at is None or _to_utc(existing_idem.reservation_expires_at) > now
            ):
                s_cfg = get_settings()
                return {
                    "id": str(existing_idem.id),
                    "pass_id": str(existing_idem.pass_id),
                    "status": existing_idem.status,
                    "amount_paise": existing_idem.amount_paise,
                    "reservation_expires_at": existing_idem.reservation_expires_at.isoformat() if existing_idem.reservation_expires_at else None,
                    "payment_order": {
                        "provider": existing_idem.provider,
                        "provider_order_id": existing_idem.provider_order_id,
                        "amount_paise": existing_idem.amount_paise,
                        "currency": "INR",
                        "razorpay_key_id": s_cfg.razorpay_key_id or "rzp_test_unconfigured",
                        "is_mock": existing_idem.provider == "razorpay_mock_dev",
                    },
                    "time_clashes": clashes,
                    "resumed": True,
                }

    # Check existing active purchase for this pass (or any active confirmed pass for this fest if General Admission)
    active_existing = (
        db.query(FestPassPurchase)
        .filter(
            FestPassPurchase.college_id == user.college_id,
            FestPassPurchase.pass_id == p.id,
            FestPassPurchase.user_id == user.id,
            FestPassPurchase.status.in_(("confirmed", "pending_payment")),
        )
        .with_for_update()
        .first()
    )
    if active_existing is not None:
        if active_existing.status == "confirmed":
            raise HTTPException(status_code=409, detail="You already hold a confirmed pass for this fest.")
        if active_existing.reservation_expires_at is not None and _to_utc(active_existing.reservation_expires_at) <= now:
            active_existing.status = "expired"
            active_existing.reservation_expires_at = None
            db.flush()
        elif active_existing.provider_order_id:
            s_cfg = get_settings()
            return {
                "id": str(active_existing.id),
                "pass_id": str(p.id),
                "status": active_existing.status,
                "amount_paise": active_existing.amount_paise,
                "reservation_expires_at": active_existing.reservation_expires_at.isoformat() if active_existing.reservation_expires_at else None,
                "payment_order": {
                    "provider": active_existing.provider,
                    "provider_order_id": active_existing.provider_order_id,
                    "amount_paise": active_existing.amount_paise,
                    "currency": "INR",
                    "razorpay_key_id": s_cfg.razorpay_key_id or "rzp_test_unconfigured",
                    "is_mock": active_existing.provider == "razorpay_mock_dev",
                },
                "time_clashes": clashes,
                "resumed": True,
            }
        else:
            raise HTTPException(status_code=409, detail="A payment order is currently being initialized. Please retry in a moment.")

    if p.price_paise > 0:
        settings = get_settings()
        # Phase 1: commit the pass hold BEFORE calling Razorpay so row locks are never held across network I/O.
        purch = FestPassPurchase(
            college_id=user.college_id,
            pass_id=p.id,
            user_id=user.id,
            selected_event_ids_json=[str(x) for x in body.selected_event_ids],
            status="pending_payment",
            amount_paise=p.price_paise,
            provider="razorpay_pending",
            provider_order_id=None,
            idempotency_key=idem_key,
            reservation_expires_at=now + timedelta(minutes=settings.payment_hold_minutes),
            paid_at=None,
        )
        try:
            with db.begin_nested():
                db.add(purch)
                db.flush()
        except IntegrityError:
            raise HTTPException(status_code=409, detail="You already hold or have a pending order for this fest pass.") from None
        _purch_id, _pass_id, _fest_id = purch.id, p.id, fest.id
        _cid, _amount = user.college_id, p.price_paise
        db.commit()

        try:
            rzp = create_razorpay_order(
                amount_paise=_amount,
                currency="INR",
                receipt=f"fp_{_purch_id.hex[:16]}",
                notes={"fest_pass_id": str(_pass_id), "purchase_id": str(_purch_id), "user_id": str(user.id)},
            )
        except (RazorpayProviderError, RuntimeError) as exc:
            # Compensating release on Razorpay failure so capacity returns immediately & retry works.
            db.query(Fest).filter(Fest.id == _fest_id, Fest.college_id == _cid).with_for_update().first()
            db.query(FestPass).filter(FestPass.id == _pass_id, FestPass.college_id == _cid).with_for_update().first()
            cp = db.query(FestPassPurchase).filter(FestPassPurchase.id == _purch_id, FestPassPurchase.college_id == _cid).with_for_update().first()
            if cp is not None and cp.status == "pending_payment":
                cp.status = "payment_failed"
                cp.failure_reason = str(exc)[:240]
                cp.reservation_expires_at = None
                db.commit()
            if isinstance(exc, RazorpayProviderError):
                raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None
            raise HTTPException(status_code=503, detail=str(exc)) from None

        # Phase 2: re-lock canonically (Fest -> FestPass -> FestPassPurchase) and attach provider order ID.
        db.query(Fest).filter(Fest.id == _fest_id, Fest.college_id == _cid).with_for_update().one()
        db.query(FestPass).filter(FestPass.id == _pass_id, FestPass.college_id == _cid).with_for_update().one()
        purch = db.query(FestPassPurchase).filter(FestPassPurchase.id == _purch_id, FestPassPurchase.college_id == _cid).with_for_update().one()
        if purch.status != "pending_payment":
            db.rollback()
            raise HTTPException(status_code=409, detail="Fest pass reservation is no longer active; please retry.")
        purch.provider = rzp["provider"]
        purch.provider_order_id = rzp["provider_order_id"]
        payment_order_info = {
            "provider": rzp["provider"],
            "provider_order_id": rzp["provider_order_id"],
            "amount_paise": _amount,
            "currency": "INR",
            "razorpay_key_id": rzp["razorpay_key_id"],
            "is_mock": rzp["is_mock"],
        }
        out = {
            "id": str(purch.id),
            "pass_id": str(_pass_id),
            "status": purch.status,
            "amount_paise": purch.amount_paise,
            "reservation_expires_at": purch.reservation_expires_at.isoformat() if purch.reservation_expires_at else None,
            "payment_order": payment_order_info,
            "time_clashes": clashes,
            "resumed": False,
        }
        db.commit()
        return out

    purch = FestPassPurchase(
        college_id=user.college_id,
        pass_id=p.id,
        user_id=user.id,
        selected_event_ids_json=[str(x) for x in body.selected_event_ids],
        status="confirmed",
        amount_paise=0,
        provider="free",
        provider_order_id=None,
        idempotency_key=idem_key,
        reservation_expires_at=None,
        paid_at=now,
    )
    try:
        with db.begin_nested():
            db.add(purch)
            db.flush()
    except IntegrityError:
        raise HTTPException(status_code=409, detail="You already hold or have a pending order for this fest pass.") from None
    purch.qr_token = sign_fest_pass_payload(purch.id, fest.id, user.id)
    out = {
        "id": str(purch.id),
        "pass_id": str(p.id),
        "status": purch.status,
        "amount_paise": purch.amount_paise,
        "payment_order": None,
        "qr_payload": purch.qr_token,
        "time_clashes": clashes,
        "resumed": False,
    }
    db.commit()
    return out


@router.post("/fests/passes/purchases/{purchase_id}/cancel")
def cancel_fest_pass_purchase(purchase_id: UUID, user: User = Depends(require_student), db: Session = Depends(get_db)):
    # Lookup unlocked first so locks are always acquired in canonical order: Fest -> FestPass -> FestPassPurchase.
    meta = (
        db.query(FestPassPurchase.id, FestPassPurchase.pass_id, FestPass.fest_id)
        .join(FestPass, FestPass.id == FestPassPurchase.pass_id)
        .filter(
            FestPassPurchase.id == purchase_id,
            FestPassPurchase.college_id == user.college_id,
            FestPassPurchase.user_id == user.id,
        )
        .first()
    )
    if meta is None:
        raise HTTPException(status_code=404, detail="Fest pass purchase not found.")
    purch_pk, pass_pk, fest_pk = meta
    fest = db.query(Fest).filter(Fest.id == fest_pk, Fest.college_id == user.college_id).with_for_update().one()
    db.query(FestPass).filter(FestPass.id == pass_pk, FestPass.college_id == user.college_id).with_for_update().one()
    purch = (
        db.query(FestPassPurchase)
        .filter(FestPassPurchase.id == purch_pk, FestPassPurchase.college_id == user.college_id, FestPassPurchase.user_id == user.id)
        .with_for_update()
        .one()
    )
    if purch.status in ("cancelled", "refunded", "expired"):
        raise HTTPException(status_code=409, detail=f"Purchase is already {purch.status}.")
    now = datetime.now(UTC)
    if purch.status == "confirmed" and purch.amount_paise > 0:
        if _to_utc(fest.start_at) <= now:
            raise HTTPException(
                status_code=409,
                detail="Refund window has closed; the fest has already started.",
            )
        payment_id = (purch.provider_payment_id or "").strip()
        if not payment_id:
            raise HTTPException(
                status_code=409,
                detail="Refund unavailable: missing payment reference. Please contact support.",
            )
        if purch.refund_id and purch.refund_id.startswith("pending:"):
            # Safe reconciliation: check if a prior attempt already succeeded externally
            # before the DB commit completed, so we NEVER issue a duplicate refund.
            _cid, _amount = user.college_id, purch.amount_paise
            db.commit()
            try:
                existing_refunds = fetch_razorpay_payment_refunds(payment_id)
            except RazorpayProviderError:
                existing_refunds = []
            matched = next(
                (
                    rf
                    for rf in existing_refunds
                    if isinstance(rf, dict)
                    and rf.get("id")
                    and int(rf.get("amount") or -1) == _amount
                    and str(rf.get("status") or "").lower() in ("processed", "pending")
                ),
                None,
            )
            if matched is None:
                raise HTTPException(
                    status_code=409,
                    detail="A refund is already being processed for this fest pass.",
                )
            now = datetime.now(UTC)
            db.query(Fest).filter(Fest.id == fest_pk, Fest.college_id == _cid).with_for_update().one()
            db.query(FestPass).filter(FestPass.id == pass_pk, FestPass.college_id == _cid).with_for_update().one()
            purch = db.query(FestPassPurchase).filter(FestPassPurchase.id == purch_pk, FestPassPurchase.college_id == _cid).with_for_update().one()
            purch.status = "refunded"
            purch.refund_id = str(matched["id"])
            purch.refunded_at = now
        else:
            claim_token = f"pending:{uuid.uuid4().hex[:12]}"
            purch.refund_id = claim_token
            _cid, _amount = user.college_id, purch.amount_paise
            db.commit()

            try:
                rfnd = create_razorpay_refund(
                    payment_id=payment_id,
                    amount_paise=_amount,
                    notes={"purchase_id": str(purch_pk)},
                )
            except (ValueError, RazorpayProviderError, RuntimeError) as exc:
                rel = db.query(FestPassPurchase).filter(FestPassPurchase.id == purch_pk, FestPassPurchase.college_id == _cid).with_for_update().first()
                if rel is not None and rel.refund_id == claim_token:
                    rel.refund_id = None
                    db.commit()
                if isinstance(exc, ValueError):
                    raise HTTPException(status_code=409, detail=str(exc)) from None
                if isinstance(exc, RazorpayProviderError):
                    raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None
                raise HTTPException(status_code=503, detail=str(exc)) from None

            now = datetime.now(UTC)
            db.query(Fest).filter(Fest.id == fest_pk, Fest.college_id == _cid).with_for_update().one()
            db.query(FestPass).filter(FestPass.id == pass_pk, FestPass.college_id == _cid).with_for_update().one()
            purch = db.query(FestPassPurchase).filter(FestPassPurchase.id == purch_pk, FestPassPurchase.college_id == _cid).with_for_update().one()
            purch.status = "refunded"
            purch.refund_id = rfnd["refund_id"]
            purch.refunded_at = now
    else:
        purch.status = "cancelled"
    purch.reservation_expires_at = None
    db.commit()
    return {"id": str(purch.id), "status": purch.status, "refund_id": purch.refund_id}


@router.post("/fests/{fest_id}/attendance/scan")
def scan_fest_pass_qr(
    fest_id: UUID,
    body: FestPassScanRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Verify a signed fest pass QR token and atomically mark fest gate attendance."""
    fest = db.query(Fest).filter(Fest.id == fest_id, Fest.college_id == user.college_id).first()
    if fest is None:
        raise HTTPException(status_code=404, detail="Fest not found.")
    if not _can_manage_fest(db, fest, user):
        raise HTTPException(
            status_code=403,
            detail="Only authorized fest organizers or college administrators can scan fest passes.",
        )

    token = body.qr_payload.strip()
    verified = verify_fest_pass_payload(token)
    if verified is None:
        raise HTTPException(status_code=400, detail="Invalid or tampered fest pass QR code.")
    purch_id, qr_fest_id, qr_user_id = verified
    if qr_fest_id != fest.id:
        raise HTTPException(status_code=400, detail="This pass belongs to a different fest.")

    purch = (
        db.query(FestPassPurchase)
        .filter(
            FestPassPurchase.id == purch_id,
            FestPassPurchase.college_id == user.college_id,
            FestPassPurchase.user_id == qr_user_id,
        )
        .with_for_update()
        .first()
    )
    if purch is None:
        raise HTTPException(status_code=404, detail="Fest pass purchase record not found.")

    fp = db.query(FestPass).filter(FestPass.id == purch.pass_id, FestPass.college_id == user.college_id).first()
    if fp is None or fp.fest_id != fest.id:
        raise HTTPException(status_code=400, detail="Pass does not match this fest.")

    if purch.qr_token and purch.qr_token != token:
        raise HTTPException(status_code=400, detail="QR token mismatch or superseded pass.")

    if purch.status != "confirmed":
        raise HTTPException(
            status_code=409,
            detail=f"Pass cannot be checked in (status: {purch.status.replace('_', ' ')}).",
        )

    if purch.checked_in_at is not None:
        raise HTTPException(
            status_code=409,
            detail=f"Pass already checked in at {purch.checked_in_at.isoformat()}.",
        )

    now = datetime.now(UTC)
    window_start = _to_utc(fest.start_at) - timedelta(hours=2)
    window_end = _to_utc(fest.end_at) + timedelta(hours=2)
    if now < window_start:
        raise HTTPException(
            status_code=409,
            detail=f"Check-in has not opened yet. Opens 2 hours before {fest.start_at.isoformat()}.",
        )
    if now > window_end:
        raise HTTPException(
            status_code=409,
            detail=f"Check-in window closed after {fest.end_at.isoformat()}.",
        )

    holder = db.query(User).filter(User.id == purch.user_id, User.college_id == user.college_id).first()
    purch.checked_in_at = now
    purch.checked_in_by_user_id = user.id
    write_audit(
        db,
        action="fest.pass_checked_in",
        entity_type="fest_pass_purchase",
        entity_id=purch.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"fest_id": str(fest.id), "pass_id": str(fp.id)},
    )
    db.commit()

    return {
        "status": "checked_in",
        "purchase_id": str(purch.id),
        "fest_id": str(fest.id),
        "fest_name": fest.name,
        "pass_name": fp.name,
        "holder_name": holder.name if holder else "Student",
        "holder_email": holder.email if holder else "",
        "checked_in_at": now.isoformat(),
        "checked_in_by": user.name,
    }
