"""Public Institution & Initial Primary College Administrator Onboarding APIs."""

from __future__ import annotations

import hashlib
import logging
import re
import uuid
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    Request,
    UploadFile,
    status,
)
from fastapi.responses import Response
from pydantic import BaseModel, EmailStr, Field, model_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import require_founder
from app.core.database import get_db, set_rls_context
from app.core.encryption import encrypt_bytes, get_file_key
from app.core.rate_limit import enforce_rate_limit
from app.core.security import generate_opaque_token, hash_password, hash_token
from app.models.stage1 import (
    College,
    CollegeAdminAppointment,
    CollegeDomain,
    CollegeVerificationPolicy,
    FacultyProfile,
    InstitutionApplication,
    InstitutionOnboardingDocument,
    User,
)
from app.services.audit import notify_all_founders, notify_user, write_audit
from app.services.email_service import send_email
from app.services.file_storage import (
    EncryptedFileCorruptionError,
    EncryptedFileNotFoundError,
    EncryptedFileStorageError,
    _write_blob,
    decrypt_encrypted_blob,
    encrypted_file_http_error,
)

router = APIRouter(prefix="/institutions", tags=["institution-onboarding"])
logger = logging.getLogger(__name__)

MAX_DOCS_PER_APPLICATION = 5
MAX_DOC_BYTES = 10 * 1024 * 1024  # 10 MB
ALLOWED_DOC_TYPES = {"application/pdf", "image/jpeg", "image/png", "image/webp"}
ALLOWED_DOC_KINDS = {"authorization_letter", "accreditation", "institutional_id", "domain_proof", "other"}

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,98}[a-z0-9]$")
DOMAIN_RE = re.compile(r"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$")


def _slugify(raw: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", raw.strip().lower()).strip("-")
    return s[:100]


def _clean_filename(name: str | None) -> str:
    base = (name or "document").replace("\\", "/").split("/")[-1]
    cleaned = re.sub(r"[^A-Za-z0-9._ -]+", "_", base).strip() or "document"
    return cleaned[:180]


def _validate_magic_bytes(raw: bytes, content_type: str) -> bool:
    if content_type == "application/pdf":
        return raw.startswith(b"%PDF-")
    if content_type == "image/jpeg":
        return raw.startswith(b"\xff\xd8\xff")
    if content_type == "image/png":
        return raw.startswith(b"\x89PNG\r\n\x1a\n")
    if content_type == "image/webp":
        return len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"
    return False


def _clean_string_list(values: list[str], *, max_items: int = 60, max_len: int = 120) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for v in values:
        item = v.strip()
        if not item:
            continue
        if len(item) > max_len:
            raise HTTPException(status_code=422, detail=f"List entry exceeds {max_len} characters: {item[:40]}...")
        key = item.lower()
        if key not in seen:
            seen.add(key)
            out.append(item)
        if len(out) > max_items:
            raise HTTPException(status_code=422, detail=f"At most {max_items} entries are allowed.")
    return out


def _validate_regex(pattern: str | None, field_label: str) -> str | None:
    if pattern is None:
        return None
    cleaned = pattern.strip()
    if not cleaned:
        return None
    if len(cleaned) > 200:
        raise HTTPException(status_code=422, detail=f"{field_label} must be 200 characters or fewer.")
    try:
        re.compile(cleaned)
    except re.error as exc:
        raise HTTPException(status_code=422, detail=f"Invalid {field_label}: {exc}") from exc
    return cleaned


def _safe_send_email(*, to_email: str, subject: str, body_text: str) -> None:
    try:
        send_email(to_email=to_email, subject=subject, body_text=body_text)
    except Exception:
        logger.warning("Institution onboarding email delivery failed for %s", to_email, exc_info=True)


def _serialize_doc(doc: InstitutionOnboardingDocument) -> dict:
    return {
        "id": str(doc.id),
        "doc_kind": doc.doc_kind,
        "original_filename": doc.original_filename,
        "content_type": doc.content_type,
        "byte_size": doc.byte_size,
        "created_at": doc.created_at.isoformat(),
    }


def _serialize_app_public(app_row: InstitutionApplication, docs: list[InstitutionOnboardingDocument]) -> dict:
    return {
        "id": str(app_row.id),
        "institution_name": app_row.institution_name,
        "college_slug": app_row.college_slug,
        "city": app_row.city,
        "state_region": app_row.state_region,
        "country": app_row.country,
        "timezone": app_row.timezone,
        "website_url": app_row.website_url,
        "official_domains": app_row.official_domains_json,
        "student_email_format": app_row.student_email_format,
        "faculty_email_format": app_row.faculty_email_format,
        "student_reg_regex": app_row.student_reg_regex,
        "student_id_prefix": app_row.student_id_prefix,
        "faculty_emp_regex": app_row.faculty_emp_regex,
        "faculty_id_prefix": app_row.faculty_id_prefix,
        "departments": app_row.departments_json,
        "designations": app_row.designations_json,
        "applicant_name": app_row.applicant_name,
        "applicant_email": app_row.applicant_email,
        "applicant_department": app_row.applicant_department,
        "applicant_designation": app_row.applicant_designation,
        "status": app_row.status,
        "review_note": app_row.review_note,
        "documents": [_serialize_doc(d) for d in docs],
        "created_at": app_row.created_at.isoformat(),
        "reviewed_at": app_row.reviewed_at.isoformat() if app_row.reviewed_at else None,
    }


def _serialize_app_founder(
    app_row: InstitutionApplication,
    docs: list[InstitutionOnboardingDocument],
) -> dict:
    out = _serialize_app_public(app_row, docs)
    out.update(
        {
            "applicant_title": app_row.applicant_title,
            "applicant_employee_id": app_row.applicant_employee_id,
            "applicant_designation_other_text": app_row.applicant_designation_other_text,
            "applicant_phone": app_row.applicant_phone,
            "applicant_note": app_row.applicant_note,
            "existing_college_id": str(app_row.existing_college_id) if app_row.existing_college_id else None,
            "approved_college_id": str(app_row.approved_college_id) if app_row.approved_college_id else None,
            "approved_admin_user_id": str(app_row.approved_admin_user_id) if app_row.approved_admin_user_id else None,
            "reviewed_by_founder_id": str(app_row.reviewed_by_founder_id) if app_row.reviewed_by_founder_id else None,
            "document_count": len(docs),
        }
    )
    return out


class OfficialDomainEntry(BaseModel):
    domain: str = Field(min_length=4, max_length=255)
    allowed_role: Literal["both", "student", "faculty", "college_admin"] = "both"


class InstitutionApplicationCreate(BaseModel):
    institution_name: str = Field(min_length=3, max_length=200)
    college_slug: str | None = Field(default=None, max_length=100)
    city: str = Field(min_length=2, max_length=120)
    state_region: str | None = Field(default=None, max_length=120)
    country: str = Field(default="India", min_length=2, max_length=120)
    timezone: str = Field(default="Asia/Kolkata", min_length=3, max_length=64)
    website_url: str | None = Field(default=None, max_length=255)
    official_domains: list[OfficialDomainEntry] = Field(min_length=1, max_length=10)
    student_email_format: str | None = Field(default=None, max_length=200)
    faculty_email_format: str | None = Field(default=None, max_length=200)
    student_reg_regex: str | None = Field(default=None, max_length=200)
    student_id_prefix: str | None = Field(default=None, max_length=40)
    faculty_emp_regex: str | None = Field(default=None, max_length=200)
    faculty_id_prefix: str | None = Field(default=None, max_length=40)
    departments: list[str] = Field(default_factory=list)
    designations: list[str] = Field(default_factory=list)

    applicant_title: Literal["Dr.", "Prof.", "Mr.", "Ms.", "Mx.", "Other"] | None = None
    applicant_name: str = Field(min_length=2, max_length=160)
    applicant_email: EmailStr
    applicant_password: str = Field(min_length=8, max_length=128)
    applicant_employee_id: str = Field(min_length=2, max_length=64)
    applicant_department: str = Field(min_length=2, max_length=120)
    applicant_designation: Literal[
        "Assistant Professor",
        "Associate Professor",
        "Professor",
        "HoD",
        "Dean",
        "Registrar",
        "Student Affairs",
        "Other",
    ]
    applicant_designation_other_text: str | None = Field(default=None, max_length=120)
    applicant_phone: str | None = Field(default=None, max_length=40)
    applicant_note: str | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def validate_other_designation(self):
        if self.applicant_designation == "Other" and not (
            self.applicant_designation_other_text and self.applicant_designation_other_text.strip()
        ):
            raise ValueError("applicant_designation_other_text is required when designation is 'Other'")
        return self


class InstitutionDecisionRequest(BaseModel):
    decision: Literal["approved", "rejected"]
    review_note: str | None = Field(default=None, max_length=1000)


def _check_domain_conflicts(
    db: Session,
    *,
    normalized_domains: list[dict],
    slug: str,
    exclude_app_id: UUID | None = None,
) -> College | None:
    """Validate slug & domains against existing colleges, domains, and pending applications.

    Returns an existing College record ONLY if:
    - That college has NO active primary_college_admin appointment, AND
    - Any matching CollegeDomain rows belong to that same college and are currently inactive (is_active=False).
    """
    existing_college = db.query(College).filter(College.slug == slug).with_for_update().first()
    if existing_college is not None:
        has_active_primary = (
            db.query(CollegeAdminAppointment.id)
            .filter(
                CollegeAdminAppointment.college_id == existing_college.id,
                CollegeAdminAppointment.position == "primary_college_admin",
                CollegeAdminAppointment.status == "active",
            )
            .first()
            is not None
        )
        if has_active_primary:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This institution already has an active Primary College Administrator.",
            )

    requested_set = {d["domain"] for d in normalized_domains}

    # Block conflict with any other pending application claiming any overlapping domain
    pending_apps = db.query(InstitutionApplication).filter(InstitutionApplication.status == "pending").all()
    for pa in pending_apps:
        if exclude_app_id is not None and pa.id == exclude_app_id:
            continue
        if pa.college_slug == slug:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="An institution onboarding application with this slug is already pending review.",
            )
        pa_domains = {str(item.get("domain", "")).lower() for item in (pa.official_domains_json or [])}
        overlap = requested_set & pa_domains
        if overlap:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Domain '@{min(overlap)}' is already included in a pending institution application.",
            )

    # Check existing college_domains
    dom_rows = db.query(CollegeDomain).filter(CollegeDomain.domain.in_(list(requested_set))).all()
    matched_college_id: UUID | None = existing_college.id if existing_college else None
    for dr in dom_rows:
        if dr.is_active:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Email domain '@{dr.domain}' is already active and approved on CampusLine.",
            )
        if matched_college_id is None:
            matched_college_id = dr.college_id
        elif dr.college_id != matched_college_id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Email domain '@{dr.domain}' belongs to a different institution record.",
            )

    if matched_college_id is not None and existing_college is None:
        existing_college = db.query(College).filter(College.id == matched_college_id).with_for_update().first()
        if existing_college is not None:
            has_active_primary = (
                db.query(CollegeAdminAppointment.id)
                .filter(
                    CollegeAdminAppointment.college_id == existing_college.id,
                    CollegeAdminAppointment.position == "primary_college_admin",
                    CollegeAdminAppointment.status == "active",
                )
                .first()
                is not None
            )
            if has_active_primary:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="The institution linked to this domain already has an active Primary College Administrator.",
                )

    return existing_college


@router.post("/applications", status_code=status.HTTP_201_CREATED)
def submit_institution_application(
    request: Request,
    body: InstitutionApplicationCreate,
    db: Session = Depends(get_db),
):
    """Submit a public institution & initial Primary College Administrator onboarding application.

    Creates NO user account, NO session, NO college_admin appointment, and activates NO domain.
    Everything remains pending until explicit founder approval.
    """
    enforce_rate_limit(request, "institution:apply", max_requests=10)
    set_rls_context(db, is_system=True)

    slug = _slugify(body.college_slug or body.institution_name)
    if len(slug) < 2 or not SLUG_RE.match(slug):
        raise HTTPException(
            status_code=422,
            detail="Institution slug must be 2–100 lowercase letters, numbers, or hyphens.",
        )

    normalized_domains: list[dict] = []
    seen_domains: set[str] = set()
    for entry in body.official_domains:
        dom = entry.domain.strip().lower().lstrip("@")
        if not DOMAIN_RE.match(dom):
            raise HTTPException(status_code=422, detail=f"Invalid official email domain: '{entry.domain}'.")
        if dom in seen_domains:
            raise HTTPException(status_code=422, detail=f"Duplicate domain in application: '{dom}'.")
        seen_domains.add(dom)
        normalized_domains.append({"domain": dom, "allowed_role": entry.allowed_role})

    applicant_email = body.applicant_email.strip().lower()
    applicant_domain = applicant_email.split("@", 1)[1]
    matched_entry = next((d for d in normalized_domains if d["domain"] == applicant_domain), None)
    if matched_entry is None:
        raise HTTPException(
            status_code=422,
            detail=(
                f"Applicant email domain '@{applicant_domain}' must match one of the institution's "
                "submitted official email domains."
            ),
        )
    if matched_entry["allowed_role"] == "student":
        raise HTTPException(
            status_code=422,
            detail=(
                f"Domain '@{applicant_domain}' is marked student-only; the initial administrator "
                "must use a faculty, college_admin, or both-role domain."
            ),
        )

    website = body.website_url.strip() if body.website_url and body.website_url.strip() else None
    if website and not website.startswith(("https://", "http://")):
        raise HTTPException(status_code=422, detail="Website URL must start with https:// or http://")

    student_reg_regex = _validate_regex(body.student_reg_regex, "student registration regex")
    faculty_emp_regex = _validate_regex(body.faculty_emp_regex, "faculty employee ID regex")
    departments = _clean_string_list(body.departments)
    designations = _clean_string_list(body.designations)

    if db.query(User.id).filter(User.email == applicant_email).first() is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this applicant email already exists.",
        )

    if (
        db.query(InstitutionApplication.id)
        .filter(
            InstitutionApplication.applicant_email == applicant_email,
            InstitutionApplication.status == "pending",
        )
        .first()
        is not None
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An onboarding application with this applicant email is already pending review.",
        )

    existing_college = _check_domain_conflicts(
        db,
        normalized_domains=normalized_domains,
        slug=slug,
    )

    raw_status_token = generate_opaque_token(32)
    app_row = InstitutionApplication(
        id=uuid.uuid4(),
        institution_name=body.institution_name.strip(),
        college_slug=slug,
        city=body.city.strip(),
        state_region=body.state_region.strip() if body.state_region and body.state_region.strip() else None,
        country=body.country.strip(),
        timezone=body.timezone.strip() or "Asia/Kolkata",
        website_url=website,
        official_domains_json=normalized_domains,
        student_email_format=(
            body.student_email_format.strip()
            if body.student_email_format and body.student_email_format.strip()
            else None
        ),
        faculty_email_format=(
            body.faculty_email_format.strip()
            if body.faculty_email_format and body.faculty_email_format.strip()
            else None
        ),
        student_reg_regex=student_reg_regex,
        student_id_prefix=(
            body.student_id_prefix.strip()
            if body.student_id_prefix and body.student_id_prefix.strip()
            else None
        ),
        faculty_emp_regex=faculty_emp_regex,
        faculty_id_prefix=(
            body.faculty_id_prefix.strip()
            if body.faculty_id_prefix and body.faculty_id_prefix.strip()
            else None
        ),
        departments_json=departments,
        designations_json=designations,
        applicant_title=body.applicant_title,
        applicant_name=body.applicant_name.strip(),
        applicant_email=applicant_email,
        applicant_password_hash=hash_password(body.applicant_password),
        applicant_employee_id=body.applicant_employee_id.strip(),
        applicant_department=body.applicant_department.strip(),
        applicant_designation=body.applicant_designation,
        applicant_designation_other_text=(
            body.applicant_designation_other_text.strip()
            if body.applicant_designation == "Other" and body.applicant_designation_other_text
            else None
        ),
        applicant_phone=body.applicant_phone.strip() if body.applicant_phone and body.applicant_phone.strip() else None,
        applicant_note=body.applicant_note.strip() if body.applicant_note and body.applicant_note.strip() else None,
        status_token_hash=hash_token(raw_status_token),
        status="pending",
        existing_college_id=existing_college.id if existing_college else None,
    )
    db.add(app_row)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A pending institution application already exists for this slug or applicant email.",
        ) from exc

    notify_all_founders(
        db,
        college_id=existing_college.id if existing_college else None,
        category="institution_application",
        title="New Institution Onboarding Application",
        body=(
            f"{app_row.institution_name} ({', '.join(d['domain'] for d in normalized_domains)}) "
            f"submitted by {app_row.applicant_name} ({app_row.applicant_email})."
        ),
        data={"application_id": str(app_row.id)},
    )
    write_audit(
        db,
        action="institution.application_submitted",
        entity_type="institution_application",
        entity_id=app_row.id,
        college_id=existing_college.id if existing_college else None,
        metadata={
            "college_slug": slug,
            "domains": [d["domain"] for d in normalized_domains],
            "applicant_email": applicant_email,
            "existing_college_matched": existing_college is not None,
        },
    )
    db.commit()

    _safe_send_email(
        to_email=applicant_email,
        subject=f"CampusLine Institution Application Received — {app_row.institution_name}",
        body_text=(
            f"Hello {app_row.applicant_name},\n\n"
            f"We received the onboarding application for {app_row.institution_name}.\n"
            "Your application is currently PENDING founder review. No administrator access or "
            "domain activation is granted until a CampusLine founder approves it.\n\n"
            f"Application ID: {app_row.id}\n"
            f"Status Tracking Token: {raw_status_token}\n\n"
            "Keep this token private — it lets you check status and attach supporting documents.\n"
        ),
    )

    return {
        "id": str(app_row.id),
        "status": app_row.status,
        "institution_name": app_row.institution_name,
        "college_slug": app_row.college_slug,
        "existing_college_matched": existing_college is not None,
        "status_token": raw_status_token,
        "message": (
            "Application submitted and pending founder review. "
            "Save your status token to upload supporting documents and track progress."
        ),
    }


def _authenticate_status_token(db: Session, token: str | None) -> InstitutionApplication:
    if not token or len(token.strip()) < 16:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Valid status token required.")
    token_h = hash_token(token.strip())
    app_row = (
        db.query(InstitutionApplication)
        .filter(InstitutionApplication.status_token_hash == token_h)
        .first()
    )
    if app_row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Application not found for this status token.")
    return app_row


@router.post("/applications/{app_id}/documents", status_code=status.HTTP_201_CREATED)
async def upload_institution_document(
    request: Request,
    app_id: UUID,
    file: UploadFile = File(...),
    doc_kind: str = Form(default="authorization_letter"),
    x_status_token: str | None = Header(default=None, alias="X-Status-Token"),
    db: Session = Depends(get_db),
):
    """Upload an encrypted supporting document to a pending institution application."""
    enforce_rate_limit(request, "institution:upload", max_requests=20)
    if doc_kind not in ALLOWED_DOC_KINDS:
        raise HTTPException(
            status_code=422,
            detail=f"doc_kind must be one of {sorted(ALLOWED_DOC_KINDS)}.",
        )

    set_rls_context(db, is_system=True)
    app_row = _authenticate_status_token(db, x_status_token)
    if app_row.id != app_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Status token does not match this application.")
    if app_row.status != "pending":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot upload documents after application is {app_row.status}.",
        )

    existing_count = (
        db.query(InstitutionOnboardingDocument.id)
        .filter(InstitutionOnboardingDocument.application_id == app_row.id)
        .count()
    )
    if existing_count >= MAX_DOCS_PER_APPLICATION:
        raise HTTPException(
            status_code=422,
            detail=f"At most {MAX_DOCS_PER_APPLICATION} supporting documents are allowed per application.",
        )

    content_type = (file.content_type or "").strip().lower()
    if content_type not in ALLOWED_DOC_TYPES:
        raise HTTPException(
            status_code=415,
            detail="Supported document types: PDF, JPEG, PNG, and WEBP.",
        )
    raw_bytes = await file.read(MAX_DOC_BYTES + 1)
    if not raw_bytes or len(raw_bytes) > MAX_DOC_BYTES:
        raise HTTPException(status_code=413, detail="Document size must be between 1 byte and 10 MB.")
    if not _validate_magic_bytes(raw_bytes, content_type):
        raise HTTPException(status_code=422, detail="File contents do not match the declared document type.")

    doc_id = uuid.uuid4()
    storage_key = f"inst_doc_{doc_id.hex}.enc"
    aad = f"institution_onboarding:{app_row.id}:{doc_id}".encode()
    blob = encrypt_bytes(raw_bytes, get_file_key(), aad=aad)
    try:
        _write_blob(storage_key, blob.ciphertext)
    except (EncryptedFileNotFoundError, EncryptedFileCorruptionError, EncryptedFileStorageError) as exc:
        raise encrypted_file_http_error(exc) from None

    doc = InstitutionOnboardingDocument(
        id=doc_id,
        application_id=app_row.id,
        doc_kind=doc_kind,
        original_filename=_clean_filename(file.filename),
        storage_key=storage_key,
        nonce_b64=blob.nonce_b64,
        content_type=content_type,
        byte_size=len(raw_bytes),
        sha256_ciphertext=hashlib.sha256(blob.ciphertext).hexdigest(),
    )
    db.add(doc)
    write_audit(
        db,
        action="institution.document_uploaded",
        entity_type="institution_onboarding_document",
        entity_id=doc.id,
        college_id=app_row.existing_college_id,
        metadata={
            "application_id": str(app_row.id),
            "doc_kind": doc_kind,
            "content_type": content_type,
            "byte_size": len(raw_bytes),
        },
    )
    db.commit()
    return _serialize_doc(doc)


@router.get("/applications/status")
def get_institution_application_status(
    request: Request,
    token: str | None = Query(default=None),
    x_status_token: str | None = Header(default=None, alias="X-Status-Token"),
    db: Session = Depends(get_db),
):
    """Read-only status check using the private status tracking token. Grants NO privileges."""
    enforce_rate_limit(request, "institution:status", max_requests=30)
    set_rls_context(db, is_system=True)
    app_row = _authenticate_status_token(db, x_status_token or token)
    docs = (
        db.query(InstitutionOnboardingDocument)
        .filter(InstitutionOnboardingDocument.application_id == app_row.id)
        .order_by(InstitutionOnboardingDocument.created_at.asc())
        .all()
    )
    return _serialize_app_public(app_row, docs)


@router.get("/founder/applications")
def founder_list_institution_applications(
    status_filter: str = Query(default="all", pattern="^(all|pending|approved|rejected)$"),
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    q = db.query(InstitutionApplication)
    if status_filter != "all":
        q = q.filter(InstitutionApplication.status == status_filter)
    apps = q.order_by(InstitutionApplication.created_at.desc()).limit(100).all()

    out = []
    for a in apps:
        docs = (
            db.query(InstitutionOnboardingDocument)
            .filter(InstitutionOnboardingDocument.application_id == a.id)
            .order_by(InstitutionOnboardingDocument.created_at.asc())
            .all()
        )
        out.append(_serialize_app_founder(a, docs))
    return out


@router.get("/founder/applications/{app_id}")
def founder_get_institution_application(
    app_id: UUID,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    app_row = db.query(InstitutionApplication).filter(InstitutionApplication.id == app_id).first()
    if app_row is None:
        raise HTTPException(status_code=404, detail="Institution application not found.")
    docs = (
        db.query(InstitutionOnboardingDocument)
        .filter(InstitutionOnboardingDocument.application_id == app_row.id)
        .order_by(InstitutionOnboardingDocument.created_at.asc())
        .all()
    )
    return _serialize_app_founder(app_row, docs)


@router.get("/founder/applications/{app_id}/documents/{doc_id}")
def founder_view_institution_document(
    app_id: UUID,
    doc_id: UUID,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    app_row = db.query(InstitutionApplication).filter(InstitutionApplication.id == app_id).first()
    if app_row is None:
        raise HTTPException(status_code=404, detail="Institution application not found.")
    doc = (
        db.query(InstitutionOnboardingDocument)
        .filter(
            InstitutionOnboardingDocument.id == doc_id,
            InstitutionOnboardingDocument.application_id == app_row.id,
        )
        .first()
    )
    if doc is None:
        raise HTTPException(status_code=404, detail="Supporting document not found.")

    aad = f"institution_onboarding:{app_row.id}:{doc.id}".encode()
    try:
        plaintext = decrypt_encrypted_blob(
            file_id=doc.id,
            storage_key=doc.storage_key,
            nonce_b64=doc.nonce_b64,
            aad=aad,
            expected_sha256=doc.sha256_ciphertext,
            purpose="institution_document",
        )
    except (EncryptedFileNotFoundError, EncryptedFileCorruptionError, EncryptedFileStorageError) as exc:
        raise encrypted_file_http_error(exc) from None

    write_audit(
        db,
        action="founder.institution_document_viewed",
        entity_type="institution_onboarding_document",
        entity_id=doc.id,
        actor_user_id=founder.id,
        college_id=app_row.approved_college_id or app_row.existing_college_id,
        metadata={
            "application_id": str(app_row.id),
            "doc_kind": doc.doc_kind,
            "original_filename": doc.original_filename,
        },
    )
    db.commit()

    disposition = "inline" if doc.content_type.startswith("image/") else "attachment"
    safe_name = doc.original_filename.replace('"', "")
    return Response(
        content=plaintext,
        media_type=doc.content_type,
        headers={
            "Content-Disposition": f'{disposition}; filename="{safe_name}"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post("/founder/applications/{app_id}/decision")
def founder_decide_institution_application(
    app_id: UUID,
    body: InstitutionDecisionRequest,
    founder: User = Depends(require_founder),
    db: Session = Depends(get_db),
):
    """Approve or reject a pending institution onboarding application atomically.

    On approval:
    - Reuses the existing inactive college record (if matched) or creates a new active College.
    - Activates all submitted official email domains for that college.
    - Upserts CollegeVerificationPolicy (keeping ID verification required by default).
    - Creates the applicant account (role='college_admin', status='active') + FacultyProfile.
    - Creates the initial active primary_college_admin appointment.
    On rejection:
    - Preserves the application, encrypted documents, and audit trail without activating anything.
    """
    set_rls_context(db, is_founder=True, is_system=True, current_user_id=founder.id)
    app_row = (
        db.query(InstitutionApplication)
        .filter(InstitutionApplication.id == app_id)
        .with_for_update()
        .first()
    )
    if app_row is None:
        raise HTTPException(status_code=404, detail="Institution application not found.")
    if app_row.status != "pending":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Application has already been {app_row.status}.",
        )

    now = datetime.now(UTC)
    note = body.review_note.strip() if body.review_note and body.review_note.strip() else None

    if body.decision == "rejected":
        app_row.status = "rejected"
        app_row.reviewed_by_founder_id = founder.id
        app_row.reviewed_at = now
        app_row.review_note = note
        write_audit(
            db,
            action="founder.institution_application_rejected",
            entity_type="institution_application",
            entity_id=app_row.id,
            actor_user_id=founder.id,
            college_id=app_row.existing_college_id,
            metadata={
                "college_slug": app_row.college_slug,
                "applicant_email": app_row.applicant_email,
                "review_note": note,
            },
        )
        db.commit()
        _safe_send_email(
            to_email=app_row.applicant_email,
            subject=f"CampusLine Institution Application Update — {app_row.institution_name}",
            body_text=(
                f"Hello {app_row.applicant_name},\n\n"
                f"Your onboarding application for {app_row.institution_name} was not approved.\n"
                f"Reason: {note or 'No additional details provided.'}\n"
            ),
        )
        return {"id": str(app_row.id), "status": "rejected", "review_note": note}

    # --- Approval path (strictly atomic with locks) ---
    domains_payload: list[dict] = list(app_row.official_domains_json or [])
    if not domains_payload:
        raise HTTPException(status_code=409, detail="Application contains no official email domains.")

    existing_college = _check_domain_conflicts(
        db,
        normalized_domains=domains_payload,
        slug=app_row.college_slug,
        exclude_app_id=app_row.id,
    )

    if db.query(User.id).filter(User.email == app_row.applicant_email).first() is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with the applicant's email already exists.",
        )

    if existing_college is not None:
        college = existing_college
        college.is_active = True
        college.verification_suspended = False
        if not college.city:
            college.city = app_row.city
        if not college.timezone:
            college.timezone = app_row.timezone
    else:
        college = College(
            id=uuid.uuid4(),
            name=app_row.institution_name,
            slug=app_row.college_slug,
            city=app_row.city,
            timezone=app_row.timezone,
            is_active=True,
            verification_suspended=False,
        )
        db.add(college)
        db.flush()

    # Check employee ID collision inside the college before creating profile
    if (
        db.query(FacultyProfile.user_id)
        .filter(
            FacultyProfile.college_id == college.id,
            FacultyProfile.employee_id == app_row.applicant_employee_id,
        )
        .first()
        is not None
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Employee ID '{app_row.applicant_employee_id}' is already registered for this institution.",
        )

    # Activate existing inactive domains or create new active domains
    activated_domains: list[str] = []
    for entry in domains_payload:
        dom_str = str(entry["domain"]).strip().lower()
        allowed_role = str(entry.get("allowed_role") or "both")
        existing_dom = db.query(CollegeDomain).filter(CollegeDomain.domain == dom_str).first()
        if existing_dom is not None:
            existing_dom.is_active = True
            existing_dom.allowed_role = allowed_role
            existing_dom.added_by_founder_id = founder.id
        else:
            db.add(
                CollegeDomain(
                    id=uuid.uuid4(),
                    college_id=college.id,
                    domain=dom_str,
                    allowed_role=allowed_role,
                    added_by_founder_id=founder.id,
                    is_active=True,
                )
            )
        activated_domains.append(dom_str)

    # Create the initial College Administrator account (strictly role='college_admin')
    admin_user = User(
        id=uuid.uuid4(),
        college_id=college.id,
        email=app_row.applicant_email,
        password_hash=app_row.applicant_password_hash,
        role="college_admin",
        status="active",
        name=app_row.applicant_name,
        email_verified_at=now,
        is_college_admin=True,
    )
    db.add(admin_user)
    db.flush()

    db.add(
        FacultyProfile(
            user_id=admin_user.id,
            college_id=college.id,
            title=app_row.applicant_title,
            employee_id=app_row.applicant_employee_id,
            kind="management",
            department=app_row.applicant_department,
            designation=app_row.applicant_designation,
            designation_other_text=app_row.applicant_designation_other_text,
        )
    )

    appt = CollegeAdminAppointment(
        id=uuid.uuid4(),
        college_id=college.id,
        user_id=admin_user.id,
        position="primary_college_admin",
        permissions_json={},
        status="active",
        appointed_by_user_id=founder.id,
        reason=note or "Approved via institution onboarding application",
        responded_at=now,
    )
    db.add(appt)

    # Upsert CollegeVerificationPolicy with safe defaults
    policy = (
        db.query(CollegeVerificationPolicy)
        .filter(CollegeVerificationPolicy.college_id == college.id)
        .first()
    )
    if policy is None:
        policy = CollegeVerificationPolicy(
            college_id=college.id,
            student_reg_regex=app_row.student_reg_regex,
            student_id_prefix=app_row.student_id_prefix,
            faculty_emp_regex=app_row.faculty_emp_regex,
            faculty_id_prefix=app_row.faculty_id_prefix,
            require_id_verification_self_reg=True,
            require_id_verification_bulk=True,
            auto_approve_enabled=False,
            updated_by_user_id=founder.id,
        )
        db.add(policy)
    else:
        if app_row.student_reg_regex is not None:
            policy.student_reg_regex = app_row.student_reg_regex
        if app_row.student_id_prefix is not None:
            policy.student_id_prefix = app_row.student_id_prefix
        if app_row.faculty_emp_regex is not None:
            policy.faculty_emp_regex = app_row.faculty_emp_regex
        if app_row.faculty_id_prefix is not None:
            policy.faculty_id_prefix = app_row.faculty_id_prefix
        policy.updated_by_user_id = founder.id

    app_row.status = "approved"
    app_row.approved_college_id = college.id
    app_row.approved_admin_user_id = admin_user.id
    app_row.reviewed_by_founder_id = founder.id
    app_row.reviewed_at = now
    app_row.review_note = note

    notify_user(
        db,
        user_id=admin_user.id,
        college_id=college.id,
        category="college_admin_decision",
        title="Institution & Primary Admin Approved",
        body=(
            f"{college.name} is now active on CampusLine and you have been appointed as "
            "Primary College Administrator."
        ),
        data={"application_id": str(app_row.id), "decision": "approved"},
    )
    write_audit(
        db,
        action="founder.institution_application_approved",
        entity_type="institution_application",
        entity_id=app_row.id,
        actor_user_id=founder.id,
        college_id=college.id,
        metadata={
            "college_slug": college.slug,
            "activated_domains": activated_domains,
            "primary_admin_user_id": str(admin_user.id),
            "appointment_id": str(appt.id),
            "reused_existing_college": existing_college is not None,
        },
    )
    db.commit()

    _safe_send_email(
        to_email=admin_user.email,
        subject=f"Welcome to CampusLine — {college.name} Approved",
        body_text=(
            f"Hello {admin_user.name},\n\n"
            f"{college.name} has been approved and activated on CampusLine.\n"
            f"Activated domains: {', '.join(activated_domains)}\n\n"
            "You have been appointed as Primary College Administrator. "
            "You can now log in using the email and password from your application.\n"
        ),
    )

    return {
        "id": str(app_row.id),
        "status": "approved",
        "college_id": str(college.id),
        "college_slug": college.slug,
        "activated_domains": activated_domains,
        "primary_admin_user_id": str(admin_user.id),
        "appointment_id": str(appt.id),
        "reused_existing_college": existing_college is not None,
    }
