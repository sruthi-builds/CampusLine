"""Identity verification endpoints.

- Students and faculty (verified colleges): camera-only single college ID card photograph.
  No live selfie, no liveness check, no face matching, no founder review queue.
  Once submitted, the encrypted ID document is locked/immutable and initially referenced as
  the user's profile picture (served ONLY to the owner, founders, or authorized event QR
  scanners with append-only audit logging; other users receive 403 Forbidden).
  Both students and faculty may later upload a separate non-ID avatar via POST /profile/avatar
  without ever overwriting or exposing the encrypted ID document.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import Response
from PIL import UnidentifiedImageError
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import get_college_gate_error, get_current_user
from app.core.database import get_db
from app.models.stage1 import College, EncryptedFile, IDVerification, User
from app.services.audit import write_audit
from app.services.file_storage import (
    ALLOWED_IMAGE_TYPES,
    MAX_IMAGE_BYTES,
    EncryptedFileCorruptionError,
    EncryptedFileNotFoundError,
    EncryptedFileStorageError,
    encrypted_file_http_error,
    read_encrypted_file_with_audit,
    store_encrypted_file,
)
from app.services.id_checker import analyze_student_id_card

router = APIRouter(prefix="/verification", tags=["verification"])


def _is_id_card_only(idv: IDVerification) -> bool:
    summary = idv.checks_summary_json or {}
    return summary.get("mode") in ("student_id_only", "id_card_only")


def _selfie_column_is_nullable(db: Session) -> bool:
    """Detect whether migration 0011_student_id_only has been applied."""
    dialect = db.bind.dialect.name if db.bind is not None else ""
    if dialect == "postgresql":
        row = db.execute(
            text(
                "SELECT is_nullable FROM information_schema.columns "
                "WHERE table_schema = current_schema() "
                "AND table_name = 'id_verifications' "
                "AND column_name = 'selfie_file_id'"
            )
        ).scalar_one_or_none()
        return str(row).upper() == "YES"
    if dialect == "sqlite":
        rows = db.execute(text("PRAGMA table_info(id_verifications)")).all()
        for r in rows:
            if r[1] == "selfie_file_id":
                return int(r[3]) == 0
    return False


@router.post("/id-check", status_code=status.HTTP_201_CREATED)
async def submit_id_check(
    request: Request,
    id_card: UploadFile = File(...),
    selfie: UploadFile | None = File(default=None),
    capture_source: str = Form(...),
    liveness_prompt: str | None = Form(default=None),
    liveness_confirmed: bool = Form(default=False),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if user.role == "founder":
        raise HTTPException(status_code=400, detail="Founders do not submit college ID checks")
    if user.college_id is None:
        raise HTTPException(status_code=400, detail="User has no college assigned")

    college_err = get_college_gate_error(db, user)
    if college_err is not None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=college_err)

    if capture_source != "camera":
        raise HTTPException(
            status_code=400,
            detail="Gallery uploads are not allowed. Capture your photo using the in-app camera.",
        )

    id_ct = (id_card.content_type or "image/jpeg").lower()
    if id_ct not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(status_code=400, detail="Only JPEG, PNG, or WebP camera images accepted")

    id_bytes = await id_card.read()
    if not id_bytes or len(id_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=400, detail="ID card image must be between 1 byte and 10 MB")

    # --- Unified Student & Faculty flow: camera-only single college ID card photo ---
    # No live selfie, no liveness check, no face matching, no founder review queue.
    locked_user = db.query(User).filter(User.id == user.id).with_for_update().first()
    if locked_user is None:
        raise HTTPException(status_code=404, detail="Account not found")
    if locked_user.status in ("rejected", "disabled", "graduated"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Account is {locked_user.status} and cannot self-activate via ID check.",
        )
    if locked_user.email_verified_at is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Email verification is required before submitting an ID card.",
        )

    existing = (
        db.query(IDVerification)
        .filter(
            IDVerification.user_id == locked_user.id,
            IDVerification.status.in_(("approved", "pending")),
        )
        .order_by(IDVerification.created_at.desc())
        .first()
    )
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "Your college ID card has already been submitted and cannot be replaced. "
                "You can update your profile photo separately in Profile, or contact your "
                "college administrator if an ID correction is needed."
            ),
        )

    college = db.query(College).filter(College.id == locked_user.college_id).first()
    if college is None or not college.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Your college is not yet verified or is inactive on CampusLine.",
        )

    try:
        analysis = analyze_student_id_card(id_card_bytes=id_bytes)
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Could not decode ID card image: {exc}")

    try:
        id_file = store_encrypted_file(
            db,
            college_id=locked_user.college_id,
            owner_user_id=locked_user.id,
            purpose="id_card",
            content_type=id_ct,
            raw_bytes=id_bytes,
            is_private=True,
        )
    except (EncryptedFileNotFoundError, EncryptedFileCorruptionError, EncryptedFileStorageError) as exc:
        raise encrypted_file_http_error(exc) from None

    # Keep selfie_file_id NULL when nullable (migration 0011+); never store a fake selfie file.
    nullable_selfie = _selfie_column_is_nullable(db)
    summary = dict(analysis.summary)
    summary["mode"] = "id_card_only"
    summary["submitted_role"] = locked_user.role
    if not nullable_selfie:
        summary["storage_compat_selfie_fk_reused"] = True

    now = datetime.now(UTC)
    college_verified_and_open = bool(college.is_active and not college.verification_suspended)
    if college_verified_and_open:
        submission_status = "approved"
        locked_user.status = "active"
        review_reason = f"Verified college {locked_user.role} ID card submitted (single-ID policy)"
        reviewed_at = now
    else:
        submission_status = "pending"
        locked_user.status = "id_review"
        review_reason = "College verification is temporarily paused; pending administrator review"
        reviewed_at = None

    # Initially use the private encrypted ID image as the user's profile picture.
    # Other users receive 403 on /profile/avatar/{id} while it points to purpose='id_card';
    # users can replace it later with a separate non-ID avatar via POST /profile/avatar.
    locked_user.avatar_file_id = id_file.id

    idv = IDVerification(
        user_id=locked_user.id,
        college_id=locked_user.college_id,
        id_card_file_id=id_file.id,
        selfie_file_id=None if nullable_selfie else id_file.id,
        capture_source="camera",
        liveness_prompt="id_card_only_not_required",
        liveness_confirmed=False,
        blur_score=analysis.blur_score,
        glare_ratio=analysis.glare_ratio,
        crop_ok=analysis.crop_ok,
        ocr_text_excerpt=None,
        face_match_score=None,
        spoof_risk_score=analysis.spoof_risk_score,
        ai_gen_risk_score=None,
        checks_summary_json=summary,
        auto_decision="review",
        status=submission_status,
        review_reason=review_reason,
        reviewed_at=reviewed_at,
    )
    db.add(idv)
    db.flush()

    write_audit(
        db,
        action="id_verification.id_card_submitted",
        entity_type="id_verification",
        entity_id=idv.id,
        actor_user_id=locked_user.id,
        college_id=locked_user.college_id,
        metadata={
            "mode": "id_card_only",
            "role": locked_user.role,
            "college_verified_and_open": college_verified_and_open,
            "flags": summary.get("flags", []),
            "client_ip": request.client.host if request.client else None,
        },
    )
    db.commit()

    return {
        "id": str(idv.id),
        "mode": "id_card_only",
        "user_status": locked_user.status,
        "verification_status": submission_status,
        "has_id_image": True,
        "id_photo_locked": True,
        "can_replace_avatar": True,
        "checks": summary,
        "message": (
            "College ID card verified and saved. Welcome to CampusLine!"
            if college_verified_and_open
            else "College ID card saved. Your college's verification is temporarily paused — your account is pending administrator review."
        ),
    }


@router.get("/status")
def get_verification_status(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    latest = (
        db.query(IDVerification)
        .filter(IDVerification.user_id == user.id)
        .order_by(IDVerification.created_at.desc())
        .first()
    )
    college = (
        db.query(College).filter(College.id == user.college_id).first()
        if user.college_id is not None
        else None
    )
    id_submitted = latest is not None and latest.status in ("approved", "pending")
    id_photo_locked = bool(id_submitted)
    college_verified = bool(college and college.is_active and not college.verification_suspended)
    college_verification_state = (
        "unverified"
        if (college is None or not college.is_active)
        else ("suspended" if college.verification_suspended else "verified")
    )
    return {
        "user_role": user.role,
        "user_status": user.status,
        "id_submitted": id_submitted,
        "id_photo_locked": id_photo_locked,
        "can_replace_avatar": True,
        "college_verified": college_verified,
        "college_verification_state": college_verification_state,
        "verification_suspended": bool(college and college.verification_suspended),
        "latest_submission": (
            {
                "id": str(latest.id),
                "mode": "id_card_only" if _is_id_card_only(latest) else "id_and_selfie",
                "status": latest.status,
                "auto_decision": latest.auto_decision,
                "review_reason": latest.review_reason,
                "checks": latest.checks_summary_json,
                "created_at": latest.created_at.isoformat(),
                "reviewed_at": latest.reviewed_at.isoformat() if latest.reviewed_at else None,
            }
            if latest
            else None
        ),
    }


@router.get("/my-files/{file_id}")
def get_my_encrypted_file(
    file_id: UUID,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Owner-only download of own encrypted ID/selfie file (audited)."""
    file_row = db.query(EncryptedFile).filter(EncryptedFile.id == file_id).first()
    if file_row is None or file_row.owner_user_id != user.id:
        raise HTTPException(status_code=404, detail="File not found")

    try:
        plaintext = read_encrypted_file_with_audit(
            db,
            file_record=file_row,
            viewer_user_id=user.id,
            reason="owner_view_own_id_file",
            ip_address=request.client.host if request.client else None,
        )
    except (EncryptedFileNotFoundError, EncryptedFileCorruptionError, EncryptedFileStorageError) as exc:
        raise encrypted_file_http_error(exc) from None
    db.commit()
    return Response(
        content=plaintext,
        media_type=file_row.content_type,
        headers={"Cache-Control": "no-store, private", "Pragma": "no-cache"},
    )
