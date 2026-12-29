"""Safe, metadata-stripped image uploads for avatars, club logos, and event posters."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.responses import Response
from PIL import UnidentifiedImageError
from sqlalchemy.orm import Session

from app.api.deps import require_college_member
from app.core.database import get_db
from app.models.stage1 import EncryptedFile, User
from app.models.stage2 import Club
from app.models.stage3 import Event
from app.services.audit import write_audit
from app.services.club_authz import ClubCapability, require_club_capability
from app.services.file_storage import (
    ALLOWED_IMAGE_TYPES,
    MAX_IMAGE_BYTES,
    EncryptedFileCorruptionError,
    EncryptedFileNotFoundError,
    EncryptedFileStorageError,
    encrypted_file_http_error,
    read_encrypted_file_with_audit,
    sanitize_and_reencode_image,
    store_encrypted_file,
)

router = APIRouter(tags=["media"])


async def _read_and_sanitize(upload: UploadFile) -> tuple[bytes, str]:
    ct = (upload.content_type or "image/jpeg").lower()
    if ct not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(status_code=400, detail="Only JPEG, PNG, or WebP images are supported.")
    raw = await upload.read()
    if not raw or len(raw) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=400, detail="Image size must be between 1 byte and 10 MB.")
    try:
        return sanitize_and_reencode_image(raw, ct)
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid image file: {exc}") from None


@router.post("/profile/avatar", status_code=status.HTTP_201_CREATED)
async def upload_my_avatar(
    file: UploadFile = File(...),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    """Upload a separate non-ID profile avatar for students or faculty.

    Never overwrites, deletes, or modifies the private encrypted college ID document
    stored in `id_verifications.id_card_file_id`.
    """
    assert user.college_id is not None
    clean_bytes, out_ct = await _read_and_sanitize(file)
    try:
        rec = store_encrypted_file(
            db,
            college_id=user.college_id,
            owner_user_id=user.id,
            purpose="avatar",
            content_type=out_ct,
            raw_bytes=clean_bytes,
            is_private=False,
        )
    except (EncryptedFileNotFoundError, EncryptedFileCorruptionError, EncryptedFileStorageError) as exc:
        raise encrypted_file_http_error(exc) from None
    user.avatar_file_id = rec.id
    write_audit(db, action="profile.avatar_updated", entity_type="user", entity_id=user.id, actor_user_id=user.id, college_id=user.college_id)
    db.commit()
    return {"avatar_file_id": str(rec.id), "content_type": out_ct}


@router.get("/profile/avatar/{user_id}")
def get_user_avatar(user_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    target = db.query(User).filter(User.id == user_id, User.college_id == user.college_id).first()
    if target is None or target.avatar_file_id is None:
        raise HTTPException(status_code=404, detail="Avatar not found.")
    f = db.query(EncryptedFile).filter(EncryptedFile.id == target.avatar_file_id, EncryptedFile.college_id == user.college_id).first()
    if f is None:
        raise HTTPException(status_code=404, detail="Avatar file missing.")
    # Private college ID card photos used as student identity photos are NEVER exposed to other students.
    if f.purpose == "id_card" and target.id != user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Student ID images are private and restricted to authorized verification staff.",
        )
    try:
        data = read_encrypted_file_with_audit(db, file_record=f, viewer_user_id=user.id, reason="avatar_view")
    except (EncryptedFileNotFoundError, EncryptedFileCorruptionError, EncryptedFileStorageError) as exc:
        raise encrypted_file_http_error(exc) from None
    if f.purpose == "id_card":
        db.commit()
        return Response(
            content=data,
            media_type=f.content_type,
            headers={"Cache-Control": "no-store, private", "Pragma": "no-cache"},
        )
    return Response(content=data, media_type=f.content_type)


@router.post("/clubs/{club_id}/logo", status_code=status.HTTP_201_CREATED)
async def upload_club_logo(
    club_id: UUID,
    file: UploadFile = File(...),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    club, _ = require_club_capability(db, club_id, user, ClubCapability.EDIT_CLUB)
    clean_bytes, out_ct = await _read_and_sanitize(file)
    try:
        rec = store_encrypted_file(
            db,
            college_id=club.college_id,
            owner_user_id=user.id,
            purpose="avatar",
            content_type=out_ct,
            raw_bytes=clean_bytes,
            is_private=False,
        )
    except (EncryptedFileNotFoundError, EncryptedFileCorruptionError, EncryptedFileStorageError) as exc:
        raise encrypted_file_http_error(exc) from None
    club.logo_file_id = rec.id
    write_audit(db, action="club.logo_updated", entity_type="club", entity_id=club.id, actor_user_id=user.id, college_id=club.college_id)
    db.commit()
    return {"logo_file_id": str(rec.id), "content_type": out_ct}


@router.get("/clubs/{club_id}/logo")
def get_club_logo(club_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    club = db.query(Club).filter(Club.id == club_id, Club.college_id == user.college_id).first()
    if club is None or club.logo_file_id is None:
        raise HTTPException(status_code=404, detail="Club logo not found.")
    f = db.query(EncryptedFile).filter(EncryptedFile.id == club.logo_file_id, EncryptedFile.college_id == user.college_id).first()
    if f is None:
        raise HTTPException(status_code=404, detail="Club logo file missing.")
    try:
        data = read_encrypted_file_with_audit(db, file_record=f, viewer_user_id=user.id, reason="club_logo_view")
    except (EncryptedFileNotFoundError, EncryptedFileCorruptionError, EncryptedFileStorageError) as exc:
        raise encrypted_file_http_error(exc) from None
    return Response(content=data, media_type=f.content_type)


@router.post("/events/{event_id}/poster", status_code=status.HTTP_201_CREATED)
async def upload_event_poster(
    event_id: UUID,
    file: UploadFile = File(...),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    ev = db.query(Event).filter(Event.id == event_id, Event.college_id == user.college_id).first()
    if ev is None:
        raise HTTPException(status_code=404, detail="Event not found.")
    require_club_capability(db, ev.club_id, user, ClubCapability.MANAGE_EVENTS)
    clean_bytes, out_ct = await _read_and_sanitize(file)
    try:
        rec = store_encrypted_file(
            db,
            college_id=ev.college_id,
            owner_user_id=user.id,
            purpose="poster",
            content_type=out_ct,
            raw_bytes=clean_bytes,
            is_private=False,
        )
    except (EncryptedFileNotFoundError, EncryptedFileCorruptionError, EncryptedFileStorageError) as exc:
        raise encrypted_file_http_error(exc) from None
    ev.poster_file_id = rec.id
    write_audit(db, action="event.poster_updated", entity_type="event", entity_id=ev.id, actor_user_id=user.id, college_id=ev.college_id)
    db.commit()
    return {"poster_file_id": str(rec.id), "content_type": out_ct}


@router.get("/events/{event_id}/poster")
def get_event_poster(event_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    ev = db.query(Event).filter(Event.id == event_id, Event.college_id == user.college_id).first()
    if ev is None or ev.poster_file_id is None:
        raise HTTPException(status_code=404, detail="Event poster not found.")
    f = db.query(EncryptedFile).filter(EncryptedFile.id == ev.poster_file_id, EncryptedFile.college_id == user.college_id).first()
    if f is None:
        raise HTTPException(status_code=404, detail="Event poster file missing.")
    try:
        data = read_encrypted_file_with_audit(db, file_record=f, viewer_user_id=user.id, reason="event_poster_view")
    except (EncryptedFileNotFoundError, EncryptedFileCorruptionError, EncryptedFileStorageError) as exc:
        raise encrypted_file_http_error(exc) from None
    return Response(content=data, media_type=f.content_type)
