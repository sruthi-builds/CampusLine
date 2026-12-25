"""Live ID verification endpoints: camera-only capture, encrypted storage, conservative review."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import Response
from PIL import UnidentifiedImageError
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.core.database import get_db
from app.models.stage1 import EncryptedFile, IDVerification, User
from app.services.audit import notify_all_founders, write_audit
from app.services.file_storage import (
    ALLOWED_IMAGE_TYPES,
    MAX_IMAGE_BYTES,
    read_encrypted_file_with_audit,
    store_encrypted_file,
)
from app.services.id_checker import analyze_id_and_selfie

router = APIRouter(prefix="/verification", tags=["verification"])


@router.post("/id-check", status_code=status.HTTP_201_CREATED)
async def submit_id_check(
    request: Request,
    id_card: UploadFile = File(...),
    selfie: UploadFile = File(...),
    capture_source: str = Form(...),
    liveness_prompt: str = Form(...),
    liveness_confirmed: bool = Form(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if user.role == "founder":
        raise HTTPException(status_code=400, detail="Founders do not submit college ID checks")
    if user.college_id is None:
        raise HTTPException(status_code=400, detail="User has no college assigned")

    if capture_source != "camera":
        raise HTTPException(
            status_code=400,
            detail="Gallery uploads are not allowed. Capture ID card and selfie using the in-app camera.",
        )

    id_ct = id_card.content_type or "image/jpeg"
    sf_ct = selfie.content_type or "image/jpeg"
    if id_ct not in ALLOWED_IMAGE_TYPES or sf_ct not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(status_code=400, detail="Only JPEG, PNG, or WebP camera images accepted")

    id_bytes = await id_card.read()
    sf_bytes = await selfie.read()
    if len(id_bytes) > MAX_IMAGE_BYTES or len(sf_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=400, detail="Each image must be under 10 MB")

    try:
        analysis = analyze_id_and_selfie(
            id_card_bytes=id_bytes,
            selfie_bytes=sf_bytes,
            liveness_confirmed=liveness_confirmed,
        )
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Could not decode image bytes: {exc}")

    id_file = store_encrypted_file(
        db,
        college_id=user.college_id,
        owner_user_id=user.id,
        purpose="id_card",
        content_type=id_ct,
        raw_bytes=id_bytes,
        is_private=True,
    )
    selfie_file = store_encrypted_file(
        db,
        college_id=user.college_id,
        owner_user_id=user.id,
        purpose="selfie",
        content_type=sf_ct,
        raw_bytes=sf_bytes,
        is_private=True,
    )

    # Conservative policy: submissions NEVER auto-approve; uncertain cases always wait for founder review.
    submission_status = "pending"
    user.status = "retake" if analysis.auto_decision == "retake_recommended" else "id_review"

    idv = IDVerification(
        user_id=user.id,
        college_id=user.college_id,
        id_card_file_id=id_file.id,
        selfie_file_id=selfie_file.id,
        capture_source="camera",
        liveness_prompt=liveness_prompt.strip()[:120] or "Look at the camera and blink once",
        liveness_confirmed=liveness_confirmed,
        blur_score=analysis.blur_score,
        glare_ratio=analysis.glare_ratio,
        crop_ok=analysis.crop_ok,
        ocr_text_excerpt=analysis.ocr_text_excerpt,
        face_match_score=analysis.face_match_score,
        spoof_risk_score=analysis.spoof_risk_score,
        ai_gen_risk_score=analysis.ai_gen_risk_score,
        checks_summary_json=analysis.summary,
        auto_decision=analysis.auto_decision,
        status=submission_status,
    )
    db.add(idv)
    db.flush()

    write_audit(
        db,
        action="id_verification.submitted",
        entity_type="id_verification",
        entity_id=idv.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={
            "auto_decision": analysis.auto_decision,
            "flags": analysis.summary.get("flags", []),
            "client_ip": request.client.host if request.client else None,
        },
    )

    notify_all_founders(
        db,
        college_id=user.college_id,
        category="id_review",
        title="New ID Verification in Review Queue",
        body=f"{user.name} ({user.role}) submitted a live ID check ({analysis.auto_decision}).",
        data={"id_verification_id": str(idv.id), "user_id": str(user.id)},
    )
    db.commit()

    return {
        "id": str(idv.id),
        "user_status": user.status,
        "auto_decision": idv.auto_decision,
        "checks": analysis.summary,
        "message": (
            "Image quality issue detected — please retake using the camera."
            if analysis.auto_decision == "retake_recommended"
            else "Submitted and encrypted. Routed to the Founder Review Queue for verification."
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
    return {
        "user_status": user.status,
        "latest_submission": (
            {
                "id": str(latest.id),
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

    plaintext = read_encrypted_file_with_audit(
        db,
        file_record=file_row,
        viewer_user_id=user.id,
        reason="owner_view_own_id_file",
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    return Response(content=plaintext, media_type=file_row.content_type)
