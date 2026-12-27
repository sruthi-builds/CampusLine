"""Stage 6 workflow APIs:
1. College-level verification admin delegation & policies (founder oversight + kill switch).
2. Invitation-based club coordinator appointments & coordinator count limits.
3. Student coordinator organizing teams with dedicated team forums & instant revocation.
4. WhatsApp-Community-style club forums & college-wide faculty discussion forum.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import require_college_member, require_faculty_mgmt, require_founder
from app.api.forums import hub
from app.core.database import get_db, temporary_system_rls_context
from app.models.stage1 import (
    College,
    CollegeAdminRequest,
    CollegeDomain,
    CollegeVerificationPolicy,
    IDVerification,
    User,
)
from app.models.stage2 import (
    Club,
    ClubRole,
    ClubRoleInvitation,
    ClubTeam,
    ClubTeamMember,
)
from app.models.stage4 import Forum, ForumMember
from app.services.audit import notify_all_founders, notify_user, write_audit
from app.services.club_authz import (
    ClubCapability,
    get_active_roles,
    get_capabilities_for_roles,
    require_club_capability,
)

router = APIRouter(tags=["workflows"])


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _require_college_admin(user: User = Depends(require_faculty_mgmt), db: Session = Depends(get_db)) -> User:
    if not user.is_college_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="College verification administrator permission required.",
        )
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
    allowed_role: str = Field(default="both", pattern="^(both|student|faculty_mgmt)$")


class CollegeDomainToggle(BaseModel):
    is_active: bool | None = None
    allowed_role: str | None = Field(default=None, pattern="^(both|student|faculty_mgmt)$")


class CollegeIdDecision(BaseModel):
    decision: str = Field(pattern="^(approve|reject|retake)$")
    reason: str | None = Field(default=None, max_length=500)


@router.post("/college-admin/requests", status_code=status.HTTP_201_CREATED)
def request_college_admin(
    body: CollegeAdminReqCreate,
    user: User = Depends(require_faculty_mgmt),
    db: Session = Depends(get_db),
):
    assert user.college_id is not None
    if user.is_college_admin:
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
    if target is None or target.role != "faculty_mgmt":
        raise HTTPException(status_code=409, detail="Target must be a faculty/management account.")
    if body.decision == "approved" and target.status != "active":
        raise HTTPException(status_code=409, detail="Target account must be active before granting college admin access.")

    now = datetime.now(UTC)
    req.status = body.decision
    req.review_note = body.review_note.strip() or None
    req.reviewed_by_founder_id = founder.id
    req.reviewed_at = now
    if body.decision == "approved":
        target.is_college_admin = True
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
    out = {"id": str(req.id), "status": req.status, "is_college_admin": target.is_college_admin}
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
def founder_revoke_college_admin(
    target_user_id: UUID,
    body: VerificationSuspendToggle,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    """Individually revoke college verification admin permission from a user."""
    target = db.query(User).filter(User.id == target_user_id).with_for_update().first()
    if target is None:
        raise HTTPException(status_code=404, detail="User not found.")
    if not target.is_college_admin:
        return {"user_id": str(target.id), "is_college_admin": False}
    target.is_college_admin = False
    if target.college_id is not None:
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
            metadata={"reason": body.reason.strip()},
        )
    db.commit()
    return {"user_id": str(target.id), "is_college_admin": False}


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
    role: str = Field(pattern="^(faculty_coordinator|advisor|student_coordinator)$")
    custom_title: str | None = Field(default=None, max_length=80)
    note: str | None = Field(default=None, max_length=500)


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
        if role == "student_coordinator"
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
    cap = (
        ClubCapability.MANAGE_FACULTY_ROLES
        if body.role in ("faculty_coordinator", "advisor")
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
    require_club_capability(db, club_id, user, cap)
    target = (
        db.query(User)
        .filter(User.id == body.to_user_id, User.college_id == club.college_id, User.status == "active")
        .first()
    )
    if target is None:
        raise HTTPException(status_code=404, detail="Target user not found in your college.")
    expected_user_role = "faculty_mgmt" if body.role in ("faculty_coordinator", "advisor") else "student"
    if target.role != expected_user_role:
        raise HTTPException(
            status_code=422,
            detail=f"Role '{body.role}' can only be offered to active {expected_user_role} accounts.",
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
        status="pending",
    )
    try:
        with db.begin_nested():
            db.add(inv)
            db.flush()
    except IntegrityError:
        raise HTTPException(status_code=409, detail="A pending invitation already exists for this role.") from None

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
        if inv.role in ("faculty_coordinator", "advisor")
        else ClubCapability.MANAGE_STUDENT_COORDS
    )
    require_club_capability(db, club.id, user, cap)
    if inv.status != "pending":
        raise HTTPException(status_code=409, detail=f"Invitation is already {inv.status}.")
    inv.status = "cancelled"
    inv.responded_at = datetime.now(UTC)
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
    if body.decision == "accepted":
        expected_user_role = "faculty_mgmt" if inv.role in ("faculty_coordinator", "advisor") else "student"
        if user.role != expected_user_role:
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
                    permissions_json={},
                    appointed_by_user_id=inv.from_user_id,
                )
            )
        # Auto-sync community forums on acceptance
        if inv.role == "faculty_coordinator":
            f_fac = _ensure_club_forum(
                db, club=club, forum_type="faculty_coordinators",
                name="Faculty Coordinators", description="Private faculty coordinator discussion.",
                visibility="private_hidden", creator_id=inv.from_user_id,
            )
            _ensure_forum_member(db, f_fac, user.id, role="admin")
        elif inv.role == "student_coordinator":
            f_stu = _ensure_club_forum(
                db, club=club, forum_type="student_coordinators",
                name="Student Coordinators", description="Private student coordinator planning space.",
                visibility="private_hidden", creator_id=inv.from_user_id,
            )
            f_org = _ensure_club_forum(
                db, club=club, forum_type="organizing",
                name="Club Organizing", description="All accepted organizing teams and student coordinators.",
                visibility="private_hidden", creator_id=inv.from_user_id,
            )
            _ensure_forum_member(db, f_stu, user.id, role="admin")
            _ensure_forum_member(db, f_org, user.id, role="admin")
    else:
        inv.status = body.decision
        inv.responded_at = now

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
    out = {"id": str(inv.id), "status": inv.status, "role": inv.role}
    db.commit()
    return out


# ---------------------------------------------------------------------------
# 3. Student Coordinator Organizing Teams & Auto-Forums
# ---------------------------------------------------------------------------

class ClubTeamCreate(BaseModel):
    name: str = Field(min_length=2, max_length=100)
    description: str = Field(default="", max_length=600)


class ClubTeamInvite(BaseModel):
    user_id: UUID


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
    require_club_capability(db, club_id, user, ClubCapability.MANAGE_FORUMS)
    team = ClubTeam(
        college_id=club.college_id,
        club_id=club.id,
        name=body.name.strip(),
        description=body.description.strip(),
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
    write_audit(
        db,
        action="club.team_created",
        entity_type="club_team",
        entity_id=team.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"club_id": str(club.id), "name": team.name, "forum_id": str(team_forum.id)},
    )
    out = {"id": str(team.id), "name": team.name, "forum_id": str(team_forum.id)}
    db.commit()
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
                    "forum_id": str(tm.forum_id) if tm.forum_id else None,
                    "members": [
                        {"user_id": str(m.user_id), "name": n, "status": m.status}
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
    require_club_capability(db, club.id, user, ClubCapability.MANAGE_FORUMS)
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
            invited_by_user_id=user.id,
        )
        db.add(mem)
    elif mem.status == "accepted":
        raise HTTPException(status_code=409, detail="Student is already in this team.")
    else:
        mem.status = "invited"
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
    db.commit()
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
    db.commit()
    return {"team_id": str(team_id), "status": mem.status}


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
    require_club_capability(db, club.id, user, ClubCapability.MANAGE_FORUMS)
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
    if other_accepted is None and "student_coordinator" not in active_roles and "faculty_coordinator" not in active_roles:
        org = (
            db.query(Forum.id)
            .filter(Forum.club_id == team.club_id, Forum.forum_type == "organizing")
            .first()
        )
        if org is not None:
            db.query(ForumMember).filter(ForumMember.forum_id == org[0], ForumMember.user_id == member_user_id).delete()
            revoked_forum_ids.append(org[0])

    write_audit(
        db,
        action="club.team_member_removed",
        entity_type="club_team",
        entity_id=team.id,
        actor_user_id=user.id,
        college_id=club.college_id,
        metadata={"club_id": str(club.id), "removed_user_id": str(member_user_id)},
    )
    db.commit()
    for fid in revoked_forum_ids:
        await hub.disconnect_user(f"forum:{fid}", member_user_id)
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
    club, _ = require_club_capability(db, club_id, user, ClubCapability.MANAGE_FORUMS)
    f_fac = _ensure_club_forum(
        db, club=club, forum_type="faculty_coordinators",
        name="Faculty Coordinators", description="Private discussion for faculty coordinators.",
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
    f_gen = _ensure_club_forum(
        db, club=club, forum_type="general",
        name="General Club Forum", description="Open club announcements and community discussion.",
        visibility="public", creator_id=user.id,
    )

    roles = db.query(ClubRole).filter(ClubRole.club_id == club.id, ClubRole.removed_at.is_(None)).all()
    for r in roles:
        if r.role == "faculty_coordinator":
            _ensure_forum_member(db, f_fac, r.user_id, role="admin")
        elif r.role == "student_coordinator":
            _ensure_forum_member(db, f_stu, r.user_id, role="admin")
            _ensure_forum_member(db, f_org, r.user_id, role="admin")
            _ensure_forum_member(db, f_gen, r.user_id, role="admin")
        elif r.role == "member":
            _ensure_forum_member(db, f_gen, r.user_id, role="member")

    db.commit()
    return {
        "forums": [
            {"id": str(f.id), "name": f.name, "forum_type": f.forum_type, "visibility": f.visibility}
            for f in (f_fac, f_stu, f_org, f_gen)
        ]
    }


@router.get("/forums/college-faculty")
def get_or_create_college_faculty_forum(
    user: User = Depends(require_faculty_mgmt),
    db: Session = Depends(get_db),
):
    assert user.college_id is not None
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
            name="Faculty Common Room",
            description="College-wide discussion forum for verified faculty and management.",
            visibility="private_hidden",
            posting_policy="everyone",
            forum_type="college_faculty",
            created_by_user_id=user.id,
        )
        db.add(f)
        db.flush()
    _ensure_forum_member(db, f, user.id, role="member")
    out = {"id": str(f.id), "name": f.name, "description": f.description, "forum_type": f.forum_type}
    db.commit()
    return out
