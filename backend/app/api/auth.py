"""Authentication, domain-gated registration, email verification, sessions & password reset."""

from __future__ import annotations

import base64
import json
import logging
import smtplib
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import get_current_session_id, get_current_user
from app.api.serializers import serialize_user
from app.core.config import get_settings
from app.core.database import get_db, set_rls_context
from app.core.encryption import decrypt_bytes, encrypt_bytes, get_email_payload_key
from app.core.rate_limit import enforce_rate_limit
from app.core.security import (
    create_access_token,
    generate_opaque_token,
    hash_password,
    hash_token,
    verify_password,
)
from app.models.stage1 import (
    AccountActivation,
    College,
    CollegeDomain,
    CollegeVerificationPolicy,
    EmailVerification,
    FacultyProfile,
    PasswordReset,
    StudentProfile,
    User,
    UserSession,
)
from app.schemas.stage1 import (
    FacultyRegisterRequest,
    LoginRequest,
    PasswordResetConfirmRequest,
    PasswordResetRequest,
    RefreshRequest,
    StudentRegisterRequest,
    TokenResponse,
    UserOut,
    VerifyEmailRequest,
)
from app.services.audit import write_audit
from app.services.email_service import send_email

router = APIRouter(prefix="/auth", tags=["auth"])
logger = logging.getLogger(__name__)


def _as_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)


def _lookup_approved_domain(db: Session, email: str) -> CollegeDomain:
    normalized = email.strip().lower()
    if "@" not in normalized:
        raise HTTPException(status_code=400, detail="Invalid email address")
    domain = normalized.split("@", 1)[1]
    row = (
        db.query(CollegeDomain)
        .join(College, College.id == CollegeDomain.college_id)
        .filter(
            CollegeDomain.domain == domain,
            CollegeDomain.is_active.is_(True),
            College.is_active.is_(True),
        )
        .first()
    )
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                f"Email domain '@{domain}' is not approved for CampusLine. "
                "Personal emails are rejected — use your official college email."
            ),
        )
    return row


def _check_domain_role_allowed(domain_row: CollegeDomain, role_intent: str) -> None:
    allowed = getattr(domain_row, "allowed_role", "both") or "both"
    if allowed != "both" and allowed != role_intent:
        role_label = "student" if role_intent == "student" else "faculty/management"
        allowed_label = "student" if allowed == "student" else "faculty/management"
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Email domain '@{domain_row.domain}' is restricted to {allowed_label} accounts and cannot be used for {role_label} registration.",
        )


def _issue_session_tokens(
    db: Session,
    *,
    user: User,
    device_label: str | None = None,
) -> TokenResponse:
    settings = get_settings()
    raw_refresh = generate_opaque_token(32)
    refresh_hash = hash_token(raw_refresh)
    now = datetime.now(UTC)

    session_row = UserSession(
        user_id=user.id,
        refresh_token_hash=refresh_hash,
        device_label=device_label,
        expires_at=now + timedelta(days=settings.refresh_token_days),
        last_used_at=now,
    )
    db.add(session_row)
    db.flush()

    access_token, access_expires_at = create_access_token(
        user_id=user.id,
        session_id=session_row.id,
        role=user.role,
        college_id=user.college_id,
        status=user.status,
    )

    return TokenResponse(
        access_token=access_token,
        refresh_token=raw_refresh,
        expires_at=access_expires_at,
        user=serialize_user(db, user),
    )


def _is_localhost_url(url: str) -> bool:
    low = url.strip().lower()
    return any(h in low for h in ("//localhost", "//127.0.0.1", "//0.0.0.0"))


def _build_action_urls(path: str, raw_token: str) -> tuple[str, str | None]:
    """Return (primary_url, deep_link_url) without exposing localhost as a public phone link."""
    settings = get_settings()
    deep_link = f"campusline://{path.lstrip('/')}?token={raw_token}"
    base = settings.public_app_url.strip().rstrip("/")
    if not base or _is_localhost_url(base):
        # Never claim localhost works from a physical device — prefer the native app deep link.
        return deep_link, deep_link
    return f"{base}/{path.lstrip('/')}?token={raw_token}", deep_link


def _create_pending_verification(
    db: Session,
    *,
    email: str,
    role_intent: str,
    payload: dict,
) -> dict:
    settings = get_settings()
    normalized_email = email.strip().lower()
    domain_row = _lookup_approved_domain(db, normalized_email)
    _check_domain_role_allowed(domain_row, role_intent)

    # System context solely for email lookup & encrypted pending-registration row insertion.
    set_rls_context(db, is_system=True)

    existing = db.query(User).filter(User.email == normalized_email).first()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this college email already exists.",
        )

    # Apply college verification policy rules (only when configured for that college).
    import re

    from app.models.stage1 import CollegeVerificationPolicy

    policy = (
        db.query(CollegeVerificationPolicy)
        .filter(CollegeVerificationPolicy.college_id == domain_row.college_id)
        .first()
    )
    if policy is not None:
        if role_intent == "student":
            reg_no = str(payload.get("reg_number") or "").strip()
            if policy.student_id_prefix and not reg_no.startswith(policy.student_id_prefix):
                raise HTTPException(
                    status_code=422,
                    detail=f"Student registration number must start with '{policy.student_id_prefix}'.",
                )
            if policy.student_reg_regex and not re.fullmatch(policy.student_reg_regex, reg_no):
                raise HTTPException(
                    status_code=422,
                    detail="Student registration number does not match your college's required format.",
                )
            gy = payload.get("grad_year")
            if isinstance(gy, int):
                if policy.eligible_grad_year_min is not None and gy < policy.eligible_grad_year_min:
                    raise HTTPException(status_code=422, detail=f"Graduation year must be >= {policy.eligible_grad_year_min}.")
                if policy.eligible_grad_year_max is not None and gy > policy.eligible_grad_year_max:
                    raise HTTPException(status_code=422, detail=f"Graduation year must be <= {policy.eligible_grad_year_max}.")
        elif role_intent == "faculty_mgmt":
            emp_id = str(payload.get("employee_id") or "").strip()
            if policy.faculty_id_prefix and not emp_id.startswith(policy.faculty_id_prefix):
                raise HTTPException(
                    status_code=422,
                    detail=f"Faculty employee ID must start with '{policy.faculty_id_prefix}'.",
                )
            if policy.faculty_emp_regex and not re.fullmatch(policy.faculty_emp_regex, emp_id):
                raise HTTPException(
                    status_code=422,
                    detail="Faculty employee ID does not match your college's required format.",
                )

    # Invalidate older unconsumed verification links for this email.
    now = datetime.now(UTC)
    db.query(EmailVerification).filter(
        EmailVerification.email == normalized_email,
        EmailVerification.consumed_at.is_(None),
    ).update({"consumed_at": now})

    raw_token = generate_opaque_token(32)
    plaintext = json.dumps(payload).encode("utf-8")
    aad = f"{domain_row.college_id}:{normalized_email}:{role_intent}".encode()
    blob = encrypt_bytes(plaintext, get_email_payload_key(), aad=aad)

    ev = EmailVerification(
        college_id=domain_row.college_id,
        email=normalized_email,
        role_intent=role_intent,
        payload_ciphertext=base64.b64encode(blob.ciphertext).decode("ascii"),
        payload_nonce=blob.nonce_b64,
        token_hash=hash_token(raw_token),
        expires_at=now + timedelta(minutes=settings.email_verify_ttl_minutes),
    )
    db.add(ev)
    write_audit(
        db,
        action="registration.verification_requested",
        entity_type="email_verification",
        entity_id=ev.id,
        college_id=domain_row.college_id,
        metadata={"role_intent": role_intent, "email_domain": domain_row.domain},
    )
    db.commit()

    verify_url, deep_link = _build_action_urls("verify-email", raw_token)
    body_lines = [
        "Welcome to CampusLine!",
        "",
        f"Open this single-use link to create your account (expires in {settings.email_verify_ttl_minutes} minutes):",
        verify_url,
    ]
    if deep_link and deep_link != verify_url:
        body_lines.extend(["", f"Or open directly in the CampusLine mobile app:\n{deep_link}"])
    body_lines.extend([
        "",
        "If the link does not open on your phone, paste this verification token in the Verify Email screen:",
        raw_token,
        "",
        "If you did not request this, you can safely ignore this message.",
    ])
    send_email(
        to_email=normalized_email,
        subject="Verify your CampusLine college email",
        body_text="\n".join(body_lines),
        action_url=verify_url,
    )

    resp = {
        "message": (
            "Verification link sent to your college email. "
            "Your account will be created only after you verify it."
        ),
        "expires_in_minutes": settings.email_verify_ttl_minutes,
        "uses_deep_link": verify_url.startswith("campusline://"),
    }
    if settings.app_env == "development":
        resp["dev_verification_hint"] = "Check backend/storage/mail_outbox for the verification link/token."
    return resp


@router.get("/domains")
def list_public_approved_domains(db: Session = Depends(get_db)):
    rows = (
        db.query(CollegeDomain, College)
        .join(College, College.id == CollegeDomain.college_id)
        .filter(CollegeDomain.is_active.is_(True), College.is_active.is_(True))
        .order_by(College.name.asc(), CollegeDomain.domain.asc())
        .all()
    )
    return [
        {"domain": d.domain, "college_name": c.name, "timezone": c.timezone, "allowed_role": d.allowed_role}
        for d, c in rows
    ]


@router.post("/register/student", status_code=status.HTTP_202_ACCEPTED)
def register_student(request: Request, body: StudentRegisterRequest, db: Session = Depends(get_db)):
    enforce_rate_limit(request, "auth:register")
    payload = {
        "name": body.name.strip(),
        "email": body.email.strip().lower(),
        "password_hash": hash_password(body.password),
        "role": "student",
        "reg_number": body.reg_number.strip(),
        "batch": body.batch.strip(),
        "grad_year": body.grad_year,
        "stream": body.stream,
        "stream_other_text": body.stream_other_text.strip() if body.stream_other_text else None,
        "specialization": body.specialization.strip() if body.specialization else None,
        "class_section": body.class_section.strip() if body.class_section else None,
    }
    return _create_pending_verification(
        db,
        email=body.email,
        role_intent="student",
        payload=payload,
    )


@router.post("/register/faculty", status_code=status.HTTP_202_ACCEPTED)
def register_faculty(request: Request, body: FacultyRegisterRequest, db: Session = Depends(get_db)):
    enforce_rate_limit(request, "auth:register")
    payload = {
        "name": body.name.strip(),
        "email": body.email.strip().lower(),
        "password_hash": hash_password(body.password),
        "role": "faculty_mgmt",
        "title": body.title,
        "employee_id": body.employee_id.strip(),
        "kind": body.kind,
        "department": body.department.strip(),
        "designation": body.designation,
        "designation_other_text": (
            body.designation_other_text.strip() if body.designation_other_text else None
        ),
    }
    return _create_pending_verification(
        db,
        email=body.email,
        role_intent="faculty_mgmt",
        payload=payload,
    )


@router.post("/verify-email", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
def verify_email(body: VerifyEmailRequest, db: Session = Depends(get_db)):
    set_rls_context(db, is_system=True)
    token_h = hash_token(body.token.strip())
    ev = (
        db.query(EmailVerification)
        .filter(EmailVerification.token_hash == token_h)
        .with_for_update()
        .first()
    )
    now = datetime.now(UTC)
    if ev is None:
        raise HTTPException(status_code=400, detail="Invalid verification link")
    if ev.consumed_at is not None:
        raise HTTPException(status_code=400, detail="Verification link has already been used")
    if _as_utc(ev.expires_at) <= now:
        raise HTTPException(status_code=400, detail="Verification link has expired")

    if db.query(User).filter(User.email == ev.email).first() is not None:
        ev.consumed_at = now
        db.commit()
        raise HTTPException(status_code=409, detail="Account already exists for this email")

    aad = f"{ev.college_id}:{ev.email}:{ev.role_intent}".encode()
    raw_json = decrypt_bytes(
        base64.b64decode(ev.payload_ciphertext),
        ev.payload_nonce,
        get_email_payload_key(),
        aad=aad,
    )
    data = json.loads(raw_json.decode("utf-8"))

    # Explicitly forbid founder creation through email verification even if tampered.
    if data.get("role") not in ("student", "faculty_mgmt"):
        raise HTTPException(status_code=400, detail="Invalid registration role")

    # Enforce unique reg_number / employee_id per college before creating user.
    if data["role"] == "student":
        dup = (
            db.query(StudentProfile)
            .filter(
                StudentProfile.college_id == ev.college_id,
                StudentProfile.reg_number == data["reg_number"],
            )
            .first()
        )
        if dup is not None:
            raise HTTPException(
                status_code=409,
                detail="This registration number is already registered for your college.",
            )
    else:
        dup = (
            db.query(FacultyProfile)
            .filter(
                FacultyProfile.college_id == ev.college_id,
                FacultyProfile.employee_id == data["employee_id"],
            )
            .first()
        )
        if dup is not None:
            raise HTTPException(
                status_code=409,
                detail="This employee ID is already registered for your college.",
            )

    policy = (
        db.query(CollegeVerificationPolicy)
        .filter(CollegeVerificationPolicy.college_id == ev.college_id)
        .first()
    )
    require_id = True if policy is None else bool(policy.require_id_verification_self_reg)
    user = User(
        college_id=ev.college_id,
        email=ev.email,
        password_hash=data["password_hash"],
        role=data["role"],
        status="pending_id" if require_id else "active",
        name=data["name"],
        email_verified_at=now,
    )
    db.add(user)
    db.flush()

    if data["role"] == "student":
        db.add(
            StudentProfile(
                user_id=user.id,
                college_id=ev.college_id,
                reg_number=data["reg_number"],
                batch=data["batch"],
                grad_year=data["grad_year"],
                stream=data["stream"],
                stream_other_text=data.get("stream_other_text"),
                specialization=data.get("specialization"),
                class_section=data.get("class_section"),
            )
        )
    else:
        db.add(
            FacultyProfile(
                user_id=user.id,
                college_id=ev.college_id,
                title=data.get("title"),
                employee_id=data["employee_id"],
                kind=data["kind"],
                department=data["department"],
                designation=data["designation"],
                designation_other_text=data.get("designation_other_text"),
            )
        )

    ev.consumed_at = now
    write_audit(
        db,
        action="user.email_verified_created",
        entity_type="user",
        entity_id=user.id,
        actor_user_id=user.id,
        college_id=ev.college_id,
        metadata={"role": user.role},
    )
    tokens = _issue_session_tokens(db, user=user, device_label="email-verification")
    db.commit()
    return tokens


@router.post("/login", response_model=TokenResponse)
def login(request: Request, body: LoginRequest, db: Session = Depends(get_db)):
    enforce_rate_limit(request, "auth:login")
    set_rls_context(db, is_system=True)
    email = body.email.strip().lower()
    user = db.query(User).filter(User.email == email).first()
    if user is None or not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid email or password")

    if user.status == "pending_activation":
        raise HTTPException(
            status_code=403,
            detail="Account activation required. Use the single-use activation link sent to your college email.",
        )
    if user.status in ("disabled", "graduated"):
        raise HTTPException(
            status_code=403,
            detail=f"Account is {user.status}. Reason: {user.disabled_reason or 'Contact support.'}",
        )

    tokens = _issue_session_tokens(db, user=user, device_label=body.device_label)
    write_audit(
        db,
        action="auth.login",
        entity_type="user",
        entity_id=user.id,
        actor_user_id=user.id,
        college_id=user.college_id,
    )
    db.commit()
    return tokens


@router.post("/refresh", response_model=TokenResponse)
def refresh_session(body: RefreshRequest, db: Session = Depends(get_db)):
    set_rls_context(db, is_system=True)
    now = datetime.now(UTC)
    old_hash = hash_token(body.refresh_token.strip())
    session_row = (
        db.query(UserSession)
        .filter(UserSession.refresh_token_hash == old_hash)
        .with_for_update()
        .first()
    )
    if session_row is None or session_row.revoked_at is not None or _as_utc(session_row.expires_at) <= now:
        raise HTTPException(status_code=401, detail="Session expired or revoked")

    user = db.query(User).filter(User.id == session_row.user_id).first()
    if user is None or user.status in ("disabled", "graduated", "pending_activation"):
        session_row.revoked_at = now
        db.commit()
        raise HTTPException(status_code=403, detail="Account unavailable")

    # Rotate refresh token (old refresh token stops working immediately).
    settings = get_settings()
    new_raw_refresh = generate_opaque_token(32)
    session_row.refresh_token_hash = hash_token(new_raw_refresh)
    session_row.last_used_at = now
    session_row.expires_at = now + timedelta(days=settings.refresh_token_days)

    access_token, access_expires_at = create_access_token(
        user_id=user.id,
        session_id=session_row.id,
        role=user.role,
        college_id=user.college_id,
        status=user.status,
    )
    db.commit()
    return TokenResponse(
        access_token=access_token,
        refresh_token=new_raw_refresh,
        expires_at=access_expires_at,
        user=serialize_user(db, user),
    )


@router.post("/logout")
def logout(
    session_id: UUID = Depends(get_current_session_id),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    now = datetime.now(UTC)
    db.query(UserSession).filter(UserSession.id == session_id, UserSession.user_id == user.id).update(
        {"revoked_at": now}
    )
    write_audit(
        db,
        action="auth.logout",
        entity_type="session",
        entity_id=session_id,
        actor_user_id=user.id,
        college_id=user.college_id,
    )
    db.commit()
    return {"message": "Logged out"}


@router.get("/me", response_model=UserOut)
def get_me(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return serialize_user(db, user)


@router.post("/password-reset/request")
def request_password_reset(request: Request, body: PasswordResetRequest, db: Session = Depends(get_db)):
    enforce_rate_limit(request, "auth:pwreset", max_requests=10)
    settings = get_settings()
    set_rls_context(db, is_system=True)
    email = body.email.strip().lower()
    user = db.query(User).filter(User.email == email).first()

    # Always return generic message to avoid leaking account existence.
    if user is not None and user.status not in ("disabled", "graduated"):
        now = datetime.now(UTC)
        db.query(PasswordReset).filter(
            PasswordReset.user_id == user.id,
            PasswordReset.consumed_at.is_(None),
        ).update({"consumed_at": now})

        raw_token = generate_opaque_token(32)
        db.add(
            PasswordReset(
                user_id=user.id,
                token_hash=hash_token(raw_token),
                expires_at=now + timedelta(minutes=settings.password_reset_ttl_minutes),
            )
        )
        write_audit(
            db,
            action="auth.password_reset_requested",
            entity_type="user",
            entity_id=user.id,
            actor_user_id=user.id,
            college_id=user.college_id,
        )
        db.commit()

        reset_url, deep_link = _build_action_urls("reset-password", raw_token)
        body_lines = [
            "We received a request to reset your CampusLine password.",
            "",
            f"Open this single-use link to choose a new password (expires in {settings.password_reset_ttl_minutes} minutes):",
            reset_url,
        ]
        if deep_link and deep_link != reset_url:
            body_lines.extend(["", f"Or open directly in the CampusLine mobile app:\n{deep_link}"])
        body_lines.extend([
            "",
            "If the link does not open on your phone, paste this reset token in the Reset Password screen:",
            raw_token,
            "",
            "If you did not request a password reset, you can safely ignore this email.",
        ])
        try:
            send_email(
                to_email=user.email,
                subject="Reset your CampusLine password",
                body_text="\n".join(body_lines),
                action_url=reset_url,
            )
        except (OSError, smtplib.SMTPException, RuntimeError) as exc:
            # Never log SMTP credentials, email addresses, or reset tokens, and never leak delivery
            # errors differently for registered vs unregistered emails.
            logger.warning("Password reset email delivery failed (%s)", type(exc).__name__)

    return {"message": "If an account exists for that email, a reset link has been sent."}


@router.post("/password-reset/confirm")
def confirm_password_reset(body: PasswordResetConfirmRequest, db: Session = Depends(get_db)):
    set_rls_context(db, is_system=True)
    now = datetime.now(UTC)
    row = (
        db.query(PasswordReset)
        .filter(PasswordReset.token_hash == hash_token(body.token.strip()))
        .with_for_update()
        .first()
    )
    if row is None or row.consumed_at is not None or _as_utc(row.expires_at) <= now:
        raise HTTPException(status_code=400, detail="Invalid or expired password reset link")

    user = db.query(User).filter(User.id == row.user_id).first()
    if user is None or user.status in ("disabled", "graduated"):
        raise HTTPException(status_code=400, detail="Account unavailable")

    user.password_hash = hash_password(body.new_password)
    row.consumed_at = now
    # Revoke all active sessions after password reset for security.
    db.query(UserSession).filter(UserSession.user_id == user.id, UserSession.revoked_at.is_(None)).update(
        {"revoked_at": now}
    )
    write_audit(
        db,
        action="auth.password_reset_completed",
        entity_type="user",
        entity_id=user.id,
        actor_user_id=user.id,
        college_id=user.college_id,
    )
    db.commit()
    return {"message": "Password updated. All previous sessions have been revoked."}


class ActivateAccountRequest(BaseModel):
    token: str = Field(min_length=16, max_length=256)
    password: str = Field(min_length=8, max_length=128)


@router.post("/activate-account", response_model=TokenResponse)
def activate_account(request: Request, body: ActivateAccountRequest, db: Session = Depends(get_db)):
    """Activate a bulk-provisioned student account with a single-use token and user-chosen password."""
    enforce_rate_limit(request, "auth:activate", max_requests=20)
    set_rls_context(db, is_system=True)
    now = datetime.now(UTC)
    row = (
        db.query(AccountActivation)
        .filter(AccountActivation.token_hash == hash_token(body.token.strip()))
        .with_for_update()
        .first()
    )
    if row is None:
        raise HTTPException(status_code=400, detail="Invalid activation link.")
    if row.consumed_at is not None:
        raise HTTPException(status_code=400, detail="Activation link has already been used.")
    if _as_utc(row.expires_at) <= now:
        raise HTTPException(status_code=400, detail="Activation link has expired. Ask your college admin to resend it.")

    user = db.query(User).filter(User.id == row.user_id).with_for_update().first()
    if user is None or user.college_id != row.college_id:
        raise HTTPException(status_code=400, detail="Account not found.")
    if user.status != "pending_activation":
        raise HTTPException(status_code=409, detail=f"Account is already {user.status}.")

    policy = (
        db.query(CollegeVerificationPolicy)
        .filter(CollegeVerificationPolicy.college_id == user.college_id)
        .first()
    )
    require_id = True if policy is None else bool(policy.require_id_verification_bulk)
    user.password_hash = hash_password(body.password)
    user.email_verified_at = now
    user.status = "pending_id" if require_id else "active"
    row.consumed_at = now

    write_audit(
        db,
        action="user.account_activated",
        entity_type="user",
        entity_id=user.id,
        actor_user_id=user.id,
        college_id=user.college_id,
        metadata={"next_status": user.status},
    )
    tokens = _issue_session_tokens(db, user=user, device_label="bulk-activation")
    db.commit()
    return tokens
