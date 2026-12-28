"""Stage 1 SQLAlchemy models: colleges, domains, accounts, verification, encryption, safety."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


def utcnow() -> datetime:
    return datetime.now(UTC)


class College(Base):
    __tablename__ = "colleges"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    slug: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    timezone: Mapped[str] = mapped_column(String(64), nullable=False, default="Asia/Kolkata")
    city: Mapped[str | None] = mapped_column(String(120))
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    verification_suspended: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    domains: Mapped[list[CollegeDomain]] = relationship(back_populates="college")


class CollegeDomain(Base):
    __tablename__ = "college_domains"
    __table_args__ = (
        CheckConstraint("allowed_role IN ('both', 'student', 'faculty', 'college_admin')", name="ck_college_domains_allowed_role"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False, index=True)
    domain: Mapped[str] = mapped_column(String(255), nullable=False, unique=True)
    allowed_role: Mapped[str] = mapped_column(String(20), nullable=False, default="both")
    added_by_founder_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    college: Mapped[College] = relationship(back_populates="domains")


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint("role IN ('founder', 'college_admin', 'faculty', 'student')", name="ck_users_role"),
        CheckConstraint(
            "status IN ('pending_activation', 'pending_id', 'id_review', 'retake', 'rejected', 'active', 'disabled', 'graduated')",
            name="ck_users_status",
        ),
        CheckConstraint(
            "(role = 'founder' AND college_id IS NULL) OR (role != 'founder' AND college_id IS NOT NULL)",
            name="ck_users_founder_college_null",
        ),
        Index("ix_users_college_role_status", "college_id", "role", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), index=True)
    email: Mapped[str] = mapped_column(String(320), nullable=False, unique=True)
    password_hash: Mapped[str] = mapped_column(Text, nullable=False)
    role: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending_id")
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    avatar_file_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    email_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    is_college_admin: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    disabled_reason: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )

    student_profile: Mapped[StudentProfile | None] = relationship(back_populates="user", uselist=False)
    faculty_profile: Mapped[FacultyProfile | None] = relationship(back_populates="user", uselist=False)


class StudentProfile(Base):
    __tablename__ = "student_profiles"
    __table_args__ = (
        UniqueConstraint("college_id", "reg_number", name="uq_student_college_reg_number"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    reg_number: Mapped[str] = mapped_column(String(64), nullable=False)
    batch: Mapped[str] = mapped_column(String(32), nullable=False)
    grad_year: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    stream: Mapped[str] = mapped_column(String(64), nullable=False)
    stream_other_text: Mapped[str | None] = mapped_column(String(120))
    specialization: Mapped[str | None] = mapped_column(String(120))
    class_section: Mapped[str | None] = mapped_column(String(32))

    user: Mapped[User] = relationship(back_populates="student_profile")


class FacultyProfile(Base):
    __tablename__ = "faculty_profiles"
    __table_args__ = (
        CheckConstraint("kind IN ('faculty', 'management')", name="ck_faculty_kind"),
        UniqueConstraint("college_id", "employee_id", name="uq_faculty_college_employee_id"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    title: Mapped[str | None] = mapped_column(String(24))
    employee_id: Mapped[str] = mapped_column(String(64), nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    department: Mapped[str] = mapped_column(String(120), nullable=False)
    designation: Mapped[str] = mapped_column(String(64), nullable=False)
    designation_other_text: Mapped[str | None] = mapped_column(String(120))

    user: Mapped[User] = relationship(back_populates="faculty_profile")


class EmailVerification(Base):
    __tablename__ = "email_verifications"
    __table_args__ = (
        CheckConstraint("role_intent IN ('student', 'faculty', 'college_admin')", name="ck_ev_role_intent"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False, index=True)
    email: Mapped[str] = mapped_column(String(320), nullable=False, index=True)
    role_intent: Mapped[str] = mapped_column(String(20), nullable=False)
    payload_ciphertext: Mapped[str] = mapped_column(Text, nullable=False)
    payload_nonce: Mapped[str] = mapped_column(String(64), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class PasswordReset(Base):
    __tablename__ = "password_resets"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class UserSession(Base):
    __tablename__ = "sessions"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    refresh_token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    device_label: Mapped[str | None] = mapped_column(String(160))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_used_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class EncryptedFile(Base):
    __tablename__ = "encrypted_files"
    __table_args__ = (
        CheckConstraint(
            "purpose IN ('id_card', 'selfie', 'avatar', 'poster', 'chat_attachment')",
            name="ck_enc_file_purpose",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    owner_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    purpose: Mapped[str] = mapped_column(String(32), nullable=False)
    storage_key: Mapped[str] = mapped_column(String(255), nullable=False, unique=True)
    nonce_b64: Mapped[str] = mapped_column(String(64), nullable=False)
    content_type: Mapped[str] = mapped_column(String(80), nullable=False)
    byte_size: Mapped[int] = mapped_column(Integer, nullable=False)
    sha256_ciphertext: Mapped[str] = mapped_column(String(64), nullable=False)
    is_private: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class IDVerification(Base):
    __tablename__ = "id_verifications"
    __table_args__ = (
        CheckConstraint("capture_source = 'camera'", name="ck_idv_camera_only"),
        CheckConstraint("auto_decision IN ('review', 'retake_recommended')", name="ck_idv_auto_decision"),
        CheckConstraint("status IN ('pending', 'approved', 'rejected', 'retake')", name="ck_idv_status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    id_card_file_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("encrypted_files.id", ondelete="RESTRICT"), nullable=False)
    selfie_file_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("encrypted_files.id", ondelete="RESTRICT"), nullable=True)
    capture_source: Mapped[str] = mapped_column(String(16), nullable=False, default="camera")
    liveness_prompt: Mapped[str] = mapped_column(String(120), nullable=False)
    liveness_confirmed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    # Automated heuristic/ML check metrics (advisory ONLY — conservative thresholds)
    blur_score: Mapped[float | None] = mapped_column(Float)
    glare_ratio: Mapped[float | None] = mapped_column(Float)
    crop_ok: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    ocr_text_excerpt: Mapped[str | None] = mapped_column(Text)
    face_match_score: Mapped[float | None] = mapped_column(Float)
    spoof_risk_score: Mapped[float | None] = mapped_column(Float)
    ai_gen_risk_score: Mapped[float | None] = mapped_column(Float)
    checks_summary_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)

    auto_decision: Mapped[str] = mapped_column(String(24), nullable=False, default="review")
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending", index=True)
    reviewed_by_founder_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    review_reason: Mapped[str | None] = mapped_column(Text)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class IDFileAccessLog(Base):
    __tablename__ = "id_file_access_logs"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    file_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("encrypted_files.id", ondelete="CASCADE"), nullable=False, index=True)
    viewer_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False, index=True)
    reason: Mapped[str] = mapped_column(String(160), nullable=False)
    ip_address: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class Report(Base):
    __tablename__ = "reports"
    __table_args__ = (
        CheckConstraint("target_type IN ('user', 'forum_message', 'chat_message', 'dm_request')", name="ck_report_target_type"),
        CheckConstraint("status IN ('open', 'reviewed', 'actioned', 'dismissed')", name="ck_report_status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    reporter_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    target_type: Mapped[str] = mapped_column(String(24), nullable=False, default="user")
    target_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    reason: Mapped[str] = mapped_column(String(120), nullable=False)
    details: Mapped[str | None] = mapped_column(Text)
    reported_message_snapshot: Mapped[dict | None] = mapped_column(JSON)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="open", index=True)
    handled_by_founder_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    resolution_note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Notification(Base):
    __tablename__ = "notifications"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("colleges.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    category: Mapped[str] = mapped_column(String(48), nullable=False)
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    data_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("colleges.id", ondelete="SET NULL"), index=True)
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    action: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    entity_type: Mapped[str] = mapped_column(String(64), nullable=False)
    entity_id: Mapped[str | None] = mapped_column(String(80))
    metadata_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class BackgroundJob(Base):
    __tablename__ = "background_jobs"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    job_type: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    dedup_key: Mapped[str | None] = mapped_column(String(160), unique=True)
    payload_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    run_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, index=True)
    locked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_error: Mapped[str | None] = mapped_column(Text)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class CollegeAdminAppointment(Base):
    """Explicit primary & additional College Administrator organisational appointments."""

    __tablename__ = "college_admin_appointments"
    __table_args__ = (
        CheckConstraint(
            "position IN ('primary_college_admin', 'additional_college_admin')",
            name="ck_college_admin_appt_position",
        ),
        CheckConstraint(
            "status IN ('pending', 'active', 'declined', 'revoked')",
            name="ck_college_admin_appt_status",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    position: Mapped[str] = mapped_column(String(32), nullable=False)
    permissions_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    appointed_by_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    revoked_by_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    reason: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CollegeAdminRequest(Base):
    __tablename__ = "college_admin_requests"
    __table_args__ = (
        CheckConstraint("status IN ('pending', 'approved', 'rejected')", name="ck_college_admin_req_status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False, default="")
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending", index=True)
    reviewed_by_founder_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    review_note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CollegeVerificationPolicy(Base):
    __tablename__ = "college_verification_policies"

    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="CASCADE"), primary_key=True)
    student_reg_regex: Mapped[str | None] = mapped_column(String(200))
    faculty_emp_regex: Mapped[str | None] = mapped_column(String(200))
    student_id_prefix: Mapped[str | None] = mapped_column(String(40))
    faculty_id_prefix: Mapped[str | None] = mapped_column(String(40))
    eligible_grad_year_min: Mapped[int | None] = mapped_column(Integer)
    eligible_grad_year_max: Mapped[int | None] = mapped_column(Integer)
    require_id_verification_self_reg: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    require_id_verification_bulk: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    auto_approve_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    updated_by_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class AccountActivation(Base):
    __tablename__ = "account_activations"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class BulkImportBatch(Base):
    __tablename__ = "bulk_import_batches"
    __table_args__ = (
        CheckConstraint("file_format IN ('csv', 'xlsx')", name="ck_bulk_import_file_format"),
        CheckConstraint("status IN ('previewed', 'committed', 'failed')", name="ck_bulk_import_status"),
        UniqueConstraint("college_id", "id", name="uq_bulk_import_batches_college_id_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False, index=True)
    uploaded_by_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    file_format: Mapped[str] = mapped_column(String(10), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="previewed", index=True)
    total_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    valid_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    invalid_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    provisioned_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    committed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class BulkImportRow(Base):
    __tablename__ = "bulk_import_rows"
    __table_args__ = (
        CheckConstraint(
            "status IN ('valid', 'invalid', 'provisioned', 'skipped_duplicate', 'email_failed')",
            name="ck_bulk_import_row_status",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    batch_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("bulk_import_batches.id", ondelete="CASCADE"), nullable=False, index=True)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False, index=True)
    row_number: Mapped[int] = mapped_column(Integer, nullable=False)
    email: Mapped[str] = mapped_column(String(320), nullable=False, default="")
    reg_number: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    name: Mapped[str] = mapped_column(String(160), nullable=False, default="")
    batch: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    grad_year: Mapped[int | None] = mapped_column(Integer)
    stream: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    specialization: Mapped[str | None] = mapped_column(String(120))
    class_section: Mapped[str | None] = mapped_column(String(32))
    is_valid: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    errors_json: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    provisioned_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    activation_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="invalid")


class InstitutionApplication(Base):
    """Public institution & initial primary college administrator onboarding application."""

    __tablename__ = "institution_applications"
    __table_args__ = (
        CheckConstraint("status IN ('pending', 'approved', 'rejected')", name="ck_inst_app_status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    institution_name: Mapped[str] = mapped_column(String(200), nullable=False)
    college_slug: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    city: Mapped[str] = mapped_column(String(120), nullable=False)
    state_region: Mapped[str | None] = mapped_column(String(120))
    country: Mapped[str] = mapped_column(String(120), nullable=False, default="India")
    timezone: Mapped[str] = mapped_column(String(64), nullable=False, default="Asia/Kolkata")
    website_url: Mapped[str | None] = mapped_column(String(255))
    official_domains_json: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    student_email_format: Mapped[str | None] = mapped_column(String(200))
    faculty_email_format: Mapped[str | None] = mapped_column(String(200))
    student_reg_regex: Mapped[str | None] = mapped_column(String(200))
    student_id_prefix: Mapped[str | None] = mapped_column(String(40))
    faculty_emp_regex: Mapped[str | None] = mapped_column(String(200))
    faculty_id_prefix: Mapped[str | None] = mapped_column(String(40))
    departments_json: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    designations_json: Mapped[list] = mapped_column(JSON, nullable=False, default=list)

    applicant_title: Mapped[str | None] = mapped_column(String(24))
    applicant_name: Mapped[str] = mapped_column(String(160), nullable=False)
    applicant_email: Mapped[str] = mapped_column(String(320), nullable=False, index=True)
    applicant_password_hash: Mapped[str] = mapped_column(Text, nullable=False)
    applicant_employee_id: Mapped[str] = mapped_column(String(64), nullable=False)
    applicant_department: Mapped[str] = mapped_column(String(120), nullable=False)
    applicant_designation: Mapped[str] = mapped_column(String(64), nullable=False)
    applicant_designation_other_text: Mapped[str | None] = mapped_column(String(120))
    applicant_phone: Mapped[str | None] = mapped_column(String(40))
    applicant_note: Mapped[str | None] = mapped_column(Text)

    status_token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending", index=True)
    existing_college_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("colleges.id", ondelete="SET NULL"))
    approved_college_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("colleges.id", ondelete="SET NULL"))
    approved_admin_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    reviewed_by_founder_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    review_note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class InstitutionOnboardingDocument(Base):
    """AES-256-GCM encrypted supporting document attached to an institution onboarding application."""

    __tablename__ = "institution_onboarding_documents"
    __table_args__ = (
        CheckConstraint(
            "doc_kind IN ('authorization_letter', 'accreditation', 'institutional_id', 'domain_proof', 'other')",
            name="ck_inst_doc_kind",
        ),
        CheckConstraint(
            "content_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')",
            name="ck_inst_doc_content_type",
        ),
        CheckConstraint("byte_size > 0 AND byte_size <= 10485760", name="ck_inst_doc_byte_size"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    application_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("institution_applications.id", ondelete="CASCADE"), nullable=False, index=True
    )
    doc_kind: Mapped[str] = mapped_column(String(40), nullable=False, default="authorization_letter")
    original_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    storage_key: Mapped[str] = mapped_column(String(255), nullable=False, unique=True)
    nonce_b64: Mapped[str] = mapped_column(String(64), nullable=False)
    content_type: Mapped[str] = mapped_column(String(100), nullable=False)
    byte_size: Mapped[int] = mapped_column(Integer, nullable=False)
    sha256_ciphertext: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
