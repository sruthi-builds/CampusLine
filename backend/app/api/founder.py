"""Founder-only dashboard APIs: domains, ID review queue, audited ID viewer, users, reports, audit."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import Response
from sqlalchemy.orm import Session

from app.api.deps import require_founder
from app.api.serializers import serialize_user
from app.core.database import get_db
from app.models.stage1 import (
    AuditLog,
    College,
    CollegeDomain,
    EncryptedFile,
    IDFileAccessLog,
    IDVerification,
    Report,
    User,
    UserSession,
)
from app.schemas.stage1 import (
    AccountStatusRequest,
    DomainCreateRequest,
    DomainToggleRequest,
    IDDecisionRequest,
    ReportResolveRequest,
)
from app.services.audit import notify_user, write_audit
from app.services.file_storage import (
    EncryptedFileCorruptionError,
    EncryptedFileNotFoundError,
    EncryptedFileStorageError,
    encrypted_file_http_error,
    read_encrypted_file_with_audit,
)

router = APIRouter(prefix="/founder", tags=["founder"])


# --- Approved Colleges & Email Domains ---
@router.get("/domains")
def founder_list_domains(
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(CollegeDomain, College)
        .join(College, College.id == CollegeDomain.college_id)
        .order_by(College.name.asc(), CollegeDomain.domain.asc())
        .all()
    )
    return [
        {
            "id": str(d.id),
            "domain": d.domain,
            "is_active": d.is_active,
            "college_id": str(c.id),
            "college_name": c.name,
            "college_slug": c.slug,
            "college_timezone": c.timezone,
            "college_city": c.city,
        }
        for d, c in rows
    ]


@router.post("/domains", status_code=status.HTTP_201_CREATED)
def founder_add_domain(
    body: DomainCreateRequest,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    domain_clean = body.domain.strip().lower().lstrip("@")
    if "." not in domain_clean or " " in domain_clean:
        raise HTTPException(status_code=400, detail="Enter a valid domain like snuchennai.edu.in")

    if db.query(CollegeDomain).filter(CollegeDomain.domain == domain_clean).first() is not None:
        raise HTTPException(status_code=409, detail=f"Domain '{domain_clean}' already exists")

    if body.college_id is not None:
        college = db.query(College).filter(College.id == body.college_id).first()
        if college is None:
            raise HTTPException(status_code=404, detail="College not found")
    else:
        if not body.college_name or not body.college_slug:
            raise HTTPException(
                status_code=400,
                detail="Provide either college_id or both college_name and college_slug",
            )
        college = College(
            name=body.college_name.strip(),
            slug=body.college_slug.strip().lower(),
            timezone=body.college_timezone.strip() or "Asia/Kolkata",
            city=body.college_city.strip() if body.college_city else None,
        )
        db.add(college)
        db.flush()

    dom = CollegeDomain(
        college_id=college.id,
        domain=domain_clean,
        added_by_founder_id=founder.id,
        is_active=True,
    )
    db.add(dom)
    db.flush()

    write_audit(
        db,
        action="founder.domain_added",
        entity_type="college_domain",
        entity_id=dom.id,
        actor_user_id=founder.id,
        college_id=college.id,
        metadata={"domain": domain_clean, "college_name": college.name},
    )
    db.commit()
    return {
        "id": str(dom.id),
        "domain": dom.domain,
        "college_id": str(college.id),
        "college_name": college.name,
        "is_active": dom.is_active,
    }


@router.patch("/domains/{domain_id}")
def founder_toggle_domain(
    domain_id: UUID,
    body: DomainToggleRequest,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    dom = db.query(CollegeDomain).filter(CollegeDomain.id == domain_id).first()
    if dom is None:
        raise HTTPException(status_code=404, detail="Domain not found")
    dom.is_active = body.is_active
    write_audit(
        db,
        action="founder.domain_toggled",
        entity_type="college_domain",
        entity_id=dom.id,
        actor_user_id=founder.id,
        college_id=dom.college_id,
        metadata={"domain": dom.domain, "is_active": dom.is_active},
    )
    db.commit()
    return {"id": str(dom.id), "domain": dom.domain, "is_active": dom.is_active}


# --- ID Verification Review Queue & Audited Private File Access ---
@router.get("/id-queue")
def founder_list_id_queue(
    status_filter: str = Query(default="pending"),
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    q = (
        db.query(IDVerification, User, College)
        .join(User, User.id == IDVerification.user_id)
        .join(College, College.id == IDVerification.college_id)
    )
    if status_filter != "all":
        q = q.filter(IDVerification.status == status_filter)
    rows = q.order_by(IDVerification.created_at.asc()).limit(100).all()

    return [
        {
            "id": str(idv.id),
            "mode": "student_id_only" if (idv.checks_summary_json or {}).get("mode") == "student_id_only" else "id_and_selfie",
            "status": idv.status,
            "auto_decision": idv.auto_decision,
            "capture_source": idv.capture_source,
            "liveness_prompt": idv.liveness_prompt,
            "liveness_confirmed": idv.liveness_confirmed,
            "checks": idv.checks_summary_json,
            "review_reason": idv.review_reason,
            "created_at": idv.created_at.isoformat(),
            "reviewed_at": idv.reviewed_at.isoformat() if idv.reviewed_at else None,
            "user": {
                "id": str(u.id),
                "name": u.name,
                "email": u.email,
                "role": u.role,
                "status": u.status,
                "college_name": c.name,
            },
            "id_card_file_id": str(idv.id_card_file_id),
            "selfie_file_id": (
                None
                if (idv.selfie_file_id is None or (idv.checks_summary_json or {}).get("mode") == "student_id_only")
                else str(idv.selfie_file_id)
            ),
        }
        for idv, u, c in rows
    ]


@router.get("/id-queue/{verification_id}/files/{kind}")
def founder_view_id_file(
    verification_id: UUID,
    kind: str,
    request: Request,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    if kind not in ("id_card", "selfie"):
        raise HTTPException(status_code=400, detail="kind must be 'id_card' or 'selfie'")

    idv = db.query(IDVerification).filter(IDVerification.id == verification_id).first()
    if idv is None:
        raise HTTPException(status_code=404, detail="ID verification submission not found")

    if kind == "selfie" and (
        idv.selfie_file_id is None or (idv.checks_summary_json or {}).get("mode") == "student_id_only"
    ):
        raise HTTPException(status_code=404, detail="No selfie submitted for student ID-only verification")
    file_id = idv.id_card_file_id if kind == "id_card" else idv.selfie_file_id
    if file_id is None:
        raise HTTPException(status_code=404, detail="Encrypted file record missing")
    file_row = db.query(EncryptedFile).filter(EncryptedFile.id == file_id).first()
    if file_row is None:
        raise HTTPException(status_code=404, detail="Encrypted file record missing")

    try:
        plaintext = read_encrypted_file_with_audit(
            db,
            file_record=file_row,
            viewer_user_id=founder.id,
            reason=f"founder_review_queue:{kind}:idv={verification_id}",
            ip_address=request.client.host if request.client else None,
        )
    except (EncryptedFileNotFoundError, EncryptedFileCorruptionError, EncryptedFileStorageError) as exc:
        raise encrypted_file_http_error(exc) from None
    write_audit(
        db,
        action="founder.id_file_viewed",
        entity_type="encrypted_file",
        entity_id=file_row.id,
        actor_user_id=founder.id,
        college_id=idv.college_id,
        metadata={"kind": kind, "id_verification_id": str(idv.id)},
    )
    db.commit()
    return Response(content=plaintext, media_type=file_row.content_type)


@router.post("/id-queue/{verification_id}/decision")
def founder_decide_id(
    verification_id: UUID,
    body: IDDecisionRequest,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    idv = (
        db.query(IDVerification)
        .filter(IDVerification.id == verification_id)
        .with_for_update()
        .first()
    )
    if idv is None:
        raise HTTPException(status_code=404, detail="ID verification not found")

    target_user = db.query(User).filter(User.id == idv.user_id).with_for_update().first()
    if target_user is None:
        raise HTTPException(status_code=404, detail="User not found")

    now = datetime.now(UTC)
    decision_map = {
        "approve": ("approved", "active", "ID Verification Approved"),
        "reject": ("rejected", "rejected", "ID Verification Rejected"),
        "retake": ("retake", "retake", "Please Retake Your Live ID Check"),
    }
    idv_status, user_status, note_title = decision_map[body.decision]
    idv.status = idv_status
    idv.review_reason = body.reason.strip() if body.reason else None
    idv.reviewed_by_founder_id = founder.id
    idv.reviewed_at = now
    target_user.status = user_status

    notify_user(
        db,
        user_id=target_user.id,
        college_id=target_user.college_id,
        category="id_decision",
        title=note_title,
        body=idv.review_reason or "Your CampusLine account is now active.",
        data={"id_verification_id": str(idv.id), "decision": body.decision},
    )
    write_audit(
        db,
        action=f"founder.id_{body.decision}",
        entity_type="id_verification",
        entity_id=idv.id,
        actor_user_id=founder.id,
        college_id=idv.college_id,
        metadata={"target_user_id": str(target_user.id), "reason": idv.review_reason},
    )
    db.commit()
    return {
        "id": str(idv.id),
        "verification_status": idv.status,
        "user_status": target_user.status,
        "review_reason": idv.review_reason,
    }


# --- Searchable User Database, Disable & Restore ---
@router.get("/users")
def founder_search_users(
    q: str = Query(default="", max_length=120),
    role: str = Query(default="all"),
    status_filter: str = Query(default="all"),
    college_id: UUID | None = Query(default=None),
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    query = db.query(User)
    if q.strip():
        pattern = f"%{q.strip()}%"
        query = query.filter((User.name.ilike(pattern)) | (User.email.ilike(pattern)))
    if role != "all":
        query = query.filter(User.role == role)
    if status_filter != "all":
        query = query.filter(User.status == status_filter)
    if college_id is not None:
        query = query.filter(User.college_id == college_id)

    users = query.order_by(User.created_at.desc()).limit(100).all()
    return [serialize_user(db, u) for u in users]


@router.post("/users/{user_id}/disable")
async def founder_disable_user(
    user_id: UUID,
    body: AccountStatusRequest,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    from app.api.forums import hub
    from app.core.database import temporary_system_rls_context
    from app.models.stage1 import CollegeAdminAppointment
    from app.models.stage2 import ClubRole, ClubRoleInvitation, ClubTeamMember
    from app.models.stage3 import EventScanner
    from app.models.stage4 import Forum, ForumMember, ForumModerator

    target = db.query(User).filter(User.id == user_id).with_for_update().first()
    if target is None:
        raise HTTPException(status_code=404, detail="User not found")
    if target.role == "founder":
        raise HTTPException(status_code=400, detail="Cannot disable a founder account via API")

    now = datetime.now(UTC)
    reason = body.reason.strip()
    prev_college_admin = target.role == "college_admin"
    target.status = "disabled"
    target.disabled_reason = reason
    target.is_college_admin = False
    db.query(UserSession).filter(UserSession.user_id == target.id, UserSession.revoked_at.is_(None)).update(
        {"revoked_at": now}
    )

    revoked_roles = 0
    cancelled_invites = 0
    removed_teams = 0
    removed_forum_memberships = 0
    revoked_admin_appts = 0
    revoked_forum_mods = 0
    with temporary_system_rls_context(db):
        revoked_admin_appts = (
            db.query(CollegeAdminAppointment)
            .filter(
                CollegeAdminAppointment.user_id == target.id,
                CollegeAdminAppointment.status.in_(("active", "pending")),
            )
            .update({"status": "revoked", "revoked_at": now, "revoked_by_user_id": founder.id}, synchronize_session=False)
        )
        revoked_forum_mods = (
            db.query(ForumModerator)
            .filter(ForumModerator.user_id == target.id, ForumModerator.revoked_at.is_(None))
            .update({"revoked_at": now, "revoked_by_user_id": founder.id}, synchronize_session=False)
        )
        db.query(EventScanner).filter(
            EventScanner.user_id == target.id, EventScanner.revoked_at.is_(None)
        ).update({"revoked_at": now}, synchronize_session=False)
        revoked_roles = (
            db.query(ClubRole)
            .filter(ClubRole.user_id == target.id, ClubRole.removed_at.is_(None))
            .update(
                {
                    "removed_at": now,
                    "removed_by_founder_id": founder.id,
                    "removal_reason": f"Account disabled: {reason}",
                },
                synchronize_session=False,
            )
        )
        cancelled_invites = (
            db.query(ClubRoleInvitation)
            .filter(ClubRoleInvitation.to_user_id == target.id, ClubRoleInvitation.status == "pending")
            .update({"status": "cancelled", "responded_at": now}, synchronize_session=False)
        )
        removed_teams = (
            db.query(ClubTeamMember)
            .filter(ClubTeamMember.user_id == target.id, ClubTeamMember.status.in_(("invited", "accepted")))
            .update({"status": "removed", "responded_at": now}, synchronize_session=False)
        )
        restricted_forum_ids = [
            row[0]
            for row in db.query(Forum.id)
            .filter(
                Forum.college_id == target.college_id,
                (Forum.visibility != "public") | (Forum.forum_type != "general"),
            )
            .all()
        ]
        if restricted_forum_ids:
            removed_forum_memberships = (
                db.query(ForumMember)
                .filter(
                    ForumMember.user_id == target.id,
                    ForumMember.forum_id.in_(restricted_forum_ids),
                )
                .delete(synchronize_session=False)
            )
            if removed_forum_memberships:
                write_audit(
                    db,
                    action="forum.member_removed",
                    entity_type="user",
                    entity_id=target.id,
                    actor_user_id=founder.id,
                    college_id=target.college_id,
                    metadata={
                        "removed_user_id": str(target.id),
                        "reason": "account_disabled",
                        "count": removed_forum_memberships,
                    },
                )

    write_audit(
        db,
        action="founder.user_disabled",
        entity_type="user",
        entity_id=target.id,
        actor_user_id=founder.id,
        college_id=target.college_id,
        metadata={
            "reason": target.disabled_reason,
            "previous_is_college_admin": prev_college_admin,
            "revoked_admin_appointments": revoked_admin_appts,
            "revoked_forum_moderators": revoked_forum_mods,
            "revoked_club_roles": revoked_roles,
            "cancelled_invitations": cancelled_invites,
            "removed_team_memberships": removed_teams,
            "removed_restricted_forum_memberships": removed_forum_memberships,
        },
    )
    db.commit()
    from app.services.sync_hub import sync_hub

    sync_hub.disconnect_user(target.id, code=4403)
    await hub.disconnect_user_all(target.id)
    return {
        "id": str(target.id),
        "status": target.status,
        "disabled_reason": target.disabled_reason,
        "revoked_club_roles": revoked_roles,
        "removed_restricted_forum_memberships": removed_forum_memberships,
    }


@router.post("/users/{user_id}/restore")
def founder_restore_user(
    user_id: UUID,
    body: AccountStatusRequest,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    target = db.query(User).filter(User.id == user_id).with_for_update().first()
    if target is None:
        raise HTTPException(status_code=404, detail="User not found")
    if target.role == "founder":
        raise HTTPException(status_code=400, detail="Founder account is managed via environment")
    if target.status != "disabled":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Only disabled accounts can be restored (current status: {target.status}).",
        )
    latest_idv = (
        db.query(IDVerification)
        .filter(IDVerification.user_id == target.id)
        .order_by(IDVerification.created_at.desc())
        .first()
    )
    if latest_idv is not None and latest_idv.status == "rejected":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot restore an account whose latest ID verification was rejected. Review the ID decision first.",
        )

    next_status = "pending_activation" if target.email_verified_at is None else "active"
    target.status = next_status
    target.disabled_reason = None
    write_audit(
        db,
        action="founder.user_restored",
        entity_type="user",
        entity_id=target.id,
        actor_user_id=founder.id,
        college_id=target.college_id,
        metadata={"reason": body.reason.strip(), "restored_status": next_status},
    )
    db.commit()
    return {"id": str(target.id), "status": target.status}


# --- Reports ---
@router.get("/reports")
def founder_list_reports(
    status_filter: str = Query(default="open"),
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    query = db.query(Report)
    if status_filter != "all":
        query = query.filter(Report.status == status_filter)
    rows = query.order_by(Report.created_at.desc()).limit(100).all()

    result = []
    for r in rows:
        reporter = db.query(User).filter(User.id == r.reporter_user_id).first()
        target = db.query(User).filter(User.id == r.target_id).first() if r.target_type == "user" else None
        result.append(
            {
                "id": str(r.id),
                "target_type": r.target_type,
                "target_id": str(r.target_id),
                "target_name": target.name if target else None,
                "target_email": target.email if target else None,
                "reporter_name": reporter.name if reporter else None,
                "reason": r.reason,
                "details": r.details,
                # Founders ONLY see reported message snapshot — never private unread chats.
                "reported_message_snapshot": r.reported_message_snapshot,
                "status": r.status,
                "resolution_note": r.resolution_note,
                "created_at": r.created_at.isoformat(),
                "resolved_at": r.resolved_at.isoformat() if r.resolved_at else None,
            }
        )
    return result


@router.post("/reports/{report_id}/resolve")
def founder_resolve_report(
    report_id: UUID,
    body: ReportResolveRequest,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    r = db.query(Report).filter(Report.id == report_id).with_for_update().first()
    if r is None:
        raise HTTPException(status_code=404, detail="Report not found")
    r.status = body.status
    r.resolution_note = body.resolution_note.strip()
    r.handled_by_founder_id = founder.id
    r.resolved_at = datetime.now(UTC)
    write_audit(
        db,
        action="founder.report_resolved",
        entity_type="report",
        entity_id=r.id,
        actor_user_id=founder.id,
        college_id=r.college_id,
        metadata={"status": r.status, "note": r.resolution_note},
    )
    db.commit()
    return {"id": str(r.id), "status": r.status, "resolution_note": r.resolution_note}


# --- Audit Logs & ID File Access Logs ---
@router.get("/audit-logs")
def founder_audit_logs(
    limit: int = Query(default=100, ge=1, le=300),
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    logs = db.query(AuditLog).order_by(AuditLog.created_at.desc()).limit(limit).all()
    id_access = db.query(IDFileAccessLog).order_by(IDFileAccessLog.created_at.desc()).limit(limit).all()
    return {
        "audit_logs": [
            {
                "id": str(a.id),
                "action": a.action,
                "entity_type": a.entity_type,
                "entity_id": a.entity_id,
                "actor_user_id": str(a.actor_user_id) if a.actor_user_id else None,
                "college_id": str(a.college_id) if a.college_id else None,
                "metadata": a.metadata_json,
                "created_at": a.created_at.isoformat(),
            }
            for a in logs
        ],
        "id_file_access_logs": [
            {
                "id": str(x.id),
                "file_id": str(x.file_id),
                "viewer_user_id": str(x.viewer_user_id),
                "reason": x.reason,
                "ip_address": x.ip_address,
                "created_at": x.created_at.isoformat(),
            }
            for x in id_access
        ],
    }
