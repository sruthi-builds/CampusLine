"""Stage 6 workflow APIs:
1. College-level verification admin delegation & policies (founder oversight + kill switch).
2. Invitation-based club coordinator appointments & coordinator count limits.
3. Student coordinator organizing teams with dedicated team forums & instant revocation.
4. WhatsApp-Community-style club forums & college-wide faculty discussion forum.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import (
    require_college_admin,
    require_college_member,
    require_faculty_or_admin,
    require_founder,
)
from app.api.forums import hub
from app.core.database import get_db, temporary_system_rls_context
from app.models.stage1 import (
    College,
    CollegeAdminAppointment,
    CollegeAdminRequest,
    CollegeDomain,
    CollegeVerificationPolicy,
    IDVerification,
    StudentProfile,
    User,
    UserSession,
)
from app.models.stage2 import (
    Club,
    ClubRole,
    ClubRoleInvitation,
    ClubTeam,
    ClubTeamMember,
)
from app.models.stage4 import Forum, ForumMember, ForumModerator
from app.services.audit import notify_all_founders, notify_user, write_audit
from app.services.club_authz import (
    FACULTY_CLUB_ROLES,
    ClubCapability,
    get_active_roles,
    get_capabilities_for_roles,
    require_club_capability,
    validate_delegated_permissions,
)
from app.services.club_lifecycle import (
    initiate_designated_club_head_invitations,
    sync_club_lifecycle_and_visibility,
)
from app.services.sync_hub import emit_sync

router = APIRouter(tags=["workflows"])


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _require_college_admin(user: User = Depends(require_college_admin), db: Session = Depends(get_db)) -> User:
    college = db.query(College).filter(College.id == user.college_id).first()
    if college is None or not college.is_active:
        raise HTTPException(status_code=403, detail="College is inactive.")
    if college.verification_suspended:
        raise HTTPException(
            status_code=403,
            detail="College verification is currently suspended by platform founders.",
        )
    return user


def _validate_regex(pattern: str | None, label: str) -> str | None:
    if pattern is None or not pattern.strip():
        return None
    cleaned = pattern.strip()
    try:
        re.compile(cleaned)
    except re.error as exc:
        raise HTTPException(status_code=422, detail=f"Invalid {label} regex: {exc}") from None
    return cleaned


def _ensure_club_forum(
    db: Session,
    *,
    club: Club,
    forum_type: str,
    name: str,
    description: str,
    visibility: str,
    creator_id: UUID,
    team_id: UUID | None = None,
) -> Forum:
    q = db.query(Forum).filter(
        Forum.college_id == club.college_id,
        Forum.club_id == club.id,
        Forum.forum_type == forum_type,
    )
    if team_id is not None:
        q = q.filter(Forum.team_id == team_id)
    existing = q.first()
    if existing is not None:
        return existing
    f = Forum(
        college_id=club.college_id,
        club_id=club.id,
        name=name[:120],
        description=description,
        visibility=visibility,
        posting_policy="everyone",
        forum_type=forum_type,
        team_id=team_id,
        created_by_user_id=creator_id,
    )
    db.add(f)
    db.flush()
    return f


def _ensure_forum_member(db: Session, forum: Forum, user_id: UUID, role: str = "member") -> None:
    existing = (
        db.query(ForumMember)
        .filter(
            ForumMember.college_id == forum.college_id,
            ForumMember.forum_id == forum.id,
            ForumMember.user_id == user_id,
        )
        .first()
    )
    if existing is None:
        db.add(ForumMember(college_id=forum.college_id, forum_id=forum.id, user_id=user_id, role=role))
    elif role == "admin" and existing.role != "admin":
        existing.role = "admin"


# ---------------------------------------------------------------------------
# 1. College-Level Verification Admin Delegation & Policies
# ---------------------------------------------------------------------------

class CollegeAdminReqCreate(BaseModel):
    reason: str = Field(default="", max_length=600)


class CollegeAdminReqDecision(BaseModel):
    decision: str = Field(pattern="^(approved|rejected)$")
    review_note: str = Field(default="", max_length=500)


class VerificationSuspendToggle(BaseModel):
    suspended: bool
    reason: str = Field(default="", max_length=500)


class CollegePolicyUpdate(BaseModel):
    student_reg_regex: str | None = Field(default=None, max_length=200)
    faculty_emp_regex: str | None = Field(default=None, max_length=200)
    student_id_prefix: str | None = Field(default=None, max_length=40)
    faculty_id_prefix: str | None = Field(default=None, max_length=40)
    eligible_grad_year_min: int | None = Field(default=None, ge=2020, le=2045)
    eligible_grad_year_max: int | None = Field(default=None, ge=2020, le=2045)
    require_id_verification_self_reg: bool = True
    require_id_verification_bulk: bool = True
    auto_approve_enabled: bool = False


class CollegeDomainCreate(BaseModel):
    domain: str = Field(min_length=3, max_length=255)
    allowed_role: str = Field(default="both", pattern="^(both|student|faculty|college_admin)$")


class CollegeDomainToggle(BaseModel):
    is_active: bool | None = None
    allowed_role: str | None = Field(default=None, pattern="^(both|student|faculty|college_admin)$")


class PrimaryAdminAppointRequest(BaseModel):
    user_id: UUID
    reason: str = Field(default="", max_length=500)


class AdditionalAdminInviteRequest(BaseModel):
    user_id: UUID
    reason: str = Field(default="", max_length=500)


class AdminInviteRespondRequest(BaseModel):
    decision: str = Field(pattern="^(accepted|declined)$")


class FacultyDeactivateRequest(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


class StudentGradYearUpdateRequest(BaseModel):
    grad_year: int = Field(ge=2020, le=2045)
    reason: str = Field(default="", max_length=400)


class CollegeIdDecision(BaseModel):
    decision: str = Field(pattern="^(approve|reject|retake)$")
    reason: str | None = Field(default=None, max_length=500)


@router.post("/college-admin/requests", status_code=status.HTTP_201_CREATED)
def request_college_admin(
    body: CollegeAdminReqCreate,
    user: User = Depends(require_faculty_or_admin),
    db: Session = Depends(get_db),
):
    assert user.college_id is not None
    if user.role == "college_admin":
        raise HTTPException(status_code=409, detail="You are already a college administrator.")
    existing = (
        db.query(CollegeAdminRequest)
        .filter(
            CollegeAdminRequest.college_id == user.college_id,
            CollegeAdminRequest.user_id == user.id,
            CollegeAdminRequest.status == "pending",
        )
        .first()
    )
    if existing is not None:
        raise HTTPException(status_code=409, detail="You already have a pending college admin request.")
    req = CollegeAdminRequest(
        college_id=user.college_id,
        user_id=user.id,
        reason=body.reason.strip(),
        status="pending",
    )
    db.add(req)
    db.flush()
    notify_all_founders(
        db,
        college_id=user.college_id,
        category="college_admin_request",
        title="New College Admin Request",
        body=f"{user.name} ({user.email}) requested college verification admin permissions.",
        data={"request_id": str(req.id)},
    )
    write_audit(
        db,
        action="college_admin.requested",
        entity_type="college_admin_request",
        entity_id=req.id,
        actor_user_id=user.id,
        college_id=user.college_id,
    )
    out = {"id": str(req.id), "status": req.status}
    db.commit()
    return out


@router.get("/founder/college-admin-requests")
def founder_list_college_admin_requests(
    status_filter: str = Query(default="all", pattern="^(all|pending|approved|rejected)$"),
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    q = (
        db.query(CollegeAdminRequest, User, College)
        .join(User, User.id == CollegeAdminRequest.user_id)
        .join(College, College.id == CollegeAdminRequest.college_id)
    )
    if status_filter != "all":
        q = q.filter(CollegeAdminRequest.status == status_filter)
    rows = q.order_by(CollegeAdminRequest.created_at.desc()).limit(100).all()
    return [
        {
            "id": str(r.id),
            "college_id": str(c.id),
            "college_name": c.name,
            "user_id": str(u.id),
            "user_name": u.name,
            "user_email": u.email,
            "reason": r.reason,
            "status": r.status,
            "review_note": r.review_note,
            "created_at": r.created_at.isoformat(),
            "verification_suspended": c.verification_suspended,
        }
        for r, u, c in rows
    ]


@router.post("/founder/college-admin-requests/{req_id}/decision")
def founder_decide_college_admin_request(
    req_id: UUID,
    body: CollegeAdminReqDecision,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    req = (
        db.query(CollegeAdminRequest)
        .filter(CollegeAdminRequest.id == req_id)
        .with_for_update()
        .first()
    )
    if req is None:
        raise HTTPException(status_code=404, detail="College admin request not found.")
    if req.status != "pending":
        raise HTTPException(status_code=409, detail=f"Request is already {req.status}.")

    target = db.query(User).filter(User.id == req.user_id).with_for_update().first()
    if target is None or target.role not in ("faculty", "college_admin"):
        raise HTTPException(status_code=409, detail="Target must be a faculty account.")
    if body.decision == "approved" and target.status != "active":
        raise HTTPException(status_code=409, detail="Target account must be active before granting college admin access.")

    now = datetime.now(UTC)
    req.status = body.decision
    req.review_note = body.review_note.strip() or None
    req.reviewed_by_founder_id = founder.id
    req.reviewed_at = now
    if body.decision == "approved":
        has_primary = (
            db.query(CollegeAdminAppointment.id)
            .filter(
                CollegeAdminAppointment.college_id == req.college_id,
                CollegeAdminAppointment.status == "active",
            )
            .first()
            is not None
        )
        if has_primary:
            raise HTTPException(
                status_code=409,
                detail="This college already has an active College Administrator. Exactly one College Administrator is allowed per college.",
            )
        position = "primary_college_admin"
        target.role = "college_admin"
        target.is_college_admin = True
        db.add(
            CollegeAdminAppointment(
                college_id=req.college_id,
                user_id=target.id,
                position=position,
                status="active",
                appointed_by_user_id=founder.id,
                reason=req.review_note or "Approved by founder",
                responded_at=now,
            )
        )
        notify_user(
            db,
            user_id=target.id,
            college_id=target.college_id,
            category="college_admin_decision",
            title="College Admin Access Approved",
            body="You can now configure your college's verification rules, domains, and review queue.",
            data={"request_id": str(req.id), "decision": "approved"},
        )
    else:
        notify_user(
            db,
            user_id=target.id,
            college_id=target.college_id,
            category="college_admin_decision",
            title="College Admin Request Rejected",
            body=req.review_note or "Your college administrator request was not approved.",
            data={"request_id": str(req.id), "decision": "rejected"},
        )
    write_audit(
        db,
        action=f"founder.college_admin_{body.decision}",
        entity_type="college_admin_request",
        entity_id=req.id,
        actor_user_id=founder.id,
        college_id=req.college_id,
        metadata={"target_user_id": str(target.id)},
    )
    out = {"id": str(req.id), "status": req.status, "is_college_admin": target.role == "college_admin"}
    db.commit()
    return out


@router.post("/founder/colleges/{college_id}/verification-suspended")
def founder_toggle_college_verification_suspended(
    college_id: UUID,
    body: VerificationSuspendToggle,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    college = db.query(College).filter(College.id == college_id).with_for_update().first()
    if college is None:
        raise HTTPException(status_code=404, detail="College not found.")
    college.verification_suspended = body.suspended
    write_audit(
        db,
        action="founder.college_verification_suspended" if body.suspended else "founder.college_verification_resumed",
        entity_type="college",
        entity_id=college.id,
        actor_user_id=founder.id,
        college_id=college.id,
        metadata={"reason": body.reason.strip()},
    )
    db.commit()
    return {"college_id": str(college.id), "verification_suspended": college.verification_suspended}


@router.post("/founder/college-admins/{target_user_id}/revoke")
async def founder_revoke_college_admin(
    target_user_id: UUID,
    body: VerificationSuspendToggle,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    """Individually revoke college verification admin permission from a user and revoke admin forum access."""
    from app.api.forums import hub

    target = db.query(User).filter(User.id == target_user_id).with_for_update().first()
    if target is None:
        raise HTTPException(status_code=404, detail="User not found.")
    if target.role != "college_admin" and not target.is_college_admin:
        return {"user_id": str(target.id), "is_college_admin": False}
    now = datetime.now(UTC)
    target.is_college_admin = False
    if target.role == "college_admin":
        target.role = "faculty"
    db.query(CollegeAdminAppointment).filter(
        CollegeAdminAppointment.user_id == target.id,
        CollegeAdminAppointment.status.in_(("active", "pending")),
    ).update({"status": "revoked", "revoked_at": now, "revoked_by_user_id": founder.id}, synchronize_session=False)
    removed_forums: list[UUID] = []
    if target.college_id is not None:
        has_coord_appt = (
            db.query(ClubRole.id)
            .filter(
                ClubRole.college_id == target.college_id,
                ClubRole.user_id == target.id,
                ClubRole.role == "faculty_coordinator",
                ClubRole.removed_at.is_(None),
            )
            .first()
            is not None
        )
        if not has_coord_appt:
            admin_forums = (
                db.query(Forum.id)
                .filter(
                    Forum.college_id == target.college_id,
                    Forum.club_id.is_(None),
                    Forum.forum_type == "college_faculty",
                )
                .all()
            )
            for (fid,) in admin_forums:
                deleted = (
                    db.query(ForumMember)
                    .filter(
                        ForumMember.college_id == target.college_id,
                        ForumMember.forum_id == fid,
                        ForumMember.user_id == target.id,
                    )
                    .delete()
                )
                if deleted:
                    removed_forums.append(fid)
                    write_audit(
                        db,
                        action="forum.member_removed",
                        entity_type="forum",
                        entity_id=fid,
                        actor_user_id=founder.id,
                        college_id=target.college_id,
                        metadata={"removed_user_id": str(target.id), "reason": "college_admin_revoked"},
                    )
        notify_user(
            db,
            user_id=target.id,
            college_id=target.college_id,
            category="college_admin_decision",
            title="College Admin Access Revoked",
            body=body.reason.strip() or "A platform founder has revoked your college administrator permissions.",
            data={"decision": "revoked"},
        )
        write_audit(
            db,
            action="founder.college_admin_revoked",
            entity_type="user",
            entity_id=target.id,
            actor_user_id=founder.id,
            college_id=target.college_id,
            metadata={"reason": body.reason.strip(), "removed_forum_ids": [str(x) for x in removed_forums]},
        )
    db.commit()
    for fid in removed_forums:
        await hub.disconnect_user(f"forum:{fid}", target.id)
    return {"user_id": str(target.id), "is_college_admin": False}


@router.post("/founder/colleges/{college_id}/primary-admin")
def founder_appoint_primary_admin(
    college_id: UUID,
    body: PrimaryAdminAppointRequest,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    """Founder-only: appoint or replace a college's Primary College Administrator."""
    college = db.query(College).filter(College.id == college_id).with_for_update().first()
    if college is None:
        raise HTTPException(status_code=404, detail="College not found.")
    target = (
        db.query(User)
        .filter(User.id == body.user_id, User.college_id == college.id, User.status == "active")
        .with_for_update()
        .first()
    )
    if target is None or target.role not in ("faculty", "college_admin"):
        raise HTTPException(status_code=409, detail="Target must be an active faculty account in this college.")
    now = datetime.now(UTC)

    # Revoke any prior active primary college admin for this college (and demote to faculty if no other active admin appt)
    prior_primaries = (
        db.query(CollegeAdminAppointment)
        .filter(
            CollegeAdminAppointment.college_id == college.id,
            CollegeAdminAppointment.position == "primary_college_admin",
            CollegeAdminAppointment.status == "active",
            CollegeAdminAppointment.user_id != target.id,
        )
        .with_for_update()
        .all()
    )
    for prior in prior_primaries:
        prior.status = "revoked"
        prior.revoked_at = now
        prior.revoked_by_user_id = founder.id
        other_active = (
            db.query(CollegeAdminAppointment.id)
            .filter(
                CollegeAdminAppointment.college_id == college.id,
                CollegeAdminAppointment.user_id == prior.user_id,
                CollegeAdminAppointment.status == "active",
                CollegeAdminAppointment.id != prior.id,
            )
            .first()
        )
        if other_active is None:
            prior_user = db.query(User).filter(User.id == prior.user_id).with_for_update().first()
            if prior_user is not None and prior_user.role == "college_admin":
                prior_user.role = "faculty"
                prior_user.is_college_admin = False

    # Activate or create target's primary appointment
    target.role = "college_admin"
    target.is_college_admin = True
    existing_target = (
        db.query(CollegeAdminAppointment)
        .filter(
            CollegeAdminAppointment.college_id == college.id,
            CollegeAdminAppointment.user_id == target.id,
            CollegeAdminAppointment.position == "primary_college_admin",
            CollegeAdminAppointment.status == "active",
        )
        .first()
    )
    if existing_target is None:
        appt = CollegeAdminAppointment(
            college_id=college.id,
            user_id=target.id,
            position="primary_college_admin",
            status="active",
            appointed_by_user_id=founder.id,
            reason=body.reason.strip() or "Appointed by platform founder",
            responded_at=now,
        )
        db.add(appt)
        db.flush()
    else:
        appt = existing_target

    notify_user(
        db,
        user_id=target.id,
        college_id=college.id,
        category="college_admin_decision",
        title=f"Primary College Administrator: {college.name}",
        body="You have been appointed as Primary College Administrator.",
        data={"appointment_id": str(appt.id), "position": "primary_college_admin"},
    )
    write_audit(
        db,
        action="founder.primary_college_admin_appointed",
        entity_type="college_admin_appointment",
        entity_id=appt.id,
        actor_user_id=founder.id,
        college_id=college.id,
        metadata={"target_user_id": str(target.id), "replaced_count": len(prior_primaries)},
    )
    out = {"appointment_id": str(appt.id), "college_id": str(college.id), "user_id": str(target.id), "position": appt.position}
    db.commit()
    return out


@router.get("/founder/colleges/admins")
def founder_list_college_primary_admins(
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    """Founder-only: list every college with its active primary admin and additional admins."""
    colleges = db.query(College).order_by(College.name.asc()).all()
    appts = (
        db.query(CollegeAdminAppointment, User.name, User.email, User.status)
        .join(User, User.id == CollegeAdminAppointment.user_id)
        .filter(CollegeAdminAppointment.status == "active")
        .order_by(CollegeAdminAppointment.created_at.desc())
        .all()
    )
    by_college: dict[UUID, list[tuple[CollegeAdminAppointment, str, str, str]]] = {}
    for row in appts:
        by_college.setdefault(row[0].college_id, []).append(row)

    out = []
    for c in colleges:
        rows = by_college.get(c.id, [])
        primary = next((r for r in rows if r[0].position == "primary_college_admin"), None)
        additionals = [r for r in rows if r[0].position == "additional_college_admin"]
        out.append(
            {
                "college_id": str(c.id),
                "college_name": c.name,
                "college_slug": c.slug,
                "is_active": c.is_active,
                "verification_suspended": c.verification_suspended,
                "primary_admin": (
                    {
                        "appointment_id": str(primary[0].id),
                        "user_id": str(primary[0].user_id),
                        "name": primary[1],
                        "email": primary[2],
                        "user_status": primary[3],
                        "reason": primary[0].reason,
                        "since": (primary[0].responded_at or primary[0].created_at).isoformat(),
                    }
                    if primary is not None
                    else None
                ),
                "additional_admins": [
                    {
                        "appointment_id": str(a[0].id),
                        "user_id": str(a[0].user_id),
                        "name": a[1],
                        "email": a[2],
                        "user_status": a[3],
                    }
                    for a in additionals
                ],
            }
        )
    return out


@router.get("/college-admin/admins/my-pending")
def list_my_pending_college_admin_invites(
    user: User = Depends(require_faculty_or_admin),
    db: Session = Depends(get_db),
):
    """Return pending additional college administrator invitations addressed to the caller."""
    rows = (
        db.query(CollegeAdminAppointment, User.name, College.name)
        .outerjoin(User, User.id == CollegeAdminAppointment.appointed_by_user_id)
        .join(College, College.id == CollegeAdminAppointment.college_id)
        .filter(
            CollegeAdminAppointment.college_id == user.college_id,
            CollegeAdminAppointment.user_id == user.id,
            CollegeAdminAppointment.status == "pending",
        )
        .order_by(CollegeAdminAppointment.created_at.desc())
        .all()
    )
    return [
        {
            "id": str(a.id),
            "college_id": str(a.college_id),
            "college_name": cname,
            "position": a.position,
            "reason": a.reason,
            "invited_by_name": inv_name,
            "created_at": a.created_at.isoformat(),
        }
        for a, inv_name, cname in rows
    ]


@router.get("/college-admin/admins")
def list_college_admins(
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(CollegeAdminAppointment, User.name, User.email, User.status)
        .join(User, User.id == CollegeAdminAppointment.user_id)
        .filter(CollegeAdminAppointment.college_id == user.college_id)
        .order_by(CollegeAdminAppointment.created_at.desc())
        .all()
    )
    return [
        {
            "id": str(a.id),
            "user_id": str(a.user_id),
            "name": uname,
            "email": uemail,
            "user_status": ustatus,
            "position": a.position,
            "status": a.status,
            "reason": a.reason,
            "created_at": a.created_at.isoformat(),
            "responded_at": a.responded_at.isoformat() if a.responded_at else None,
        }
        for a, uname, uemail, ustatus in rows
    ]


@router.post("/college-admin/admins", status_code=status.HTTP_201_CREATED)
def invite_additional_college_admin(
    body: AdditionalAdminInviteRequest,
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    """Disabled by single-admin policy: each college must have exactly one College Administrator."""
    _ = (body, user, db)
    raise HTTPException(
        status_code=409,
        detail=(
            "Each college must have exactly one College Administrator. "
            "Additional College Administrators cannot be appointed; ask a platform Founder to replace the Primary College Administrator if needed."
        ),
    )


@router.post("/college-admin/admins/{appt_id}/respond")
def respond_college_admin_invite(
    appt_id: UUID,
    body: AdminInviteRespondRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    appt = (
        db.query(CollegeAdminAppointment)
        .filter(
            CollegeAdminAppointment.id == appt_id,
            CollegeAdminAppointment.college_id == user.college_id,
            CollegeAdminAppointment.user_id == user.id,
        )
        .with_for_update()
        .first()
    )
    if appt is None:
        raise HTTPException(status_code=404, detail="College admin invitation not found.")
    if appt.status != "pending":
        raise HTTPException(status_code=409, detail=f"Invitation is already {appt.status}.")
    now = datetime.now(UTC)
    appt.responded_at = now
    if body.decision == "accepted":
        if user.role not in ("faculty", "college_admin"):
            raise HTTPException(status_code=409, detail="Only faculty accounts may accept college admin appointments.")
        other_active = (
            db.query(CollegeAdminAppointment.id)
            .filter(
                CollegeAdminAppointment.college_id == user.college_id,
                CollegeAdminAppointment.status == "active",
                CollegeAdminAppointment.id != appt.id,
            )
            .first()
        )
        if other_active is not None:
            raise HTTPException(
                status_code=409,
                detail="This college already has an active College Administrator. Exactly one College Administrator is allowed per college.",
            )
        appt.status = "active"
        user.role = "college_admin"
        user.is_college_admin = True
    else:
        appt.status = "declined"
    write_audit(
        db,
        action=f"college_admin.appointment_{body.decision}",
        entity_type="college_admin_appointment",
        entity_id=appt.id,
        actor_user_id=user.id,
        college_id=user.college_id,
    )
    out = {"id": str(appt.id), "status": appt.status}
    db.commit()
    return out


@router.delete("/college-admin/admins/{appt_id}")
def revoke_additional_college_admin(
    appt_id: UUID,
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    """Unilateral higher-authority revocation of an additional college admin (cannot revoke primary)."""
    assert user.college_id is not None
    is_primary = (
        db.query(CollegeAdminAppointment.id)
        .filter(
            CollegeAdminAppointment.college_id == user.college_id,
            CollegeAdminAppointment.user_id == user.id,
            CollegeAdminAppointment.position == "primary_college_admin",
            CollegeAdminAppointment.status == "active",
        )
        .first()
        is not None
    )
    if not is_primary:
        raise HTTPException(status_code=403, detail="Only the Primary College Administrator may revoke additional admins.")
    appt = (
        db.query(CollegeAdminAppointment)
        .filter(CollegeAdminAppointment.id == appt_id, CollegeAdminAppointment.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if appt is None:
        raise HTTPException(status_code=404, detail="College admin appointment not found.")
    if appt.position == "primary_college_admin":
        raise HTTPException(status_code=403, detail="Only platform founders may replace or revoke the Primary College Administrator.")
    now = datetime.now(UTC)
    appt.status = "revoked"
    appt.revoked_at = now
    appt.revoked_by_user_id = user.id
    other_active = (
        db.query(CollegeAdminAppointment.id)
        .filter(
            CollegeAdminAppointment.college_id == user.college_id,
            CollegeAdminAppointment.user_id == appt.user_id,
            CollegeAdminAppointment.status == "active",
            CollegeAdminAppointment.id != appt.id,
        )
        .first()
    )
    if other_active is None:
        target = db.query(User).filter(User.id == appt.user_id).with_for_update().first()
        if target is not None and target.role == "college_admin":
            target.role = "faculty"
            target.is_college_admin = False
    write_audit(
        db,
        action="college_admin.additional_revoked",
        entity_type="college_admin_appointment",
        entity_id=appt.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"target_user_id": str(appt.user_id)},
    )
    db.commit()
    return {"id": str(appt.id), "status": "revoked"}


@router.get("/college-admin/faculty")
def list_college_faculty(
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(User)
        .filter(
            User.college_id == user.college_id,
            User.role.in_(("faculty", "college_admin")),
        )
        .order_by(User.name.asc())
        .all()
    )
    return [
        {
            "id": str(u.id),
            "name": u.name,
            "email": u.email,
            "role": u.role,
            "status": u.status,
            "disabled_reason": u.disabled_reason,
        }
        for u in rows
    ]


@router.post("/college-admin/faculty/{target_user_id}/deactivate")
async def deactivate_college_faculty(
    target_user_id: UUID,
    body: FacultyDeactivateRequest,
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    """Deactivate a leaving faculty member in this college (revokes sessions, roles, invites, restricted forums; guards sole coordinators)."""
    assert user.college_id is not None
    if target_user_id == user.id:
        raise HTTPException(status_code=409, detail="You cannot deactivate your own account.")
    target = (
        db.query(User)
        .filter(
            User.id == target_user_id,
            User.college_id == user.college_id,
            User.role.in_(("faculty", "college_admin")),
        )
        .with_for_update()
        .first()
    )
    if target is None:
        raise HTTPException(status_code=404, detail="Faculty member not found in your college.")
    # Prevent deactivating an active primary college admin without founder replacement
    has_primary = (
        db.query(CollegeAdminAppointment.id)
        .filter(
            CollegeAdminAppointment.college_id == user.college_id,
            CollegeAdminAppointment.user_id == target.id,
            CollegeAdminAppointment.position == "primary_college_admin",
            CollegeAdminAppointment.status == "active",
        )
        .first()
        is not None
    )
    if has_primary:
        raise HTTPException(
            status_code=409,
            detail="Cannot deactivate the Primary College Administrator. Ask a platform founder to replace them first.",
        )

    # Handover guard: block if target is the sole active faculty_coordinator of any active club
    coord_club_ids = [
        r[0]
        for r in db.query(ClubRole.club_id)
        .filter(
            ClubRole.college_id == user.college_id,
            ClubRole.user_id == target.id,
            ClubRole.role == "faculty_coordinator",
            ClubRole.removed_at.is_(None),
        )
        .all()
    ]
    sole_clubs = []
    for cid in coord_club_ids:
        other = (
            db.query(ClubRole.id)
            .join(User, User.id == ClubRole.user_id)
            .filter(
                ClubRole.college_id == user.college_id,
                ClubRole.club_id == cid,
                ClubRole.role == "faculty_coordinator",
                ClubRole.removed_at.is_(None),
                ClubRole.user_id != target.id,
                User.status == "active",
            )
            .first()
        )
        if other is None:
            cname = db.query(Club.name).filter(Club.id == cid).scalar() or str(cid)
            sole_clubs.append(cname)
    if sole_clubs:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot deactivate sole faculty coordinator of: {', '.join(sole_clubs)}. Hand over coordination first.",
        )

    now = datetime.now(UTC)
    reason = body.reason.strip()
    target.status = "disabled"
    target.disabled_reason = reason
    target.is_college_admin = False
    db.query(UserSession).filter(UserSession.user_id == target.id, UserSession.revoked_at.is_(None)).update(
        {"revoked_at": now}
    )
    db.query(CollegeAdminAppointment).filter(
        CollegeAdminAppointment.college_id == user.college_id,
        CollegeAdminAppointment.user_id == target.id,
        CollegeAdminAppointment.status.in_(("active", "pending")),
    ).update({"status": "revoked", "revoked_at": now, "revoked_by_user_id": user.id}, synchronize_session=False)
    revoked_roles = (
        db.query(ClubRole)
        .filter(ClubRole.college_id == user.college_id, ClubRole.user_id == target.id, ClubRole.removed_at.is_(None))
        .update({"removed_at": now, "removed_by_user_id": user.id, "removal_reason": f"Faculty deactivated: {reason}"}, synchronize_session=False)
    )
    cancelled_invites = (
        db.query(ClubRoleInvitation)
        .filter(ClubRoleInvitation.college_id == user.college_id, ClubRoleInvitation.to_user_id == target.id, ClubRoleInvitation.status == "pending")
        .update({"status": "cancelled", "responded_at": now}, synchronize_session=False)
    )
    removed_teams = (
        db.query(ClubTeamMember)
        .filter(ClubTeamMember.college_id == user.college_id, ClubTeamMember.user_id == target.id, ClubTeamMember.status.in_(("invited", "accepted")))
        .update({"status": "removed", "responded_at": now}, synchronize_session=False)
    )
    db.query(ForumModerator).filter(
        ForumModerator.college_id == user.college_id,
        ForumModerator.user_id == target.id,
        ForumModerator.revoked_at.is_(None),
    ).update({"revoked_at": now, "revoked_by_user_id": user.id}, synchronize_session=False)
    from app.models.stage3 import EventScanner

    db.query(EventScanner).filter(
        EventScanner.college_id == user.college_id,
        EventScanner.user_id == target.id,
        EventScanner.revoked_at.is_(None),
    ).update({"revoked_at": now}, synchronize_session=False)
    restricted_fids = [
        row[0]
        for row in db.query(Forum.id)
        .filter(
            Forum.college_id == user.college_id,
            (Forum.visibility != "public") | (Forum.forum_type != "general"),
        )
        .all()
    ]
    removed_forums = 0
    if restricted_fids:
        removed_forums = (
            db.query(ForumMember)
            .filter(ForumMember.user_id == target.id, ForumMember.forum_id.in_(restricted_fids))
            .delete(synchronize_session=False)
        )
    write_audit(
        db,
        action="college_admin.faculty_deactivated",
        entity_type="user",
        entity_id=target.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={
            "reason": reason,
            "revoked_roles": revoked_roles,
            "cancelled_invites": cancelled_invites,
            "removed_teams": removed_teams,
            "removed_restricted_forums": removed_forums,
        },
    )
    db.commit()
    from app.services.sync_hub import sync_hub

    sync_hub.disconnect_user(target.id, code=4403)
    await hub.disconnect_user_all(target.id)
    return {
        "id": str(target.id),
        "status": target.status,
        "revoked_roles": revoked_roles,
        "removed_restricted_forums": removed_forums,
    }


@router.patch("/college-admin/students/{student_id}/grad-year")
def update_student_grad_year(
    student_id: UUID,
    body: StudentGradYearUpdateRequest,
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    """Authorized college admin correction of a student's graduation year."""
    sp = (
        db.query(StudentProfile)
        .filter(StudentProfile.user_id == student_id, StudentProfile.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if sp is None:
        raise HTTPException(status_code=404, detail="Student profile not found in your college.")
    old_year = sp.grad_year
    sp.grad_year = body.grad_year
    write_audit(
        db,
        action="college_admin.student_grad_year_updated",
        entity_type="student_profile",
        entity_id=student_id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"old_grad_year": old_year, "new_grad_year": body.grad_year, "reason": body.reason.strip()},
    )
    db.commit()
    return {"student_id": str(student_id), "grad_year": sp.grad_year}


@router.get("/college-admin/policy")
def get_college_policy(user: User = Depends(_require_college_admin), db: Session = Depends(get_db)):
    pol = db.query(CollegeVerificationPolicy).filter(CollegeVerificationPolicy.college_id == user.college_id).first()
    if pol is None:
        return {
            "college_id": str(user.college_id),
            "student_reg_regex": None,
            "faculty_emp_regex": None,
            "student_id_prefix": None,
            "faculty_id_prefix": None,
            "eligible_grad_year_min": None,
            "eligible_grad_year_max": None,
            "require_id_verification_self_reg": True,
            "require_id_verification_bulk": True,
            "auto_approve_enabled": False,
        }
    return {
        "college_id": str(pol.college_id),
        "student_reg_regex": pol.student_reg_regex,
        "faculty_emp_regex": pol.faculty_emp_regex,
        "student_id_prefix": pol.student_id_prefix,
        "faculty_id_prefix": pol.faculty_id_prefix,
        "eligible_grad_year_min": pol.eligible_grad_year_min,
        "eligible_grad_year_max": pol.eligible_grad_year_max,
        "require_id_verification_self_reg": pol.require_id_verification_self_reg,
        "require_id_verification_bulk": pol.require_id_verification_bulk,
        "auto_approve_enabled": pol.auto_approve_enabled,
    }


@router.put("/college-admin/policy")
def update_college_policy(
    body: CollegePolicyUpdate,
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    assert user.college_id is not None
    sr = _validate_regex(body.student_reg_regex, "student registration number")
    fr = _validate_regex(body.faculty_emp_regex, "faculty employee ID")
    if (
        body.eligible_grad_year_min is not None
        and body.eligible_grad_year_max is not None
        and body.eligible_grad_year_max < body.eligible_grad_year_min
    ):
        raise HTTPException(status_code=422, detail="eligible_grad_year_max must be >= eligible_grad_year_min.")
    if body.auto_approve_enabled:
        raise HTTPException(
            status_code=422,
            detail="Automatic ID approval is disabled until an automated ML verification provider is connected.",
        )
    pol = db.query(CollegeVerificationPolicy).filter(CollegeVerificationPolicy.college_id == user.college_id).first()
    if pol is None:
        pol = CollegeVerificationPolicy(college_id=user.college_id)
        db.add(pol)
    pol.student_reg_regex = sr
    pol.faculty_emp_regex = fr
    pol.student_id_prefix = body.student_id_prefix.strip() if body.student_id_prefix else None
    pol.faculty_id_prefix = body.faculty_id_prefix.strip() if body.faculty_id_prefix else None
    pol.eligible_grad_year_min = body.eligible_grad_year_min
    pol.eligible_grad_year_max = body.eligible_grad_year_max
    pol.require_id_verification_self_reg = body.require_id_verification_self_reg
    pol.require_id_verification_bulk = body.require_id_verification_bulk
    pol.auto_approve_enabled = False
    pol.updated_by_user_id = user.id
    write_audit(
        db,
        action="college_admin.policy_updated",
        entity_type="college_verification_policy",
        entity_id=user.college_id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={
            "require_id_verification_self_reg": pol.require_id_verification_self_reg,
            "require_id_verification_bulk": pol.require_id_verification_bulk,
        },
    )
    db.commit()
    return get_college_policy(user, db)


@router.get("/college-admin/review-queue")
def college_admin_review_queue(
    status_filter: str = Query(default="pending", pattern="^(pending|approved|rejected|retake|all)$"),
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    q = (
        db.query(IDVerification, User)
        .join(User, User.id == IDVerification.user_id)
        .filter(IDVerification.college_id == user.college_id)
    )
    if status_filter != "all":
        q = q.filter(IDVerification.status == status_filter)
    rows = q.order_by(IDVerification.created_at.asc()).limit(100).all()
    return [
        {
            "id": str(idv.id),
            "status": idv.status,
            "auto_decision": idv.auto_decision,
            "review_reason": idv.review_reason,
            "user_id": str(u.id),
            "user_name": u.name,
            "user_email": u.email,
            "user_role": u.role,
            "created_at": idv.created_at.isoformat(),
        }
        for idv, u in rows
    ]


@router.post("/college-admin/review-queue/{verification_id}/decision")
def college_admin_decide_id(
    verification_id: UUID,
    body: CollegeIdDecision,
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    if body.decision in ("reject", "retake") and not (body.reason and body.reason.strip()):
        raise HTTPException(status_code=422, detail="reason is required for reject or retake.")
    idv = (
        db.query(IDVerification)
        .filter(IDVerification.id == verification_id, IDVerification.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if idv is None:
        raise HTTPException(status_code=404, detail="ID verification submission not found in your college.")
    target = db.query(User).filter(User.id == idv.user_id, User.college_id == user.college_id).with_for_update().first()
    if target is None:
        raise HTTPException(status_code=404, detail="User not found.")
    now = datetime.now(UTC)
    dmap = {
        "approve": ("approved", "active", "ID Verification Approved"),
        "reject": ("rejected", "rejected", "ID Verification Rejected"),
        "retake": ("retake", "retake", "Please Retake Your Live ID Check"),
    }
    idv_status, user_status, title = dmap[body.decision]
    idv.status = idv_status
    idv.review_reason = body.reason.strip() if body.reason else None
    idv.reviewed_at = now
    target.status = user_status
    notify_user(
        db,
        user_id=target.id,
        college_id=target.college_id,
        category="id_decision",
        title=title,
        body=idv.review_reason or "Your college administrator has verified your account.",
        data={"id_verification_id": str(idv.id), "decision": body.decision},
    )
    write_audit(
        db,
        action=f"college_admin.id_{body.decision}",
        entity_type="id_verification",
        entity_id=idv.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"target_user_id": str(target.id)},
    )
    db.commit()
    return {"id": str(idv.id), "verification_status": idv.status, "user_status": target.status}


@router.get("/college-admin/domains")
def college_admin_list_domains(user: User = Depends(_require_college_admin), db: Session = Depends(get_db)):
    rows = (
        db.query(CollegeDomain)
        .filter(CollegeDomain.college_id == user.college_id)
        .order_by(CollegeDomain.domain.asc())
        .all()
    )
    return [
        {"id": str(d.id), "domain": d.domain, "is_active": d.is_active, "allowed_role": d.allowed_role}
        for d in rows
    ]


@router.post("/college-admin/domains", status_code=status.HTTP_201_CREATED)
def college_admin_add_domain(
    body: CollegeDomainCreate,
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    assert user.college_id is not None
    dom_clean = body.domain.strip().lower().lstrip("@")
    if "." not in dom_clean or " " in dom_clean:
        raise HTTPException(status_code=400, detail="Enter a valid domain like college.edu.in.")
    with temporary_system_rls_context(db):
        exists = db.query(CollegeDomain.id).filter(CollegeDomain.domain == dom_clean).first() is not None
    if exists:
        raise HTTPException(status_code=409, detail=f"Domain '{dom_clean}' is already registered.")
    dom = CollegeDomain(
        college_id=user.college_id,
        domain=dom_clean,
        allowed_role=body.allowed_role,
        is_active=True,
    )
    db.add(dom)
    db.flush()
    write_audit(
        db,
        action="college_admin.domain_added",
        entity_type="college_domain",
        entity_id=dom.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"domain": dom_clean, "allowed_role": dom.allowed_role},
    )
    out = {"id": str(dom.id), "domain": dom.domain, "is_active": dom.is_active, "allowed_role": dom.allowed_role}
    db.commit()
    return out


@router.patch("/college-admin/domains/{domain_id}")
def college_admin_toggle_domain(
    domain_id: UUID,
    body: CollegeDomainToggle,
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    dom = db.query(CollegeDomain).filter(CollegeDomain.id == domain_id, CollegeDomain.college_id == user.college_id).first()
    if dom is None:
        raise HTTPException(status_code=404, detail="Domain not found in your college.")
    if body.is_active is not None:
        dom.is_active = body.is_active
    if body.allowed_role is not None:
        dom.allowed_role = body.allowed_role
    write_audit(
        db,
        action="college_admin.domain_updated",
        entity_type="college_domain",
        entity_id=dom.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"domain": dom.domain, "is_active": dom.is_active, "allowed_role": dom.allowed_role},
    )
    db.commit()
    return {"id": str(dom.id), "domain": dom.domain, "is_active": dom.is_active, "allowed_role": dom.allowed_role}


# ---------------------------------------------------------------------------
# 2. Coordinator Limits & Invitation Workflow (No Silent Coordinator Additions)
# ---------------------------------------------------------------------------

class ClubCoordinatorLimitsUpdate(BaseModel):
    max_faculty_coordinators: int | None = Field(default=None, ge=1, le=50)
    max_student_coordinators: int | None = Field(default=None, ge=1, le=100)


class ClubRoleInviteCreate(BaseModel):
    to_user_id: UUID
    role: str = Field(
        pattern="^(faculty_coordinator|faculty_advisor|club_head|senior_core|junior_core|custom)$"
    )
    custom_title: str | None = Field(default=None, max_length=80)
    note: str | None = Field(default=None, max_length=500)
    permissions_json: dict = Field(default_factory=dict)


class ClubRoleInviteDecision(BaseModel):
    decision: str = Field(pattern="^(accepted|declined)$")


@router.patch("/manage/clubs/{club_id}/limits")
def update_club_coordinator_limits(
    club_id: UUID,
    body: ClubCoordinatorLimitsUpdate,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    club, _ = require_club_capability(db, club_id, user, ClubCapability.EDIT_CLUB)
    club.max_faculty_coordinators = body.max_faculty_coordinators
    club.max_student_coordinators = body.max_student_coordinators
    write_audit(
        db,
        action="club.coordinator_limits_updated",
        entity_type="club",
        entity_id=club.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={
            "max_faculty_coordinators": club.max_faculty_coordinators,
            "max_student_coordinators": club.max_student_coordinators,
        },
    )
    db.commit()
    return {
        "club_id": str(club.id),
        "max_faculty_coordinators": club.max_faculty_coordinators,
        "max_student_coordinators": club.max_student_coordinators,
    }


def _check_coordinator_limit(db: Session, club: Club, role: str) -> None:
    limit = (
        club.max_faculty_coordinators
        if role == "faculty_coordinator"
        else club.max_student_coordinators
        if role == "club_head"
        else None
    )
    if limit is None:
        return
    current = (
        db.query(func.count(ClubRole.id))
        .filter(
            ClubRole.club_id == club.id,
            ClubRole.college_id == club.college_id,
            ClubRole.role == role,
            ClubRole.removed_at.is_(None),
        )
        .scalar()
        or 0
    )
    if current >= limit:
        raise HTTPException(status_code=409, detail=f"Club reached max {role.replace('_', ' ')} limit ({limit}).")


@router.post("/manage/clubs/{club_id}/invitations", status_code=status.HTTP_201_CREATED)
def send_club_role_invitation(
    club_id: UUID,
    body: ClubRoleInviteCreate,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    if body.to_user_id == user.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Self-appointment is not allowed. Another authorised user must send this invitation.",
        )
    cleaned_perms = validate_delegated_permissions(body.role, body.permissions_json)
    cap = (
        ClubCapability.MANAGE_FACULTY_ROLES
        if body.role in FACULTY_CLUB_ROLES
        else ClubCapability.MANAGE_STUDENT_COORDS
    )
    # Lock `clubs` first (canonical lock order) before checking limits or inserting invitation.
    club = (
        db.query(Club)
        .filter(Club.id == club_id, Club.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if club is None:
        raise HTTPException(status_code=404, detail="Club not found.")
    from app.services.club_authz import is_college_admin_for_college

    is_admin = is_college_admin_for_college(user, club.college_id)
    if body.role in FACULTY_CLUB_ROLES:
        # Only College Admin (or explicitly delegated manage_faculty_roles) can invite faculty coordinators/advisors.
        if not is_admin:
            require_club_capability(db, club_id, user, ClubCapability.MANAGE_FACULTY_ROLES)
        if "manage_faculty_roles" in cleaned_perms and not is_admin:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only a College Administrator can delegate manage_faculty_roles.",
            )
    else:
        require_club_capability(db, club_id, user, cap)
        if club.approval_status != "approved":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Faculty coordinator approval is required before inviting student club heads or leadership.",
            )
    target = (
        db.query(User)
        .filter(User.id == body.to_user_id, User.college_id == club.college_id, User.status == "active")
        .first()
    )
    if target is None:
        raise HTTPException(status_code=404, detail="Target user not found in your college.")
    allowed_user_roles = ("faculty", "college_admin") if body.role in FACULTY_CLUB_ROLES else ("student",)
    if target.role not in allowed_user_roles:
        raise HTTPException(
            status_code=422,
            detail=f"Role '{body.role}' can only be offered to active {'/'.join(allowed_user_roles)} accounts.",
        )
    _check_coordinator_limit(db, club, body.role)

    already_role = (
        db.query(ClubRole.id)
        .filter(
            ClubRole.club_id == club.id,
            ClubRole.user_id == target.id,
            ClubRole.role == body.role,
            ClubRole.removed_at.is_(None),
        )
        .first()
    )
    if already_role is not None:
        raise HTTPException(status_code=409, detail="User already holds this club role.")

    inv = ClubRoleInvitation(
        college_id=club.college_id,
        club_id=club.id,
        from_user_id=user.id,
        to_user_id=target.id,
        role=body.role,
        custom_title=body.custom_title.strip() if body.custom_title else None,
        note=body.note.strip() if body.note else None,
        permissions_json=cleaned_perms,
        status="pending",
        expires_at=datetime.now(UTC) + timedelta(days=7),
    )
    try:
        with db.begin_nested():
            db.add(inv)
            db.flush()
    except IntegrityError:
        raise HTTPException(status_code=409, detail="A pending invitation already exists for this role.") from None
    sync_club_lifecycle_and_visibility(db, club, actor_user_id=user.id)

    notify_user(
        db,
        user_id=target.id,
        college_id=club.college_id,
        category="club_role_invite",
        title=f"Coordinator Invitation: {club.name}",
        body=f"{user.name} invited you to become {body.role.replace('_', ' ')} for {club.name}.",
        data={"invitation_id": str(inv.id), "club_id": str(club.id), "role": body.role},
    )
    write_audit(
        db,
        action="club.role_invitation_sent",
        entity_type="club_role_invitation",
        entity_id=inv.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"to_user_id": str(target.id), "role": body.role},
    )
    out = {"id": str(inv.id), "status": inv.status, "role": inv.role, "to_user_id": str(target.id)}
    db.commit()
    return out


@router.get("/clubs/my/invitations")
def list_my_club_invitations(user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    rows = (
        db.query(ClubRoleInvitation, Club.name, User.name)
        .join(Club, Club.id == ClubRoleInvitation.club_id)
        .join(User, User.id == ClubRoleInvitation.from_user_id)
        .filter(
            ClubRoleInvitation.college_id == user.college_id,
            ClubRoleInvitation.to_user_id == user.id,
        )
        .order_by(ClubRoleInvitation.created_at.desc())
        .all()
    )
    return [
        {
            "id": str(inv.id),
            "club_id": str(inv.club_id),
            "club_name": cname,
            "from_name": fname,
            "role": inv.role,
            "custom_title": inv.custom_title,
            "note": inv.note,
            "status": inv.status,
            "created_at": inv.created_at.isoformat(),
        }
        for inv, cname, fname in rows
    ]


@router.post("/manage/clubs/{club_id}/invitations/{invite_id}/cancel")
def cancel_club_role_invitation(
    club_id: UUID,
    invite_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Cancel a pending coordinator/advisor invitation before it is accepted."""
    club = (
        db.query(Club)
        .filter(Club.id == club_id, Club.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if club is None:
        raise HTTPException(status_code=404, detail="Club not found.")
    inv = (
        db.query(ClubRoleInvitation)
        .filter(
            ClubRoleInvitation.id == invite_id,
            ClubRoleInvitation.club_id == club.id,
            ClubRoleInvitation.college_id == user.college_id,
        )
        .with_for_update()
        .first()
    )
    if inv is None:
        raise HTTPException(status_code=404, detail="Invitation not found.")
    cap = (
        ClubCapability.MANAGE_FACULTY_ROLES
        if inv.role in FACULTY_CLUB_ROLES
        else ClubCapability.MANAGE_STUDENT_COORDS
    )
    from app.services.club_authz import is_college_admin_for_college

    if inv.role in FACULTY_CLUB_ROLES:
        if not is_college_admin_for_college(user, club.college_id):
            require_club_capability(db, club.id, user, ClubCapability.MANAGE_FACULTY_ROLES)
    else:
        require_club_capability(db, club.id, user, cap)
    if inv.status != "pending":
        raise HTTPException(status_code=409, detail=f"Invitation is already {inv.status}.")
    inv.status = "cancelled"
    inv.responded_at = datetime.now(UTC)
    sync_club_lifecycle_and_visibility(db, club, actor_user_id=user.id)
    notify_user(
        db,
        user_id=inv.to_user_id,
        college_id=club.college_id,
        category="club_role_invite",
        title=f"Invitation Cancelled: {club.name}",
        body=f"The {inv.role.replace('_', ' ')} invitation for {club.name} was cancelled.",
        data={"club_id": str(club.id), "invitation_id": str(inv.id), "status": "cancelled"},
    )
    write_audit(
        db,
        action="club.role_invitation_cancelled",
        entity_type="club_role_invitation",
        entity_id=inv.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"to_user_id": str(inv.to_user_id), "role": inv.role},
    )
    out = {"id": str(inv.id), "status": inv.status}
    db.commit()
    return out


@router.post("/manage/clubs/{club_id}/invitations/{invite_id}/resend")
def resend_club_role_invitation(
    club_id: UUID,
    invite_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Resend a pending, declined, or expired club role invitation with a fresh 7-day expiry."""
    club = (
        db.query(Club)
        .filter(Club.id == club_id, Club.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if club is None:
        raise HTTPException(status_code=404, detail="Club not found.")
    inv = (
        db.query(ClubRoleInvitation)
        .filter(
            ClubRoleInvitation.id == invite_id,
            ClubRoleInvitation.club_id == club.id,
            ClubRoleInvitation.college_id == user.college_id,
        )
        .with_for_update()
        .first()
    )
    if inv is None:
        raise HTTPException(status_code=404, detail="Invitation not found.")
    from app.services.club_authz import is_college_admin_for_college

    if inv.role in FACULTY_CLUB_ROLES:
        if not is_college_admin_for_college(user, club.college_id):
            require_club_capability(db, club.id, user, ClubCapability.MANAGE_FACULTY_ROLES)
    else:
        require_club_capability(db, club.id, user, ClubCapability.MANAGE_STUDENT_COORDS)
    if inv.status == "accepted":
        raise HTTPException(status_code=409, detail="Invitation has already been accepted.")
    if inv.status == "cancelled":
        raise HTTPException(status_code=409, detail="Cancelled invitations cannot be resent; send a new invitation.")

    inv.status = "pending"
    inv.responded_at = None
    inv.expires_at = datetime.now(UTC) + timedelta(days=7)
    sync_club_lifecycle_and_visibility(db, club, actor_user_id=user.id)
    notify_user(
        db,
        user_id=inv.to_user_id,
        college_id=club.college_id,
        category="club_role_invite",
        title=f"Invitation Resent: {club.name}",
        body=f"{user.name} resent your {inv.role.replace('_', ' ')} invitation for {club.name}.",
        data={"invitation_id": str(inv.id), "club_id": str(club.id), "role": inv.role},
    )
    write_audit(
        db,
        action="club.role_invitation_resent",
        entity_type="club_role_invitation",
        entity_id=inv.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"to_user_id": str(inv.to_user_id), "role": inv.role},
    )
    out = {
        "id": str(inv.id),
        "status": inv.status,
        "expires_at": inv.expires_at.isoformat() if inv.expires_at else None,
    }
    db.commit()
    return out


@router.post("/clubs/invitations/{invite_id}/respond")
def respond_club_role_invitation(
    invite_id: UUID,
    body: ClubRoleInviteDecision,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    # Canonical lock order: lock `clubs` FIRST, then `club_role_invitations`.
    meta = (
        db.query(ClubRoleInvitation.club_id)
        .filter(
            ClubRoleInvitation.id == invite_id,
            ClubRoleInvitation.college_id == user.college_id,
            ClubRoleInvitation.to_user_id == user.id,
        )
        .first()
    )
    if meta is None:
        raise HTTPException(status_code=404, detail="Invitation not found.")
    club = (
        db.query(Club)
        .filter(Club.id == meta[0], Club.college_id == user.college_id)
        .with_for_update()
        .one()
    )
    inv = (
        db.query(ClubRoleInvitation)
        .filter(
            ClubRoleInvitation.id == invite_id,
            ClubRoleInvitation.college_id == user.college_id,
            ClubRoleInvitation.to_user_id == user.id,
        )
        .with_for_update()
        .first()
    )
    if inv is None:
        raise HTTPException(status_code=404, detail="Invitation not found.")
    if inv.status != "pending":
        raise HTTPException(status_code=409, detail=f"Invitation is already {inv.status}.")

    now = datetime.now(UTC)
    if inv.expires_at is not None:
        exp_utc = inv.expires_at.replace(tzinfo=UTC) if inv.expires_at.tzinfo is None else inv.expires_at.astimezone(UTC)
        if now > exp_utc:
            inv.status = "expired"
            inv.responded_at = now
            write_audit(
                db,
                action="club.role_invitation_expired",
                entity_type="club_role_invitation",
                entity_id=inv.id,
                actor_user_id=user.id,
                college_id=inv.college_id,
            )
            db.commit()
            raise HTTPException(status_code=409, detail="This invitation has expired.")
    if body.decision == "accepted":
        allowed_user_roles = ("faculty", "college_admin") if inv.role in FACULTY_CLUB_ROLES else ("student",)
        if user.role not in allowed_user_roles:
            raise HTTPException(
                status_code=409,
                detail=f"Your account role is no longer eligible for '{inv.role}'.",
            )
        _check_coordinator_limit(db, club, inv.role)
        inv.status = body.decision
        inv.responded_at = now
        existing = (
            db.query(ClubRole.id)
            .filter(
                ClubRole.club_id == club.id,
                ClubRole.user_id == user.id,
                ClubRole.role == inv.role,
                ClubRole.removed_at.is_(None),
            )
            .first()
        )
        if existing is None:
            db.add(
                ClubRole(
                    college_id=club.college_id,
                    club_id=club.id,
                    user_id=user.id,
                    role=inv.role,
                    custom_title=inv.custom_title,
                    permissions_json=inv.permissions_json or {},
                    appointed_by_user_id=inv.from_user_id,
                )
            )
        # Auto-sync community forums on acceptance
        if inv.role in ("faculty_coordinator", "faculty_advisor"):
            f_fac = _ensure_club_forum(
                db, club=club, forum_type="faculty_coordinators",
                name="Club Faculty Coordination", description="Private faculty coordinator & advisor discussion.",
                visibility="private_hidden", creator_id=inv.from_user_id,
            )
            f_adv = _ensure_club_forum(
                db, club=club, forum_type="faculty_advisors",
                name="Faculty & Advisors Forum", description="Strictly private forum for club faculty coordinators and advisors.",
                visibility="private_hidden", creator_id=inv.from_user_id,
            )
            member_role = "admin" if inv.role == "faculty_coordinator" else "member"
            _ensure_forum_member(db, f_fac, user.id, role=member_role)
            _ensure_forum_member(db, f_adv, user.id, role=member_role)
            if inv.role == "faculty_coordinator":
                admin_forum = (
                    db.query(Forum)
                    .filter(
                        Forum.college_id == club.college_id,
                        Forum.club_id.is_(None),
                        Forum.forum_type == "college_faculty",
                    )
                    .first()
                )
                if admin_forum is None:
                    admin_forum = Forum(
                        college_id=club.college_id,
                        club_id=None,
                        name="Administrator Coordination Forum",
                        description="Private coordination space for College Administrators and active Faculty Coordinators.",
                        visibility="private_hidden",
                        posting_policy="everyone",
                        forum_type="college_faculty",
                        created_by_user_id=user.id,
                    )
                    db.add(admin_forum)
                    db.flush()
                _ensure_forum_member(db, admin_forum, user.id, role="member")
        elif inv.role == "club_head":
            f_fac = _ensure_club_forum(
                db, club=club, forum_type="faculty_coordinators",
                name="Club Faculty Coordination", description="Private coordination for faculty coordinators, advisors, and club heads.",
                visibility="private_hidden", creator_id=inv.from_user_id,
            )
            f_stu = _ensure_club_forum(
                db, club=club, forum_type="student_coordinators",
                name="Club Leadership", description="Private club head & leadership planning space.",
                visibility="private_hidden", creator_id=inv.from_user_id,
            )
            f_org = _ensure_club_forum(
                db, club=club, forum_type="organizing",
                name="Club Organizing", description="All accepted organizing verticals and club leadership.",
                visibility="private_hidden", creator_id=inv.from_user_id,
            )
            _ensure_forum_member(db, f_fac, user.id, role="member")
            _ensure_forum_member(db, f_stu, user.id, role="admin")
            _ensure_forum_member(db, f_org, user.id, role="admin")
        # Authoritative lifecycle:
        # 1. Faculty coordinator acceptance approves club (pending advisor never blocks) and auto-initiates club-head invites.
        # 2. Club becomes visible (is_active=True) automatically once coordinator approved + all required club_heads accepted.
        lifecycle_after = sync_club_lifecycle_and_visibility(db, club, actor_user_id=user.id)
        auto_invited_heads: list[str] = []
        if inv.role == "faculty_coordinator" and lifecycle_after["coordinator_approved"]:
            auto_invited_heads = initiate_designated_club_head_invitations(
                db,
                club,
                actor_user_id=user.id,
                actor_name=user.name,
            )
            lifecycle_after = sync_club_lifecycle_and_visibility(db, club, actor_user_id=user.id)
        if inv.role in ("faculty_coordinator", "faculty_advisor") and lifecycle_after["coordinator_approved"]:
            _ensure_club_forum(
                db, club=club, forum_type="faculty_advisors",
                name="Faculty & Advisors Forum", description="Strictly private forum for club faculty coordinators and advisors.",
                visibility="private_hidden", creator_id=inv.from_user_id,
            )
    else:
        auto_invited_heads = []
        inv.status = body.decision
        inv.responded_at = now
        sync_club_lifecycle_and_visibility(db, club, actor_user_id=user.id)

    notify_user(
        db,
        user_id=inv.from_user_id,
        college_id=inv.college_id,
        category="club_role_invite",
        title=f"Invitation {body.decision.title()}",
        body=f"{user.name} {body.decision} the {inv.role.replace('_', ' ')} role invitation.",
        data={"club_id": str(inv.club_id), "invitation_id": str(inv.id), "status": body.decision},
    )
    write_audit(
        db,
        action=f"club.role_invitation_{body.decision}",
        entity_type="club_role_invitation",
        entity_id=inv.id,
        actor_user_id=user.id,
        college_id=inv.college_id,
    )
    out = {
        "id": str(inv.id),
        "status": inv.status,
        "role": inv.role,
        "club_is_active": club.is_active,
        "club_approval_status": club.approval_status,
        "auto_invited_club_heads": auto_invited_heads,
    }
    _cid, _club_id, _uid, _from_uid = inv.college_id, inv.club_id, user.id, inv.from_user_id
    auto_invited_user_ids: list[UUID] = []
    if auto_invited_heads:
        auto_invited_user_ids = [
            row[0]
            for row in db.query(ClubRoleInvitation.to_user_id)
            .filter(ClubRoleInvitation.id.in_([UUID(x) for x in auto_invited_heads]))
            .all()
        ]
    sync_user_ids = tuple(dict.fromkeys([_uid, _from_uid, *auto_invited_user_ids]))
    db.commit()
    emit_sync(
        college_id=_cid,
        domains=("appointments", "responsibilities", "clubs", "forums", "notifications"),
        user_ids=sync_user_ids,
        club_id=_club_id,
    )
    return out


# ---------------------------------------------------------------------------
# 3. Student Coordinator Organizing Teams & Auto-Forums
# ---------------------------------------------------------------------------

class ClubTeamCreate(BaseModel):
    name: str = Field(min_length=2, max_length=100)
    description: str = Field(default="", max_length=600)
    parent_vertical_id: UUID | None = None


class ClubTeamInvite(BaseModel):
    user_id: UUID
    position: str = Field(default="vertical_member", min_length=2, max_length=64)
    permissions_json: dict = Field(default_factory=dict)


class ClubTeamRespond(BaseModel):
    decision: str = Field(pattern="^(accepted|declined)$")


@router.post("/clubs/{club_id}/teams", status_code=status.HTTP_201_CREATED)
def create_club_team(
    club_id: UUID,
    body: ClubTeamCreate,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    club = (
        db.query(Club)
        .filter(Club.id == club_id, Club.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if club is None:
        raise HTTPException(status_code=404, detail="Club not found.")
    require_club_capability(db, club_id, user, ClubCapability.MANAGE_VERTICALS)
    if body.parent_vertical_id is not None:
        parent_v = (
            db.query(ClubTeam)
            .filter(
                ClubTeam.id == body.parent_vertical_id,
                ClubTeam.club_id == club.id,
                ClubTeam.college_id == club.college_id,
            )
            .first()
        )
        if parent_v is None:
            raise HTTPException(status_code=404, detail="Parent vertical not found in this club.")
    team = ClubTeam(
        college_id=club.college_id,
        club_id=club.id,
        name=body.name.strip(),
        description=body.description.strip(),
        parent_vertical_id=body.parent_vertical_id,
        created_by_user_id=user.id,
    )
    try:
        with db.begin_nested():
            db.add(team)
            db.flush()
    except IntegrityError:
        raise HTTPException(status_code=409, detail="A team with this name already exists in the club.") from None

    # Auto-provision dedicated team forum + ensure club organizing forum exists
    team_forum = _ensure_club_forum(
        db, club=club, forum_type="team",
        name=f"{team.name} Team", description=f"Organizing discussion for the {team.name} team.",
        visibility="private_hidden", creator_id=user.id, team_id=team.id,
    )
    org_forum = _ensure_club_forum(
        db, club=club, forum_type="organizing",
        name="Club Organizing", description="All accepted organizing teams and student coordinators.",
        visibility="private_hidden", creator_id=user.id,
    )
    team.forum_id = team_forum.id
    _ensure_forum_member(db, team_forum, user.id, role="admin")
    _ensure_forum_member(db, org_forum, user.id, role="admin")
    lifecycle_after = sync_club_lifecycle_and_visibility(db, club, actor_user_id=user.id)
    write_audit(
        db,
        action="club.team_created",
        entity_type="club_team",
        entity_id=team.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"club_id": str(club.id), "name": team.name, "forum_id": str(team_forum.id)},
    )
    out = {
        "id": str(team.id),
        "name": team.name,
        "parent_vertical_id": str(team.parent_vertical_id) if team.parent_vertical_id else None,
        "forum_id": str(team_forum.id),
        "club_is_active": club.is_active,
        "eligible_for_visibility": lifecycle_after["eligible_for_visibility"],
    }
    _cid, _club_id, _uid = club.college_id, club.id, user.id
    db.commit()
    emit_sync(
        college_id=_cid,
        domains=("clubs", "responsibilities", "forums"),
        user_ids=(_uid,),
        club_id=_club_id,
    )
    return out


class ClubTeamUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=80)
    description: str | None = Field(default=None, max_length=500)


@router.patch("/clubs/teams/{team_id}")
def update_club_team(
    team_id: UUID,
    body: ClubTeamUpdate,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Edit a club vertical/team name and description."""
    team = (
        db.query(ClubTeam)
        .filter(ClubTeam.id == team_id, ClubTeam.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if team is None:
        raise HTTPException(status_code=404, detail="Club vertical not found.")
    require_club_capability(db, team.club_id, user, ClubCapability.MANAGE_VERTICALS)
    if body.name is not None:
        cleaned_name = body.name.strip()
        if len(cleaned_name) < 2:
            raise HTTPException(status_code=422, detail="Vertical name must be at least 2 characters.")
        team.name = cleaned_name
    if body.description is not None:
        team.description = body.description.strip()
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="A vertical with this name already exists in the club.") from None
    club = db.query(Club).filter(Club.id == team.club_id, Club.college_id == team.college_id).with_for_update().first()
    if club is not None:
        sync_club_lifecycle_and_visibility(db, club, actor_user_id=user.id)
    write_audit(
        db,
        action="club.team_updated",
        entity_type="club_team",
        entity_id=team.id,
        actor_user_id=user.id,
        college_id=team.college_id,
        metadata={"club_id": str(team.club_id), "name": team.name},
    )
    out = {"id": str(team.id), "name": team.name, "description": team.description}
    _cid, _club_id, _uid = team.college_id, team.club_id, user.id
    db.commit()
    emit_sync(college_id=_cid, domains=("clubs", "responsibilities", "forums"), user_ids=(_uid,), club_id=_club_id)
    return out


@router.post("/clubs/{club_id}/verticals/complete")
def complete_club_vertical_setup(
    club_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Explicitly mark a club's vertical structure setup complete (authorized club head only)."""
    club = (
        db.query(Club)
        .filter(Club.id == club_id, Club.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if club is None:
        raise HTTPException(status_code=404, detail="Club not found.")

    roles = get_active_roles(db, club.id, club.college_id, user.id, user_role=user.role)
    caps = get_capabilities_for_roles(roles)
    if "club_head" not in roles or ClubCapability.MANAGE_VERTICALS not in caps:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only an authorized Club Head can complete vertical configuration.",
        )

    if club.approval_status != "approved":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Faculty coordinator approval must be completed first.",
        )

    pending_heads = (
        db.query(ClubRoleInvitation.id)
        .filter(
            ClubRoleInvitation.club_id == club.id,
            ClubRoleInvitation.college_id == club.college_id,
            ClubRoleInvitation.role == "club_head",
            ClubRoleInvitation.status == "pending",
        )
        .first()
    )
    if pending_heads is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="All invited club heads must respond before completing vertical setup.",
        )

    teams = (
        db.query(ClubTeam)
        .filter(ClubTeam.club_id == club.id, ClubTeam.college_id == club.college_id)
        .all()
    )
    valid_teams = [t for t in teams if (t.name or "").strip() and len(t.name.strip()) >= 2]
    if not valid_teams:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Create at least one valid club vertical before completing setup.",
        )

    if club.verticals_configured_at is None:
        club.verticals_configured_at = datetime.now(UTC)
        club.verticals_configured_by_user_id = user.id

    lifecycle_after = sync_club_lifecycle_and_visibility(db, club, actor_user_id=user.id)
    write_audit(
        db,
        action="club.verticals_completed",
        entity_type="club",
        entity_id=club.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"vertical_count": len(valid_teams), "club_is_active": club.is_active},
    )
    out = {
        "club_id": str(club.id),
        "verticals_configured": bool(lifecycle_after["verticals_configured"]),
        "verticals_configured_at": club.verticals_configured_at.isoformat() if club.verticals_configured_at else None,
        "is_active": club.is_active,
        "eligible_for_visibility": bool(lifecycle_after["eligible_for_visibility"]),
    }
    _cid, _club_id, _uid = club.college_id, club.id, user.id
    db.commit()
    emit_sync(college_id=_cid, domains=("clubs", "responsibilities", "forums"), user_ids=(_uid,), club_id=_club_id)
    return out


@router.get("/clubs/{club_id}/teams")
def list_club_teams(club_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    club = db.query(Club).filter(Club.id == club_id, Club.college_id == user.college_id).first()
    if club is None:
        raise HTTPException(status_code=404, detail="Club not found.")
    roles = get_active_roles(db, club.id, club.college_id, user.id, user_role=user.role)
    caps = get_capabilities_for_roles(roles)
    is_manager = ClubCapability.MANAGE_FORUMS in caps or ClubCapability.VIEW_PRIVATE in caps

    teams = (
        db.query(ClubTeam)
        .filter(ClubTeam.club_id == club.id, ClubTeam.college_id == club.college_id)
        .order_by(ClubTeam.name.asc())
        .all()
    )
    out = []
    for tm in teams:
        if is_manager:
            mems = (
                db.query(ClubTeamMember, User.name)
                .join(User, User.id == ClubTeamMember.user_id)
                .filter(ClubTeamMember.team_id == tm.id)
                .all()
            )
            out.append(
                {
                    "id": str(tm.id),
                    "name": tm.name,
                    "description": tm.description,
                    "parent_vertical_id": str(tm.parent_vertical_id) if tm.parent_vertical_id else None,
                    "forum_id": str(tm.forum_id) if tm.forum_id else None,
                    "members": [
                        {"user_id": str(m.user_id), "name": n, "status": m.status, "position": m.position, "permissions": m.permissions_json or {}}
                        for m, n in mems
                    ],
                }
            )
        else:
            own = (
                db.query(ClubTeamMember)
                .filter(
                    ClubTeamMember.team_id == tm.id,
                    ClubTeamMember.user_id == user.id,
                    ClubTeamMember.status == "accepted",
                )
                .first()
            )
            if own is None:
                continue
            out.append(
                {
                    "id": str(tm.id),
                    "name": tm.name,
                    "description": tm.description,
                    "forum_id": str(tm.forum_id) if tm.forum_id else None,
                    "members": [{"user_id": str(user.id), "name": user.name, "status": own.status}],
                }
            )
    return out


@router.post("/clubs/teams/{team_id}/invite", status_code=status.HTTP_201_CREATED)
def invite_to_club_team(
    team_id: UUID,
    body: ClubTeamInvite,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    meta = db.query(ClubTeam.club_id).filter(ClubTeam.id == team_id, ClubTeam.college_id == user.college_id).first()
    if meta is None:
        raise HTTPException(status_code=404, detail="Team not found.")
    club = db.query(Club).filter(Club.id == meta[0], Club.college_id == user.college_id).with_for_update().one()
    if body.user_id == user.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Self-invitation is not allowed. Another authorised leader must invite you.",
        )
    # Allow club managers with MANAGE_VERTICALS OR an accepted Vertical Head of THIS vertical (strictly same team).
    from app.services.club_authz import get_effective_capabilities

    _, caps = get_effective_capabilities(db, club.id, club.college_id, user.id, user_role=user.role)
    is_club_vertical_mgr = ClubCapability.MANAGE_VERTICALS in caps
    caller_vperms: dict = {}
    if not is_club_vertical_mgr:
        caller_vm = (
            db.query(ClubTeamMember)
            .filter(
                ClubTeamMember.team_id == team_id,
                ClubTeamMember.user_id == user.id,
                ClubTeamMember.college_id == club.college_id,
                ClubTeamMember.status == "accepted",
            )
            .first()
        )
        caller_vperms = caller_vm.permissions_json if (caller_vm and isinstance(caller_vm.permissions_json, dict)) else {}
        if not (caller_vm and caller_vperms.get("manage_verticals") is True):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Missing required club capability: manage_verticals",
            )
    team = db.query(ClubTeam).filter(ClubTeam.id == team_id, ClubTeam.college_id == club.college_id).first()
    if team is None:
        raise HTTPException(status_code=404, detail="Team not found.")
    target = (
        db.query(User)
        .filter(User.id == body.user_id, User.college_id == club.college_id, User.role == "student", User.status == "active")
        .first()
    )
    if target is None:
        raise HTTPException(status_code=404, detail="Active student not found in your college.")

    cleaned_vperms = validate_delegated_permissions("custom", body.permissions_json)
    if not is_club_vertical_mgr:
        # Delegated Vertical Heads may ONLY delegate a subset of permissions they explicitly hold themselves.
        allowed_subset = {k for k, v in caller_vperms.items() if v is True} | {c.value for c in caps}
        disallowed = set(cleaned_vperms.keys()) - allowed_subset
        if disallowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Cannot delegate permissions you do not hold: {', '.join(sorted(disallowed))}",
            )
    mem = (
        db.query(ClubTeamMember)
        .filter(ClubTeamMember.team_id == team.id, ClubTeamMember.user_id == target.id)
        .with_for_update()
        .first()
    )
    if mem is None:
        mem = ClubTeamMember(
            team_id=team.id,
            user_id=target.id,
            college_id=club.college_id,
            status="invited",
            position=body.position.strip(),
            permissions_json=cleaned_vperms,
            invited_by_user_id=user.id,
        )
        db.add(mem)
    elif mem.status == "accepted":
        raise HTTPException(status_code=409, detail="Student is already in this team.")
    else:
        mem.status = "invited"
        mem.position = body.position.strip()
        mem.permissions_json = cleaned_vperms
        mem.invited_by_user_id = user.id
        mem.responded_at = None

    notify_user(
        db,
        user_id=target.id,
        college_id=club.college_id,
        category="team_invite",
        title=f"Team Invitation: {team.name} ({club.name})",
        body=f"{user.name} invited you to join the {team.name} organizing team.",
        data={"team_id": str(team.id), "club_id": str(club.id)},
    )
    write_audit(
        db,
        action="club.team_member_invited",
        entity_type="club_team",
        entity_id=team.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"target_user_id": str(target.id), "club_id": str(club.id)},
    )
    _cid, _club_id, _tuid, _uid = club.college_id, club.id, target.id, user.id
    db.commit()
    emit_sync(
        college_id=_cid,
        domains=("clubs", "responsibilities", "notifications"),
        user_ids=(_tuid, _uid),
        club_id=_club_id,
    )
    return {"team_id": str(team.id), "user_id": str(target.id), "status": "invited"}


@router.get("/clubs/my/team-invitations")
def list_my_team_invitations(user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    rows = (
        db.query(ClubTeamMember, ClubTeam, Club.name)
        .join(ClubTeam, ClubTeam.id == ClubTeamMember.team_id)
        .join(Club, Club.id == ClubTeam.club_id)
        .filter(ClubTeamMember.college_id == user.college_id, ClubTeamMember.user_id == user.id)
        .order_by(ClubTeamMember.created_at.desc())
        .all()
    )
    return [
        {
            "team_id": str(tm.id),
            "team_name": tm.name,
            "club_id": str(tm.club_id),
            "club_name": cname,
            "status": m.status,
            "position": m.position,
            "permissions": m.permissions_json or {},
            "forum_id": str(tm.forum_id) if tm.forum_id and m.status == "accepted" else None,
        }
        for m, tm, cname in rows
    ]


@router.post("/clubs/teams/{team_id}/respond")
def respond_team_invitation(
    team_id: UUID,
    body: ClubTeamRespond,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    meta = db.query(ClubTeam.club_id).filter(ClubTeam.id == team_id, ClubTeam.college_id == user.college_id).first()
    if meta is None:
        raise HTTPException(status_code=404, detail="Team invitation not found.")
    club = db.query(Club).filter(Club.id == meta[0], Club.college_id == user.college_id).with_for_update().one()
    mem = (
        db.query(ClubTeamMember)
        .filter(ClubTeamMember.team_id == team_id, ClubTeamMember.user_id == user.id, ClubTeamMember.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if mem is None:
        raise HTTPException(status_code=404, detail="Team invitation not found.")
    if mem.status != "invited":
        raise HTTPException(status_code=409, detail=f"Invitation is already {mem.status}.")

    mem.status = body.decision
    mem.responded_at = datetime.now(UTC)
    if body.decision == "accepted":
        team = db.query(ClubTeam).filter(ClubTeam.id == team_id).one()
        if team.forum_id:
            tf = db.query(Forum).filter(Forum.id == team.forum_id).first()
            if tf is not None:
                _ensure_forum_member(db, tf, user.id, role="member")
        org_forum = _ensure_club_forum(
            db, club=club, forum_type="organizing",
            name="Club Organizing", description="All accepted organizing teams and student coordinators.",
            visibility="private_hidden", creator_id=team.created_by_user_id,
        )
        _ensure_forum_member(db, org_forum, user.id, role="member")
    write_audit(
        db,
        action=f"club.team_invitation_{body.decision}",
        entity_type="club_team",
        entity_id=team_id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"club_id": str(club.id)},
    )
    _cid, _club_id, _uid = club.college_id, club.id, user.id
    db.commit()
    emit_sync(
        college_id=_cid,
        domains=("clubs", "responsibilities", "forums", "notifications"),
        user_ids=(_uid,),
        club_id=_club_id,
    )
    return {"team_id": str(team_id), "status": mem.status}


class ClubTeamMemberUpdate(BaseModel):
    position: str | None = Field(default=None, min_length=2, max_length=64)
    permissions_json: dict | None = None


@router.patch("/clubs/teams/{team_id}/members/{member_user_id}")
def update_team_member(
    team_id: UUID,
    member_user_id: UUID,
    body: ClubTeamMemberUpdate,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Update a vertical member's position title and/or delegated permissions (immediate effect)."""
    if member_user_id == user.id and body.permissions_json is not None:
        raise HTTPException(status_code=403, detail="Cannot grant or modify your own vertical permissions.")
    meta = db.query(ClubTeam.club_id).filter(ClubTeam.id == team_id, ClubTeam.college_id == user.college_id).first()
    if meta is None:
        raise HTTPException(status_code=404, detail="Team not found.")
    club = db.query(Club).filter(Club.id == meta[0], Club.college_id == user.college_id).with_for_update().one()
    require_club_capability(db, club.id, user, ClubCapability.MANAGE_VERTICALS)
    mem = (
        db.query(ClubTeamMember)
        .filter(ClubTeamMember.team_id == team_id, ClubTeamMember.user_id == member_user_id, ClubTeamMember.college_id == club.college_id)
        .with_for_update()
        .first()
    )
    if mem is None or mem.status not in ("invited", "accepted"):
        raise HTTPException(status_code=404, detail="Active or invited vertical member not found.")
    changes: dict[str, object] = {"club_id": str(club.id), "target_user_id": str(member_user_id)}
    if body.position is not None:
        mem.position = body.position.strip()
        changes["position"] = mem.position
    if body.permissions_json is not None:
        cleaned = validate_delegated_permissions("custom", body.permissions_json)
        mem.permissions_json = cleaned
        changes["permissions_json"] = cleaned
    notify_user(
        db,
        user_id=member_user_id,
        college_id=club.college_id,
        category="team_invite",
        title=f"Vertical role updated ({club.name})",
        body=f"Your vertical position/permissions were updated to {mem.position.replace('_', ' ')}.",
        data={"team_id": str(team_id), "club_id": str(club.id)},
    )
    write_audit(
        db,
        action="club.team_member_updated",
        entity_type="club_team",
        entity_id=team_id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata=changes,
    )
    out = {
        "team_id": str(team_id),
        "user_id": str(member_user_id),
        "status": mem.status,
        "position": mem.position,
        "permissions": mem.permissions_json or {},
    }
    _cid, _club_id, _uid = club.college_id, club.id, user.id
    db.commit()
    emit_sync(
        college_id=_cid,
        domains=("clubs", "responsibilities", "notifications"),
        user_ids=(member_user_id, _uid),
        club_id=_club_id,
    )
    return out


@router.delete("/clubs/teams/{team_id}/members/{member_user_id}")
async def remove_team_member(
    team_id: UUID,
    member_user_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    meta = db.query(ClubTeam.club_id).filter(ClubTeam.id == team_id, ClubTeam.college_id == user.college_id).first()
    if meta is None:
        raise HTTPException(status_code=404, detail="Team not found.")
    club = db.query(Club).filter(Club.id == meta[0], Club.college_id == user.college_id).with_for_update().one()
    require_club_capability(db, club.id, user, ClubCapability.MANAGE_VERTICALS)
    team = db.query(ClubTeam).filter(ClubTeam.id == team_id, ClubTeam.college_id == club.college_id).first()
    if team is None:
        raise HTTPException(status_code=404, detail="Team not found.")

    mem = (
        db.query(ClubTeamMember)
        .filter(ClubTeamMember.team_id == team.id, ClubTeamMember.user_id == member_user_id)
        .with_for_update()
        .first()
    )
    if mem is None:
        raise HTTPException(status_code=404, detail="Team member not found.")
    mem.status = "removed"
    mem.responded_at = datetime.now(UTC)

    revoked_forum_ids: list[UUID] = []
    # Immediately revoke access from this team's forum
    if team.forum_id:
        db.query(ForumMember).filter(ForumMember.forum_id == team.forum_id, ForumMember.user_id == member_user_id).delete()
        revoked_forum_ids.append(team.forum_id)

    # Revoke organizing forum access if not a coordinator or member of another accepted team in this club
    other_accepted = (
        db.query(ClubTeamMember.team_id)
        .join(ClubTeam, ClubTeam.id == ClubTeamMember.team_id)
        .filter(
            ClubTeam.club_id == team.club_id,
            ClubTeamMember.user_id == member_user_id,
            ClubTeamMember.status == "accepted",
            ClubTeamMember.team_id != team.id,
        )
        .first()
    )
    active_roles = get_active_roles(db, team.club_id, team.college_id, member_user_id)
    if other_accepted is None and "club_head" not in active_roles and "faculty_coordinator" not in active_roles:
        org = (
            db.query(Forum.id)
            .filter(Forum.club_id == team.club_id, Forum.forum_type == "organizing")
            .first()
        )
        if org is not None:
            db.query(ForumMember).filter(ForumMember.forum_id == org[0], ForumMember.user_id == member_user_id).delete()
            revoked_forum_ids.append(org[0])

    # Immediately revoke active event_scanners duties in this club if user has no remaining vertical or club leadership.
    if other_accepted is None and not (active_roles & {"club_head", "faculty_coordinator"}):
        from app.models.stage3 import Event, EventScanner

        club_ev_ids = [
            eid
            for (eid,) in db.query(Event.id)
            .filter(Event.college_id == team.college_id, Event.club_id == team.club_id)
            .all()
        ]
        if club_ev_ids:
            db.query(EventScanner).filter(
                EventScanner.college_id == team.college_id,
                EventScanner.event_id.in_(club_ev_ids),
                EventScanner.user_id == member_user_id,
                EventScanner.revoked_at.is_(None),
            ).update({"revoked_at": datetime.now(UTC)}, synchronize_session=False)

    notify_user(
        db,
        user_id=member_user_id,
        college_id=club.college_id,
        category="club_role_revoked",
        title=f"Removed from {team.name} ({club.name})",
        body=f"Your membership in the {team.name} vertical for {club.name} was removed.",
        data={"team_id": str(team.id), "club_id": str(club.id), "status": "removed"},
    )
    write_audit(
        db,
        action="club.team_member_removed",
        entity_type="club_team",
        entity_id=team.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"club_id": str(club.id), "removed_user_id": str(member_user_id)},
    )
    _cid, _club_id, _uid = club.college_id, club.id, user.id
    db.commit()
    for fid in revoked_forum_ids:
        await hub.disconnect_user(f"forum:{fid}", member_user_id)
    emit_sync(
        college_id=_cid,
        domains=("clubs", "responsibilities", "forums", "events", "notifications"),
        user_ids=(member_user_id, _uid),
        club_id=_club_id,
    )
    return {"removed": True}


# ---------------------------------------------------------------------------
# 4. Community Forums Provisioning & College-Wide Faculty Forum
# ---------------------------------------------------------------------------

@router.post("/clubs/{club_id}/forums/provision-community")
def provision_club_community_forums(
    club_id: UUID,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    from app.services.club_authz import get_club_in_college, is_college_admin_for_college

    club = get_club_in_college(db, club_id, user)
    if not is_college_admin_for_college(user, club.college_id):
        club, _ = require_club_capability(db, club_id, user, ClubCapability.MANAGE_FORUMS)
    f_fac = _ensure_club_forum(
        db, club=club, forum_type="faculty_coordinators",
        name="Faculty Coordinators", description="Private discussion for faculty coordinators.",
        visibility="private_hidden", creator_id=user.id,
    )
    f_adv = _ensure_club_forum(
        db, club=club, forum_type="faculty_advisors",
        name="Faculty & Advisors Forum", description="Strictly private forum for club faculty coordinators and advisors.",
        visibility="private_hidden", creator_id=user.id,
    )
    f_stu = _ensure_club_forum(
        db, club=club, forum_type="student_coordinators",
        name="Student Coordinators", description="Private discussion for student coordinators.",
        visibility="private_hidden", creator_id=user.id,
    )
    f_org = _ensure_club_forum(
        db, club=club, forum_type="organizing",
        name="Club Organizing", description="All accepted organizing teams and student coordinators.",
        visibility="private_hidden", creator_id=user.id,
    )
    from app.core.database import temporary_system_rls_context

    with temporary_system_rls_context(db):
        f_gen = _ensure_club_forum(
            db, club=club, forum_type="general",
            name="Open Club Forum", description="Open club announcements and student community discussion.",
            visibility="public", creator_id=user.id,
        )
    f_mem = _ensure_club_forum(
        db, club=club, forum_type="club_members",
        name="Club Members Forum", description="Private forum for active official club members.",
        visibility="private_hidden", creator_id=user.id,
    )

    roles = db.query(ClubRole).filter(ClubRole.club_id == club.id, ClubRole.removed_at.is_(None)).all()
    for r in roles:
        if r.role == "faculty_coordinator":
            _ensure_forum_member(db, f_fac, r.user_id, role="admin")
            _ensure_forum_member(db, f_adv, r.user_id, role="admin")
        elif r.role == "faculty_advisor":
            _ensure_forum_member(db, f_fac, r.user_id, role="member")
            _ensure_forum_member(db, f_adv, r.user_id, role="member")
        elif r.role == "club_head":
            _ensure_forum_member(db, f_fac, r.user_id, role="member")
            _ensure_forum_member(db, f_stu, r.user_id, role="admin")
            _ensure_forum_member(db, f_org, r.user_id, role="admin")
            _ensure_forum_member(db, f_mem, r.user_id, role="admin")
            _ensure_forum_member(db, f_gen, r.user_id, role="admin")
        elif r.role in ("senior_core", "junior_core", "custom", "member"):
            _ensure_forum_member(db, f_mem, r.user_id, role="member")
            _ensure_forum_member(db, f_gen, r.user_id, role="member")

    _cid, _club_id = club.college_id, club.id
    db.commit()
    emit_sync(college_id=_cid, domains=("forums", "clubs"), club_id=_club_id)
    return {
        "forums": [
            {"id": str(f.id), "name": f.name, "forum_type": f.forum_type, "visibility": f.visibility}
            for f in (f_fac, f_stu, f_org, f_mem, f_gen)
        ]
    }


@router.get("/forums/college-faculty")
def get_or_create_college_faculty_forum(
    user: User = Depends(require_faculty_or_admin),
    db: Session = Depends(get_db),
):
    """Administrator Coordination Forum: College Administrators + active Faculty Coordinators only."""
    assert user.college_id is not None
    has_coord_appt = (
        db.query(ClubRole.id)
        .filter(
            ClubRole.college_id == user.college_id,
            ClubRole.user_id == user.id,
            ClubRole.role == "faculty_coordinator",
            ClubRole.removed_at.is_(None),
        )
        .first()
        is not None
    )
    if user.role != "college_admin" and not has_coord_appt:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only college administrators and active faculty coordinators may access the Administrator Coordination Forum.",
        )
    f = (
        db.query(Forum)
        .filter(
            Forum.college_id == user.college_id,
            Forum.club_id.is_(None),
            Forum.forum_type == "college_faculty",
        )
        .first()
    )
    if f is None:
        f = Forum(
            college_id=user.college_id,
            club_id=None,
            name="Administrator Coordination Forum",
            description="Private coordination space for College Administrators and active Faculty Coordinators.",
            visibility="private_hidden",
            posting_policy="everyone",
            forum_type="college_faculty",
            created_by_user_id=user.id,
        )
        db.add(f)
        db.flush()
    # Keep membership synced to active college_admin + active faculty_coordinator users only.
    admin_ids = {
        uid
        for (uid,) in db.query(User.id)
        .filter(User.college_id == user.college_id, User.role == "college_admin", User.status == "active")
        .all()
    }
    coord_ids = {
        uid
        for (uid,) in db.query(ClubRole.user_id)
        .filter(
            ClubRole.college_id == user.college_id,
            ClubRole.role == "faculty_coordinator",
            ClubRole.removed_at.is_(None),
        )
        .all()
    }
    allowed_ids = admin_ids | coord_ids
    for uid in allowed_ids:
        _ensure_forum_member(db, f, uid, role="admin" if uid in admin_ids else "member")
    # Immediately remove anyone no longer eligible (e.g., revoked coordinator or demoted admin)
    db.query(ForumMember).filter(
        ForumMember.college_id == user.college_id,
        ForumMember.forum_id == f.id,
        ~ForumMember.user_id.in_(list(allowed_ids) if allowed_ids else [user.id]),
    ).delete(synchronize_session=False)
    out = {"id": str(f.id), "name": f.name, "description": f.description, "forum_type": f.forum_type}
    db.commit()
    return out


# ---------------------------------------------------------------------------
# 5. Student Identity QR & Club Head Verification Scanner
# ---------------------------------------------------------------------------

class StudentIdentityScanRequest(BaseModel):
    qr_payload: str = Field(min_length=8, max_length=512)
    event_id: UUID | None = None


class EventQrScanPayload(BaseModel):
    qr_payload: str = Field(min_length=8, max_length=512)


def _require_active_club_head(db: Session, club_id: UUID, user: User) -> Club:
    club = db.query(Club).filter(Club.id == club_id, Club.college_id == user.college_id).first()
    if club is None:
        raise HTTPException(status_code=404, detail="Club not found.")
    if user.role != "student" or user.status != "active":
        raise HTTPException(status_code=403, detail="Only active student Club Heads can access the student ID scanner.")
    roles = get_active_roles(db, club.id, club.college_id, user.id, user_role=user.role)
    if "club_head" not in roles:
        raise HTTPException(status_code=403, detail="Only authorized active Club Heads of this club can scan student IDs.")
    return club


@router.get("/identity/qr")
def get_my_student_identity_qr(user: User = Depends(require_college_member)):
    """General-purpose Student Identity QR codes are disabled in favour of event-specific registration QRs."""
    raise HTTPException(
        status_code=410,
        detail=(
            "General-purpose Student Identity QR codes are disabled. "
            "Use your event-specific registration QR code inside each confirmed event registration."
        ),
    )


def _scan_club_event_registration_qr(
    *,
    club_id: UUID,
    event_id: UUID | None,
    qr_payload: str,
    user: User,
    db: Session,
) -> dict:
    """Validate an event-specific registration QR token and record attendance + OD (active Club Head only)."""
    from urllib.parse import quote

    from app.models.stage1 import EncryptedFile
    from app.models.stage3 import (
        AttendanceRecord,
        AttendanceSession,
        Event,
        EventRegistration,
        QrTicket,
    )
    from app.services.qr_signing import verify_ticket_payload

    club = _require_active_club_head(db, club_id, user)
    token = qr_payload.strip()
    verified = verify_ticket_payload(token)
    if verified is None:
        raise HTTPException(
            status_code=400,
            detail="Invalid, tampered, or unsupported QR code. Please scan an event-specific registration QR code.",
        )
    reg_id, payload_event_id, payload_user_id = verified
    target_event_id = event_id if event_id is not None else payload_event_id

    ev = (
        db.query(Event)
        .filter(
            Event.id == target_event_id,
            Event.college_id == club.college_id,
            Event.club_id == club.id,
        )
        .first()
    )
    if ev is None:
        raise HTTPException(status_code=404, detail="Event not found for this club.")
    if ev.is_cancelled or not ev.is_published:
        raise HTTPException(status_code=409, detail="Event is cancelled or not published.")

    if payload_event_id != ev.id:
        raise HTTPException(
            status_code=409,
            detail="Cross-event QR rejected: this QR code belongs to a different event.",
        )

    ticket = (
        db.query(QrTicket)
        .filter(
            QrTicket.registration_id == reg_id,
            QrTicket.event_id == ev.id,
            QrTicket.college_id == club.college_id,
        )
        .first()
    )
    if ticket is None or ticket.is_revoked:
        raise HTTPException(
            status_code=409,
            detail="Event QR code has been revoked, expired, or is not active.",
        )

    reg = (
        db.query(EventRegistration)
        .filter(
            EventRegistration.id == reg_id,
            EventRegistration.college_id == club.college_id,
            EventRegistration.event_id == ev.id,
        )
        .with_for_update()
        .first()
    )
    if reg is None or reg.user_id != payload_user_id:
        raise HTTPException(status_code=404, detail="Event registration not found for this QR code.")
    if reg.status != "confirmed":
        raise HTTPException(
            status_code=409,
            detail=f"Registration is '{reg.status}' and not confirmed; QR cannot be used.",
        )

    student = (
        db.query(User)
        .filter(User.id == reg.user_id, User.college_id == club.college_id, User.status == "active")
        .first()
    )
    if student is None:
        raise HTTPException(status_code=404, detail="Student account not found or inactive.")
    if student.role != "student":
        raise HTTPException(status_code=400, detail="QR code does not belong to a student account.")

    already_att = (
        db.query(AttendanceRecord.id)
        .join(AttendanceSession, AttendanceSession.id == AttendanceRecord.session_id)
        .filter(
            AttendanceSession.college_id == club.college_id,
            AttendanceSession.event_id == ev.id,
            AttendanceRecord.college_id == club.college_id,
            AttendanceRecord.registration_id == reg.id,
        )
        .first()
    )
    if already_att is not None:
        raise HTTPException(
            status_code=409,
            detail="Duplicate scan: attendance is already recorded for this student and event.",
        )

    prof = (
        db.query(StudentProfile)
        .filter(StudentProfile.user_id == student.id, StudentProfile.college_id == club.college_id)
        .first()
    )
    idv = (
        db.query(IDVerification)
        .filter(
            IDVerification.user_id == student.id,
            IDVerification.college_id == club.college_id,
            IDVerification.status.in_(("approved", "pending")),
        )
        .order_by(IDVerification.created_at.desc())
        .first()
    )
    has_id_photo = False
    if idv is not None:
        with temporary_system_rls_context(db):
            has_id_photo = (
                db.query(EncryptedFile.id)
                .filter(
                    EncryptedFile.id == idv.id_card_file_id,
                    EncryptedFile.college_id == club.college_id,
                    EncryptedFile.owner_user_id == student.id,
                    EncryptedFile.purpose == "id_card",
                )
                .first()
                is not None
            )

    sess = (
        db.query(AttendanceSession)
        .filter(
            AttendanceSession.college_id == club.college_id,
            AttendanceSession.event_id == ev.id,
            AttendanceSession.is_open.is_(True),
        )
        .order_by(AttendanceSession.created_at.desc())
        .first()
    )
    if sess is None:
        sess = AttendanceSession(
            college_id=club.college_id,
            event_id=ev.id,
            name="Club Head Event QR Check-In",
            created_by_user_id=user.id,
            is_open=True,
        )
        db.add(sess)
        db.flush()

    db.add(
        AttendanceRecord(
            college_id=club.college_id,
            session_id=sess.id,
            registration_id=reg.id,
            scanned_by_user_id=user.id,
            method="qr",
        )
    )
    if ev.od_eligible:
        reg.od_marked = True

    od_eligible = bool(ev.od_eligible)
    od_marked = bool(reg.od_marked)
    od_status = (
        "OD Marked"
        if od_marked
        else ("OD Eligible (Pending)" if od_eligible else "Not OD Eligible")
    )

    write_audit(
        db,
        action="event.event_qr_attendance_recorded",
        entity_type="event_registration",
        entity_id=reg.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"club_id": str(club.id), "event_id": str(ev.id), "od_marked": od_marked},
    )
    notify_coord_ids = [
        uid
        for (uid,) in db.query(ClubRole.user_id)
        .filter(
            ClubRole.club_id == club.id,
            ClubRole.college_id == club.college_id,
            ClubRole.role == "faculty_coordinator",
            ClubRole.removed_at.is_(None),
        )
        .all()
    ]
    for coord_uid in notify_coord_ids:
        notify_user(
            db,
            user_id=coord_uid,
            college_id=club.college_id,
            category="attendance",
            title=f"Attendance & OD Updated: {ev.title}",
            body=f"{student.name} checked in via Event QR ({'OD Marked' if od_marked else 'Attended'}).",
            data={"club_id": str(club.id), "event_id": str(ev.id), "registration_id": str(reg.id), "od_marked": od_marked},
        )

    write_audit(
        db,
        action="club.event_qr_verified",
        entity_type="event_registration",
        entity_id=reg.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"club_id": str(club.id), "has_id_photo": has_id_photo, "event_id": str(ev.id)},
    )
    _cid, _club_id, _stu_id, _scan_uid, _ev_id = club.college_id, club.id, student.id, user.id, ev.id
    db.commit()
    emit_sync(
        college_id=_cid,
        domains=("events", "wallet", "clubs", "notifications"),
        user_ids=tuple(dict.fromkeys([_stu_id, _scan_uid, *notify_coord_ids])),
        club_id=_club_id,
        event_id=_ev_id,
    )

    return {
        "verified": True,
        "student_id": str(student.id),
        "name": student.name,
        "reg_number": prof.reg_number if prof else None,
        "batch": prof.batch if prof else None,
        "stream": prof.stream if prof else None,
        "specialization": prof.specialization if prof else None,
        "grad_year": prof.grad_year if prof else None,
        "id_verification_status": idv.status if idv else "none",
        "has_id_photo": has_id_photo,
        "photo_endpoint": (
            f"/clubs/{club.id}/identity/students/{student.id}/photo?token={quote(token, safe='')}&event_id={ev.id}"
            if has_id_photo
            else None
        ),
        "attendance_recorded": True,
        "attendance_session_id": str(sess.id),
        "registration_id": str(reg.id),
        "registration_status": reg.status,
        "event_id": str(ev.id),
        "event_title": ev.title,
        "od_eligible": od_eligible,
        "od_marked": od_marked,
        "od_status": od_status,
    }


@router.post("/clubs/{club_id}/events/{event_id}/qr/scan")
def scan_club_event_qr(
    club_id: UUID,
    event_id: UUID,
    body: EventQrScanPayload,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Scan an event-specific student registration QR code (active Club Head of that club only)."""
    return _scan_club_event_registration_qr(
        club_id=club_id,
        event_id=event_id,
        qr_payload=body.qr_payload,
        user=user,
        db=db,
    )


@router.post("/clubs/{club_id}/identity/scan")
def scan_student_identity_qr(
    club_id: UUID,
    body: StudentIdentityScanRequest,
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Event-specific registration QR scan endpoint (active Club Head only; generic identity QRs are rejected)."""
    return _scan_club_event_registration_qr(
        club_id=club_id,
        event_id=body.event_id,
        qr_payload=body.qr_payload,
        user=user,
        db=db,
    )


@router.get("/clubs/{club_id}/identity/students/{student_id}/photo")
def get_scanned_student_id_photo(
    club_id: UUID,
    student_id: UUID,
    request: Request,
    token: str = Query(default="", max_length=512),
    event_id: UUID | None = Query(default=None),
    x_identity_qr_token: str = Header(default="", max_length=512),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Stream the decrypted student ID photograph for an active Club Head after event registration QR verification."""
    from fastapi.responses import Response

    from app.models.stage1 import EncryptedFile
    from app.models.stage3 import Event, EventRegistration, QrTicket
    from app.services.file_storage import (
        EncryptedFileCorruptionError,
        EncryptedFileNotFoundError,
        EncryptedFileStorageError,
        encrypted_file_http_error,
        read_encrypted_file_with_audit,
    )
    from app.services.qr_signing import verify_ticket_payload

    club = _require_active_club_head(db, club_id, user)
    raw_token = (x_identity_qr_token or token).strip()
    verified = verify_ticket_payload(raw_token)
    if verified is None:
        raise HTTPException(
            status_code=400,
            detail="Invalid, tampered, or unsupported event registration QR token.",
        )
    reg_id, payload_event_id, qr_student_id = verified
    if qr_student_id != student_id:
        raise HTTPException(status_code=403, detail="QR token does not match this student.")
    if event_id is not None and payload_event_id != event_id:
        raise HTTPException(status_code=403, detail="QR token does not match this event.")

    ev = (
        db.query(Event)
        .filter(
            Event.id == payload_event_id,
            Event.college_id == club.college_id,
            Event.club_id == club.id,
        )
        .first()
    )
    if ev is None:
        raise HTTPException(status_code=403, detail="Event does not belong to this club or college.")

    ticket = (
        db.query(QrTicket)
        .filter(
            QrTicket.registration_id == reg_id,
            QrTicket.event_id == ev.id,
            QrTicket.college_id == club.college_id,
            QrTicket.is_revoked.is_(False),
        )
        .first()
    )
    if ticket is None:
        raise HTTPException(status_code=403, detail="Event registration QR ticket is revoked or inactive.")

    reg = (
        db.query(EventRegistration)
        .filter(
            EventRegistration.id == reg_id,
            EventRegistration.event_id == ev.id,
            EventRegistration.college_id == club.college_id,
            EventRegistration.user_id == student_id,
            EventRegistration.status == "confirmed",
        )
        .first()
    )
    if reg is None:
        raise HTTPException(status_code=403, detail="Confirmed event registration required for photo access.")

    idv = (
        db.query(IDVerification)
        .filter(
            IDVerification.user_id == student_id,
            IDVerification.college_id == club.college_id,
            IDVerification.status.in_(("approved", "pending")),
        )
        .order_by(IDVerification.created_at.desc())
        .first()
    )
    if idv is None:
        raise HTTPException(status_code=404, detail="No submitted college ID image found for this student.")

    with temporary_system_rls_context(db):
        file_row = (
            db.query(EncryptedFile)
            .filter(
                EncryptedFile.id == idv.id_card_file_id,
                EncryptedFile.college_id == club.college_id,
                EncryptedFile.owner_user_id == student_id,
                EncryptedFile.purpose == "id_card",
            )
            .first()
        )
        if file_row is None:
            raise HTTPException(status_code=404, detail="Encrypted ID image file not found.")
        try:
            plaintext = read_encrypted_file_with_audit(
                db,
                file_record=file_row,
                viewer_user_id=user.id,
                reason=f"club_head_qr_id_view:club={club.id}:student={student_id}",
                ip_address=request.client.host if request.client else None,
            )
        except (EncryptedFileNotFoundError, EncryptedFileCorruptionError, EncryptedFileStorageError) as exc:
            raise encrypted_file_http_error(exc) from None
    db.commit()
    return Response(
        content=plaintext,
        media_type=file_row.content_type,
        headers={
            "Cache-Control": "no-store, private",
            "Pragma": "no-cache",
            "X-Content-Type-Options": "nosniff",
        },
    )
