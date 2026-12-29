"""College onboarding APIs: CSV/Excel bulk student provisioning with preview,
validation, error report export, individual activation emails, resend activation,
import history, and college-scoped student suspension/restoration.
"""

from __future__ import annotations

import csv
import io
import logging
import re
import secrets
import smtplib
import zipfile
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile, status
from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException
from pydantic import BaseModel, Field
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.auth import _build_action_urls
from app.api.workflows import _require_college_admin
from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import generate_opaque_token, hash_password, hash_token
from app.models.stage1 import (
    AccountActivation,
    BulkImportBatch,
    BulkImportRow,
    CollegeDomain,
    CollegeVerificationPolicy,
    IDVerification,
    StudentProfile,
    User,
    UserSession,
)
from app.services.audit import write_audit
from app.services.email_service import send_email
from app.services.xlsx_export import build_xlsx_bytes

router = APIRouter(prefix="/college-admin", tags=["college-onboarding"])
logger = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = 5 * 1024 * 1024
MAX_XLSX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024
MAX_IMPORT_ROWS = 2000

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

HEADER_ALIASES = {
    "email": "email",
    "college_email": "email",
    "student_email": "email",
    "reg_number": "reg_number",
    "registration_number": "reg_number",
    "roll_number": "reg_number",
    "roll_no": "reg_number",
    "student_id": "reg_number",
    "name": "name",
    "full_name": "name",
    "student_name": "name",
    "batch": "batch",
    "grad_year": "grad_year",
    "graduation_year": "grad_year",
    "stream": "stream",
    "department": "stream",
    "program": "stream",
    "specialization": "specialization",
    "class_section": "class_section",
    "section": "class_section",
}


def _csv_safe(value: object) -> str:
    s = "" if value is None else str(value)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + s
    return s


def _normalize_headers(headers: list[object]) -> dict[str, int]:
    mapping: dict[str, int] = {}
    for idx, raw in enumerate(headers):
        key = str(raw or "").strip().lower().replace(" ", "_").replace("-", "_")
        canon = HEADER_ALIASES.get(key)
        if canon and canon not in mapping:
            mapping[canon] = idx
    return mapping


def _extract_rows_from_table(raw_rows: list[list[object]]) -> list[dict[str, str]]:
    if not raw_rows:
        raise HTTPException(status_code=422, detail="The uploaded file is empty.")
    header_map = _normalize_headers(raw_rows[0])
    required_cols = {"email", "reg_number", "name", "batch", "grad_year", "stream"}
    missing = sorted(required_cols - set(header_map.keys()))
    if missing:
        raise HTTPException(
            status_code=422,
            detail=f"Missing required column(s): {', '.join(missing)}.",
        )
    parsed: list[dict[str, str]] = []
    for row in raw_rows[1:]:
        # Skip completely blank lines
        if not any(str(c or "").strip() for c in row):
            continue
        item: dict[str, str] = {}
        for field in ("email", "reg_number", "name", "batch", "grad_year", "stream", "specialization", "class_section"):
            idx = header_map.get(field)
            val = row[idx] if idx is not None and idx < len(row) else ""
            if isinstance(val, float) and field == "grad_year" and val.is_integer():
                item[field] = str(int(val))
            else:
                item[field] = str(val if val is not None else "").strip()
        parsed.append(item)
        if len(parsed) > MAX_IMPORT_ROWS:
            raise HTTPException(status_code=422, detail=f"Upload exceeds maximum of {MAX_IMPORT_ROWS} rows.")
    if not parsed:
        raise HTTPException(status_code=422, detail="No student rows found below the header row.")
    return parsed


def _parse_csv_bytes(data: bytes) -> list[dict[str, str]]:
    try:
        text_content = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(status_code=422, detail="CSV must be UTF-8 encoded.") from None
    reader = csv.reader(io.StringIO(text_content))
    return _extract_rows_from_table([list(r) for r in reader])


def _parse_xlsx_bytes(data: bytes) -> list[dict[str, str]]:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            total_uncompressed = sum(info.file_size for info in zf.infolist())
            if total_uncompressed > MAX_XLSX_UNCOMPRESSED_BYTES:
                raise HTTPException(status_code=422, detail="Excel file expands beyond the safe size limit.")
    except zipfile.BadZipFile:
        raise HTTPException(status_code=422, detail="Invalid Excel (.xlsx) file.") from None

    try:
        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except (InvalidFileException, zipfile.BadZipFile, OSError, KeyError, ValueError):
        raise HTTPException(status_code=422, detail="Unable to read Excel (.xlsx) workbook.") from None
    try:
        ws = wb.active
        if ws is None:
            raise HTTPException(status_code=422, detail="Excel workbook has no active worksheet.")
        raw_rows = [list(r) for r in ws.iter_rows(values_only=True)]
        return _extract_rows_from_table(raw_rows)
    finally:
        wb.close()


def _send_activation_email(to_email: str, student_name: str, raw_token: str, ttl_hours: int) -> bool:
    reset_url, deep_link = _build_action_urls("activate-account", raw_token)
    body_lines = [
        f"Hello {student_name},",
        "",
        "Your college administrator has created your CampusLine student account.",
        f"Open this single-use link to set your own password and activate your account (expires in {ttl_hours} hours):",
        reset_url,
    ]
    if deep_link and deep_link != reset_url:
        body_lines.extend(["", f"Or open directly in the CampusLine mobile app:\n{deep_link}"])
    body_lines.extend([
        "",
        "If the link does not open on your phone, paste this activation token in the Activate Account screen:",
        raw_token,
        "",
        "Never share this link or token with anyone.",
    ])
    try:
        send_email(
            to_email=to_email,
            subject="Activate your CampusLine student account",
            body_text="\n".join(body_lines),
            action_url=reset_url,
        )
        return True
    except (OSError, smtplib.SMTPException, RuntimeError) as exc:
        logger.warning("Activation email delivery failed (%s)", type(exc).__name__)
        return False


def _issue_activation_token(
    db: Session,
    *,
    college_id: UUID,
    user_id: UUID,
    created_by_user_id: UUID,
) -> tuple[str, int]:
    settings = get_settings()
    now = datetime.now(UTC)
    db.query(AccountActivation).filter(
        AccountActivation.college_id == college_id,
        AccountActivation.user_id == user_id,
        AccountActivation.consumed_at.is_(None),
    ).update({"consumed_at": now})
    raw_token = generate_opaque_token(32)
    ttl_hours = settings.account_activation_ttl_hours
    db.add(
        AccountActivation(
            college_id=college_id,
            user_id=user_id,
            token_hash=hash_token(raw_token),
            expires_at=now + timedelta(hours=ttl_hours),
            created_by_user_id=created_by_user_id,
        )
    )
    return raw_token, ttl_hours


def _serialize_row(r: BulkImportRow) -> dict:
    return {
        "id": str(r.id),
        "row_number": r.row_number,
        "email": r.email,
        "reg_number": r.reg_number,
        "name": r.name,
        "batch": r.batch,
        "grad_year": r.grad_year,
        "stream": r.stream,
        "specialization": r.specialization,
        "class_section": r.class_section,
        "is_valid": r.is_valid,
        "status": r.status,
        "errors": r.errors_json or [],
        "provisioned_user_id": str(r.provisioned_user_id) if r.provisioned_user_id else None,
        "activation_sent_at": r.activation_sent_at.isoformat() if r.activation_sent_at else None,
    }


def _serialize_batch(b: BulkImportBatch) -> dict:
    return {
        "id": str(b.id),
        "filename": b.filename,
        "file_format": b.file_format,
        "status": b.status,
        "total_rows": b.total_rows,
        "valid_rows": b.valid_rows,
        "invalid_rows": b.invalid_rows,
        "provisioned_rows": b.provisioned_rows,
        "created_at": b.created_at.isoformat(),
        "committed_at": b.committed_at.isoformat() if b.committed_at else None,
    }


@router.post("/imports/preview", status_code=status.HTTP_201_CREATED)
async def preview_student_import(
    file: UploadFile = File(...),
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    """Upload CSV or Excel (.xlsx), validate every row, and store a preview batch."""
    assert user.college_id is not None
    filename = (file.filename or "students.csv").strip()[:255]
    ext = filename.lower().rsplit(".", 1)[-1] if "." in filename else ""
    if ext not in ("csv", "xlsx"):
        raise HTTPException(status_code=422, detail="Only .csv and .xlsx files are supported.")

    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Uploaded file exceeds 5 MB limit.")
    if not data:
        raise HTTPException(status_code=422, detail="Uploaded file is empty.")

    raw_rows = _parse_csv_bytes(data) if ext == "csv" else _parse_xlsx_bytes(data)

    # Load active student-eligible domains for THIS college only
    domains = (
        db.query(CollegeDomain)
        .filter(
            CollegeDomain.college_id == user.college_id,
            CollegeDomain.is_active.is_(True),
            CollegeDomain.allowed_role.in_(("both", "student")),
        )
        .all()
    )
    allowed_domain_set = {d.domain.lower() for d in domains}

    policy = (
        db.query(CollegeVerificationPolicy)
        .filter(CollegeVerificationPolicy.college_id == user.college_id)
        .first()
    )

    candidate_emails = sorted({r["email"].lower() for r in raw_rows if r["email"]})
    candidate_regs = sorted({r["reg_number"] for r in raw_rows if r["reg_number"]})

    # Check existing emails strictly within caller's own college to prevent cross-college leakage.
    # Emails outside the caller's approved college domains are already rejected by domain validation.
    existing_emails: set[str] = set()
    if candidate_emails:
        existing_emails = {
            row[0].lower()
            for row in db.query(User.email)
            .filter(User.college_id == user.college_id, User.email.in_(candidate_emails))
            .all()
        }

    existing_regs: set[str] = set()
    if candidate_regs:
        existing_regs = {
            row[0]
            for row in db.query(StudentProfile.reg_number)
            .filter(
                StudentProfile.college_id == user.college_id,
                StudentProfile.reg_number.in_(candidate_regs),
            )
            .all()
        }

    seen_emails: set[str] = set()
    seen_regs: set[str] = set()
    row_models: list[BulkImportRow] = []
    valid_count = 0
    invalid_count = 0

    for idx, r in enumerate(raw_rows, start=2):
        errs: list[str] = []
        email = r["email"].strip().lower()
        reg_no = r["reg_number"].strip()
        name = r["name"].strip()
        batch_val = r["batch"].strip()
        stream = r["stream"].strip()
        grad_raw = r["grad_year"].strip()
        grad_year: int | None = None

        if not name:
            errs.append("Missing student name.")
        if not email or not EMAIL_RE.match(email):
            errs.append("Invalid or missing email address.")
        else:
            dom = email.split("@", 1)[1]
            if dom not in allowed_domain_set:
                errs.append(f"Domain '@{dom}' is not an active student email domain for your college.")
            if email in seen_emails:
                errs.append("Duplicate email inside uploaded file.")
            elif email in existing_emails:
                errs.append("An account with this email already exists.")
            seen_emails.add(email)

        if not reg_no:
            errs.append("Missing registration number.")
        else:
            if reg_no in seen_regs:
                errs.append("Duplicate registration number inside uploaded file.")
            elif reg_no in existing_regs:
                errs.append("Registration number already exists in your college.")
            seen_regs.add(reg_no)
            if policy is not None:
                if policy.student_id_prefix and not reg_no.startswith(policy.student_id_prefix):
                    errs.append(f"Registration number must start with '{policy.student_id_prefix}'.")
                if policy.student_reg_regex and not re.fullmatch(policy.student_reg_regex, reg_no):
                    errs.append("Registration number does not match your college's required format.")

        if not batch_val:
            errs.append("Missing batch.")
        if not stream:
            errs.append("Missing stream.")
        if not grad_raw:
            errs.append("Missing graduation year.")
        else:
            try:
                grad_year = int(grad_raw)
                if grad_year < 2000 or grad_year > 2100:
                    errs.append("Graduation year out of reasonable range.")
                elif policy is not None:
                    if policy.eligible_grad_year_min is not None and grad_year < policy.eligible_grad_year_min:
                        errs.append(f"Graduation year must be >= {policy.eligible_grad_year_min}.")
                    if policy.eligible_grad_year_max is not None and grad_year > policy.eligible_grad_year_max:
                        errs.append(f"Graduation year must be <= {policy.eligible_grad_year_max}.")
            except ValueError:
                errs.append("Graduation year must be a valid integer.")

        is_valid = len(errs) == 0
        if is_valid:
            valid_count += 1
        else:
            invalid_count += 1

        row_models.append(
            BulkImportRow(
                college_id=user.college_id,
                row_number=idx,
                email=email[:320],
                reg_number=reg_no[:64],
                name=name[:160],
                batch=batch_val[:32],
                grad_year=grad_year,
                stream=stream[:64],
                specialization=r["specialization"][:120] if r["specialization"] else None,
                class_section=r["class_section"][:32] if r["class_section"] else None,
                is_valid=is_valid,
                errors_json=errs,
                status="valid" if is_valid else "invalid",
            )
        )

    batch = BulkImportBatch(
        college_id=user.college_id,
        uploaded_by_user_id=user.id,
        filename=filename,
        file_format=ext,
        status="previewed",
        total_rows=len(row_models),
        valid_rows=valid_count,
        invalid_rows=invalid_count,
        provisioned_rows=0,
    )
    db.add(batch)
    db.flush()
    for rm in row_models:
        rm.batch_id = batch.id
        db.add(rm)
    db.flush()
    write_audit(
        db,
        action="college_admin.bulk_import_previewed",
        entity_type="bulk_import_batch",
        entity_id=batch.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"filename": filename, "total_rows": batch.total_rows, "valid_rows": valid_count, "invalid_rows": invalid_count},
    )
    out = {**_serialize_batch(batch), "rows": [_serialize_row(r) for r in row_models]}
    db.commit()
    return out


@router.post("/imports/{batch_id}/commit")
def commit_student_import(
    batch_id: UUID,
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    """Provision valid rows as pending_activation accounts and email individual single-use links."""
    assert user.college_id is not None
    batch = (
        db.query(BulkImportBatch)
        .filter(BulkImportBatch.id == batch_id, BulkImportBatch.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if batch is None:
        raise HTTPException(status_code=404, detail="Import batch not found in your college.")
    if batch.status == "committed":
        raise HTTPException(status_code=409, detail="This import batch has already been committed.")

    rows = (
        db.query(BulkImportRow)
        .filter(BulkImportRow.batch_id == batch.id, BulkImportRow.college_id == user.college_id, BulkImportRow.is_valid.is_(True))
        .order_by(BulkImportRow.row_number.asc())
        .all()
    )

    provisioned = 0
    skipped = 0
    email_failed = 0
    # Store plain values before commit so post-commit RLS reset never triggers expired-attribute reloads.
    pending_emails: list[tuple[UUID, str, str, str, int]] = []

    for r in rows:
        # Unusable random password hash — student MUST activate and choose their own password.
        unusable_hash = hash_password(secrets.token_urlsafe(32))
        try:
            with db.begin_nested():
                new_user = User(
                    college_id=user.college_id,
                    email=r.email,
                    password_hash=unusable_hash,
                    role="student",
                    status="pending_activation",
                    name=r.name,
                )
                db.add(new_user)
                db.flush()
                db.add(
                    StudentProfile(
                        user_id=new_user.id,
                        college_id=user.college_id,
                        reg_number=r.reg_number,
                        batch=r.batch,
                        grad_year=r.grad_year or datetime.now(UTC).year,
                        stream=r.stream,
                        specialization=r.specialization,
                        class_section=r.class_section,
                    )
                )
                raw_token, ttl_hours = _issue_activation_token(
                    db,
                    college_id=user.college_id,
                    user_id=new_user.id,
                    created_by_user_id=user.id,
                )
                r.provisioned_user_id = new_user.id
                r.status = "provisioned"
                db.flush()
                pending_emails.append((r.id, r.email, r.name, raw_token, ttl_hours))
                provisioned += 1
        except IntegrityError:
            r.status = "skipped_duplicate"
            r.errors_json = [*(r.errors_json or []), "Duplicate email or registration number detected at commit time."]
            skipped += 1

    now = datetime.now(UTC)
    college_id = user.college_id
    actor_id = user.id
    batch.status = "committed"
    batch.provisioned_rows = provisioned
    batch.committed_at = now
    write_audit(
        db,
        action="college_admin.bulk_import_committed",
        entity_type="bulk_import_batch",
        entity_id=batch.id,
        actor_user_id=actor_id,
        college_id=college_id,
        metadata={"provisioned_rows": provisioned, "skipped_duplicates": skipped},
    )
    out_batch = _serialize_batch(batch)
    db.commit()

    # Dispatch individual activation emails after committing so accounts always exist on failure.
    from app.core.database import set_rls_context

    if pending_emails:
        sent_ids: list[UUID] = []
        failed_ids: list[UUID] = []
        for row_id, to_email, stu_name, raw_token, ttl_hours in pending_emails:
            if _send_activation_email(to_email, stu_name, raw_token, ttl_hours):
                sent_ids.append(row_id)
            else:
                failed_ids.append(row_id)
                email_failed += 1

        set_rls_context(db, college_id=college_id, current_user_id=actor_id)
        sent_at = datetime.now(UTC)
        if sent_ids:
            db.query(BulkImportRow).filter(
                BulkImportRow.id.in_(sent_ids),
                BulkImportRow.college_id == college_id,
            ).update({"activation_sent_at": sent_at}, synchronize_session=False)
        for fid in failed_ids:
            frow = db.query(BulkImportRow).filter(BulkImportRow.id == fid, BulkImportRow.college_id == college_id).first()
            if frow is not None:
                frow.status = "email_failed"
                frow.errors_json = [*(frow.errors_json or []), "Activation email could not be delivered; use Resend Activation."]
        db.commit()

    return {
        **out_batch,
        "skipped_duplicates": skipped,
        "email_failed": email_failed,
    }


@router.get("/imports")
def list_import_batches(
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(BulkImportBatch)
        .filter(BulkImportBatch.college_id == user.college_id)
        .order_by(BulkImportBatch.created_at.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )
    return [_serialize_batch(b) for b in rows]


@router.get("/imports/{batch_id}")
def get_import_batch(
    batch_id: UUID,
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    batch = (
        db.query(BulkImportBatch)
        .filter(BulkImportBatch.id == batch_id, BulkImportBatch.college_id == user.college_id)
        .first()
    )
    if batch is None:
        raise HTTPException(status_code=404, detail="Import batch not found in your college.")
    rows = (
        db.query(BulkImportRow)
        .filter(BulkImportRow.batch_id == batch.id, BulkImportRow.college_id == user.college_id)
        .order_by(BulkImportRow.row_number.asc())
        .all()
    )
    return {**_serialize_batch(batch), "rows": [_serialize_row(r) for r in rows]}


@router.get("/imports/{batch_id}/errors")
def download_import_error_report(
    batch_id: UUID,
    fmt: str = Query(default="csv", alias="format", pattern="^(csv|xlsx)$"),
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    """Download invalid / skipped / email-failed rows as CSV or Excel (.xlsx)."""
    batch = (
        db.query(BulkImportBatch)
        .filter(BulkImportBatch.id == batch_id, BulkImportBatch.college_id == user.college_id)
        .first()
    )
    if batch is None:
        raise HTTPException(status_code=404, detail="Import batch not found in your college.")
    err_rows = (
        db.query(BulkImportRow)
        .filter(
            BulkImportRow.batch_id == batch.id,
            BulkImportRow.college_id == user.college_id,
            BulkImportRow.status.in_(("invalid", "skipped_duplicate", "email_failed")),
        )
        .order_by(BulkImportRow.row_number.asc())
        .all()
    )
    headers = ["row_number", "status", "email", "reg_number", "name", "batch", "grad_year", "stream", "errors"]
    matrix = [
        [
            r.row_number,
            r.status,
            _csv_safe(r.email),
            _csv_safe(r.reg_number),
            _csv_safe(r.name),
            _csv_safe(r.batch),
            r.grad_year if r.grad_year is not None else "",
            _csv_safe(r.stream),
            _csv_safe("; ".join(r.errors_json or [])),
        ]
        for r in err_rows
    ]
    if fmt == "xlsx":
        payload = build_xlsx_bytes(headers=headers, rows=matrix, sheet_name="Import Errors")
        return Response(
            content=payload,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="import-{batch.id}-errors.xlsx"'},
        )
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(headers)
    writer.writerows(matrix)
    return Response(
        content=buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="import-{batch.id}-errors.csv"'},
    )


@router.post("/imports/{batch_id}/rows/{row_id}/resend")
def resend_activation_email(
    batch_id: UUID,
    row_id: UUID,
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    assert user.college_id is not None
    row = (
        db.query(BulkImportRow)
        .filter(
            BulkImportRow.id == row_id,
            BulkImportRow.batch_id == batch_id,
            BulkImportRow.college_id == user.college_id,
        )
        .with_for_update()
        .first()
    )
    if row is None or row.provisioned_user_id is None:
        raise HTTPException(status_code=404, detail="Provisioned import row not found.")
    target = (
        db.query(User)
        .filter(User.id == row.provisioned_user_id, User.college_id == user.college_id)
        .first()
    )
    if target is None or target.status != "pending_activation":
        raise HTTPException(status_code=409, detail="Student account is not awaiting activation.")

    raw_token, ttl_hours = _issue_activation_token(
        db,
        college_id=user.college_id,
        user_id=target.id,
        created_by_user_id=user.id,
    )
    target_email = target.email
    target_name = target.name
    college_id = user.college_id
    actor_id = user.id
    write_audit(
        db,
        action="college_admin.activation_resent",
        entity_type="user",
        entity_id=target.id,
        actor_user_id=actor_id,
        college_id=college_id,
        metadata={"batch_id": str(batch_id), "row_id": str(row_id)},
    )
    db.commit()

    from app.core.database import set_rls_context

    sent = _send_activation_email(target_email, target_name, raw_token, ttl_hours)
    set_rls_context(db, college_id=college_id, current_user_id=actor_id)
    frow = db.query(BulkImportRow).filter(BulkImportRow.id == row_id, BulkImportRow.college_id == college_id).first()
    if sent:
        if frow is not None:
            frow.activation_sent_at = datetime.now(UTC)
            frow.status = "provisioned"
        db.commit()
        return {"sent": True, "email": target_email}
    if frow is not None:
        frow.status = "email_failed"
    db.commit()
    raise HTTPException(status_code=502, detail="Could not deliver activation email right now.")


class StudentSuspendRequest(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


@router.get("/students")
def list_college_students(
    q: str = Query(default="", max_length=120),
    status_filter: str = Query(
        default="all",
        pattern="^(all|pending_activation|pending_id|id_review|retake|rejected|active|disabled|graduated)$",
    ),
    limit: int = Query(default=50, ge=1, le=200),
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    query = (
        db.query(User, StudentProfile)
        .outerjoin(StudentProfile, StudentProfile.user_id == User.id)
        .filter(User.college_id == user.college_id, User.role == "student")
    )
    if status_filter != "all":
        query = query.filter(User.status == status_filter)
    term = q.strip()
    if term:
        like = f"%{term}%"
        query = query.filter(or_(User.email.ilike(like), User.name.ilike(like), StudentProfile.reg_number.ilike(like)))
    rows = query.order_by(User.created_at.desc()).limit(limit).all()
    return [
        {
            "id": str(u.id),
            "name": u.name,
            "email": u.email,
            "status": u.status,
            "reg_number": sp.reg_number if sp else None,
            "batch": sp.batch if sp else None,
            "grad_year": sp.grad_year if sp else None,
            "stream": sp.stream if sp else None,
            "email_verified_at": u.email_verified_at.isoformat() if u.email_verified_at else None,
            "disabled_reason": u.disabled_reason,
        }
        for u, sp in rows
    ]


@router.post("/students/{student_id}/suspend")
def suspend_college_student(
    student_id: UUID,
    body: StudentSuspendRequest,
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    assert user.college_id is not None
    target = (
        db.query(User)
        .filter(User.id == student_id, User.college_id == user.college_id, User.role == "student")
        .with_for_update()
        .first()
    )
    if target is None:
        raise HTTPException(status_code=404, detail="Student not found in your college.")
    now = datetime.now(UTC)
    target.status = "disabled"
    target.disabled_reason = body.reason.strip()
    db.query(UserSession).filter(UserSession.user_id == target.id, UserSession.revoked_at.is_(None)).update(
        {"revoked_at": now}
    )
    from app.models.stage3 import EventScanner

    db.query(EventScanner).filter(
        EventScanner.college_id == user.college_id,
        EventScanner.user_id == target.id,
        EventScanner.revoked_at.is_(None),
    ).update({"revoked_at": now}, synchronize_session=False)
    write_audit(
        db,
        action="college_admin.student_suspended",
        entity_type="user",
        entity_id=target.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"reason": target.disabled_reason},
    )
    db.commit()
    from app.api.forums import hub as forum_hub
    from app.services.sync_hub import sync_hub

    sync_hub.disconnect_user(target.id, code=4403)
    forum_hub.disconnect_user_sync(target.id, code=4403)
    return {"id": str(target.id), "status": target.status}


@router.post("/students/{student_id}/restore")
def restore_college_student(
    student_id: UUID,
    user: User = Depends(_require_college_admin),
    db: Session = Depends(get_db),
):
    from app.models.stage1 import AuditLog

    assert user.college_id is not None
    target = (
        db.query(User)
        .filter(User.id == student_id, User.college_id == user.college_id, User.role == "student")
        .with_for_update()
        .first()
    )
    if target is None:
        raise HTTPException(status_code=404, detail="Student not found in your college.")
    if target.status != "disabled":
        raise HTTPException(status_code=409, detail=f"Student account is not disabled (status: {target.status}).")

    # Prevent college_admin from overriding a founder suspension.
    latest_disable = (
        db.query(AuditLog.action)
        .filter(
            AuditLog.entity_type == "user",
            AuditLog.entity_id == str(target.id),
            AuditLog.action.in_(("founder.user_disabled", "college_admin.student_suspended")),
        )
        .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
        .first()
    )
    if latest_disable is not None and latest_disable[0] == "founder.user_disabled":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This account was disabled by a platform founder and can only be restored by a founder.",
        )

    latest_idv = (
        db.query(IDVerification)
        .filter(IDVerification.user_id == target.id, IDVerification.college_id == user.college_id)
        .order_by(IDVerification.created_at.desc())
        .first()
    )
    if latest_idv is not None and latest_idv.status == "rejected":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot restore a student whose latest ID verification was rejected.",
        )

    if target.email_verified_at is None:
        next_status = "pending_activation"
    else:
        approved_id = (
            db.query(IDVerification.id)
            .filter(
                IDVerification.user_id == target.id,
                IDVerification.college_id == user.college_id,
                IDVerification.status == "approved",
            )
            .first()
        )
        policy = (
            db.query(CollegeVerificationPolicy)
            .filter(CollegeVerificationPolicy.college_id == user.college_id)
            .first()
        )
        needs_id = True if policy is None else bool(policy.require_id_verification_self_reg)
        next_status = "active" if (approved_id is not None or not needs_id) else "pending_id"

    target.status = next_status
    target.disabled_reason = None
    write_audit(
        db,
        action="college_admin.student_restored",
        entity_type="user",
        entity_id=target.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"restored_status": next_status},
    )
    db.commit()
    return {"id": str(target.id), "status": target.status}
