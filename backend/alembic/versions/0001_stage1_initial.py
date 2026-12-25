"""Stage 1 initial schema + PostgreSQL Row-Level Security (RLS) policies.

Revision ID: 0001_stage1_initial
Revises:
Create Date: 2026-12-25
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0001_stage1_initial"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


COLLEGE_RLS_TABLES = [
    "users",
    "student_profiles",
    "faculty_profiles",
    "email_verifications",
    "id_verifications",
    "id_file_access_logs",
    "reports",
    "notifications",
    "audit_logs",
]


def upgrade() -> None:
    # --- Colleges & domains ---
    op.create_table(
        "colleges",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("slug", sa.String(100), nullable=False, unique=True),
        sa.Column("timezone", sa.String(64), nullable=False, server_default="Asia/Kolkata"),
        sa.Column("city", sa.String(120), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )

    op.create_table(
        "college_domains",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False),
        sa.Column("domain", sa.String(255), nullable=False, unique=True),
        sa.Column("added_by_founder_id", sa.Uuid(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_college_domains_college_id", "college_domains", ["college_id"])

    # --- Users ---
    op.create_table(
        "users",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("email", sa.String(320), nullable=False, unique=True),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column("role", sa.String(20), nullable=False),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending_id"),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("avatar_file_id", sa.Uuid(), nullable=True),
        sa.Column("email_verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("disabled_reason", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("role IN ('student', 'faculty_mgmt', 'founder')", name="ck_users_role"),
        sa.CheckConstraint(
            "status IN ('pending_id', 'id_review', 'retake', 'rejected', 'active', 'disabled', 'graduated')",
            name="ck_users_status",
        ),
        sa.CheckConstraint(
            "(role = 'founder' AND college_id IS NULL) OR (role != 'founder' AND college_id IS NOT NULL)",
            name="ck_users_founder_college_null",
        ),
    )
    op.create_index("ix_users_college_id", "users", ["college_id"])
    op.create_index("ix_users_college_role_status", "users", ["college_id", "role", "status"])

    # --- Student & faculty profiles ---
    op.create_table(
        "student_profiles",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("reg_number", sa.String(64), nullable=False),
        sa.Column("batch", sa.String(32), nullable=False),
        sa.Column("grad_year", sa.Integer(), nullable=False),
        sa.Column("stream", sa.String(64), nullable=False),
        sa.Column("stream_other_text", sa.String(120), nullable=True),
        sa.Column("specialization", sa.String(120), nullable=True),
        sa.Column("class_section", sa.String(32), nullable=True),
        sa.UniqueConstraint("college_id", "reg_number", name="uq_student_college_reg_number"),
    )
    op.create_index("ix_student_profiles_college_id", "student_profiles", ["college_id"])
    op.create_index("ix_student_profiles_grad_year", "student_profiles", ["grad_year"])

    op.create_table(
        "faculty_profiles",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("title", sa.String(24), nullable=True),
        sa.Column("employee_id", sa.String(64), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("department", sa.String(120), nullable=False),
        sa.Column("designation", sa.String(64), nullable=False),
        sa.Column("designation_other_text", sa.String(120), nullable=True),
        sa.CheckConstraint("kind IN ('faculty', 'management')", name="ck_faculty_kind"),
        sa.UniqueConstraint("college_id", "employee_id", name="uq_faculty_college_employee_id"),
    )
    op.create_index("ix_faculty_profiles_college_id", "faculty_profiles", ["college_id"])

    # --- Email verifications, password resets, sessions ---
    op.create_table(
        "email_verifications",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False),
        sa.Column("email", sa.String(320), nullable=False),
        sa.Column("role_intent", sa.String(20), nullable=False),
        sa.Column("payload_ciphertext", sa.Text(), nullable=False),
        sa.Column("payload_nonce", sa.String(64), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("role_intent IN ('student', 'faculty_mgmt')", name="ck_ev_role_intent"),
    )
    op.create_index("ix_email_verifications_college_id", "email_verifications", ["college_id"])
    op.create_index("ix_email_verifications_email", "email_verifications", ["email"])

    op.create_table(
        "password_resets",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_password_resets_user_id", "password_resets", ["user_id"])

    op.create_table(
        "sessions",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("refresh_token_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("device_label", sa.String(160), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_sessions_user_id", "sessions", ["user_id"])

    # --- Encrypted files & ID verification ---
    op.create_table(
        "encrypted_files",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("owner_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("purpose", sa.String(32), nullable=False),
        sa.Column("storage_key", sa.String(255), nullable=False, unique=True),
        sa.Column("nonce_b64", sa.String(64), nullable=False),
        sa.Column("content_type", sa.String(80), nullable=False),
        sa.Column("byte_size", sa.Integer(), nullable=False),
        sa.Column("sha256_ciphertext", sa.String(64), nullable=False),
        sa.Column("is_private", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint(
            "purpose IN ('id_card', 'selfie', 'avatar', 'poster', 'chat_attachment')",
            name="ck_enc_file_purpose",
        ),
    )
    op.create_index("ix_encrypted_files_college_id", "encrypted_files", ["college_id"])
    op.create_index("ix_encrypted_files_owner_user_id", "encrypted_files", ["owner_user_id"])

    op.create_table(
        "id_verifications",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("id_card_file_id", sa.Uuid(), sa.ForeignKey("encrypted_files.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("selfie_file_id", sa.Uuid(), sa.ForeignKey("encrypted_files.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("capture_source", sa.String(16), nullable=False, server_default="camera"),
        sa.Column("liveness_prompt", sa.String(120), nullable=False),
        sa.Column("liveness_confirmed", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("blur_score", sa.Float(), nullable=True),
        sa.Column("glare_ratio", sa.Float(), nullable=True),
        sa.Column("crop_ok", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("ocr_text_excerpt", sa.Text(), nullable=True),
        sa.Column("face_match_score", sa.Float(), nullable=True),
        sa.Column("spoof_risk_score", sa.Float(), nullable=True),
        sa.Column("ai_gen_risk_score", sa.Float(), nullable=True),
        sa.Column("checks_summary_json", sa.JSON(), nullable=False, server_default=sa.text("'{}'::json")),
        sa.Column("auto_decision", sa.String(24), nullable=False, server_default="review"),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("reviewed_by_founder_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("review_reason", sa.Text(), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("capture_source = 'camera'", name="ck_idv_camera_only"),
        sa.CheckConstraint("auto_decision IN ('review', 'retake_recommended')", name="ck_idv_auto_decision"),
        sa.CheckConstraint("status IN ('pending', 'approved', 'rejected', 'retake')", name="ck_idv_status"),
    )
    op.create_index("ix_id_verifications_user_id", "id_verifications", ["user_id"])
    op.create_index("ix_id_verifications_college_id", "id_verifications", ["college_id"])
    op.create_index("ix_id_verifications_status", "id_verifications", ["status"])

    op.create_table(
        "id_file_access_logs",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("file_id", sa.Uuid(), sa.ForeignKey("encrypted_files.id", ondelete="CASCADE"), nullable=False),
        sa.Column("viewer_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("reason", sa.String(160), nullable=False),
        sa.Column("ip_address", sa.String(64), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_id_file_access_logs_college_id", "id_file_access_logs", ["college_id"])
    op.create_index("ix_id_file_access_logs_file_id", "id_file_access_logs", ["file_id"])
    op.create_index("ix_id_file_access_logs_viewer_user_id", "id_file_access_logs", ["viewer_user_id"])

    # --- Reports, notifications, audit logs, background jobs ---
    op.create_table(
        "reports",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("reporter_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("target_type", sa.String(24), nullable=False, server_default="user"),
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.Column("reason", sa.String(120), nullable=False),
        sa.Column("details", sa.Text(), nullable=True),
        sa.Column("reported_message_snapshot", sa.JSON(), nullable=True),
        sa.Column("status", sa.String(20), nullable=False, server_default="open"),
        sa.Column("handled_by_founder_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("resolution_note", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("target_type IN ('user', 'forum_message', 'chat_message')", name="ck_report_target_type"),
        sa.CheckConstraint("status IN ('open', 'reviewed', 'actioned', 'dismissed')", name="ck_report_status"),
    )
    op.create_index("ix_reports_college_id", "reports", ["college_id"])
    op.create_index("ix_reports_reporter_user_id", "reports", ["reporter_user_id"])
    op.create_index("ix_reports_target_id", "reports", ["target_id"])
    op.create_index("ix_reports_status", "reports", ["status"])

    op.create_table(
        "notifications",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="CASCADE"), nullable=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("category", sa.String(48), nullable=False),
        sa.Column("title", sa.String(160), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("data_json", sa.JSON(), nullable=False, server_default=sa.text("'{}'::json")),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_notifications_college_id", "notifications", ["college_id"])
    op.create_index("ix_notifications_user_id", "notifications", ["user_id"])

    op.create_table(
        "audit_logs",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="SET NULL"), nullable=True),
        sa.Column("actor_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("action", sa.String(80), nullable=False),
        sa.Column("entity_type", sa.String(64), nullable=False),
        sa.Column("entity_id", sa.String(80), nullable=True),
        sa.Column("metadata_json", sa.JSON(), nullable=False, server_default=sa.text("'{}'::json")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_audit_logs_college_id", "audit_logs", ["college_id"])
    op.create_index("ix_audit_logs_actor_user_id", "audit_logs", ["actor_user_id"])
    op.create_index("ix_audit_logs_action", "audit_logs", ["action"])

    op.create_table(
        "background_jobs",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("job_type", sa.String(64), nullable=False),
        sa.Column("dedup_key", sa.String(160), nullable=True, unique=True),
        sa.Column("payload_json", sa.JSON(), nullable=False, server_default=sa.text("'{}'::json")),
        sa.Column("run_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("locked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_background_jobs_job_type", "background_jobs", ["job_type"])
    op.create_index("ix_background_jobs_run_at", "background_jobs", ["run_at"])

    # --- PostgreSQL Row-Level Security (PG 16 & PG 18 compatible) ---
    for table in COLLEGE_RLS_TABLES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY;")
        op.execute(
            f"""
            CREATE POLICY {table}_college_isolation ON {table}
            USING (
                current_setting('app.is_founder', true) = 'true'
                OR current_setting('app.is_system', true) = 'true'
                OR college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
            )
            WITH CHECK (
                current_setting('app.is_founder', true) = 'true'
                OR current_setting('app.is_system', true) = 'true'
                OR college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
            );
            """
        )

    # Extra strict policy on encrypted_files: private ID/selfie rows are visible only to their owner,
    # founders (via audited endpoint), or system context.
    op.execute("ALTER TABLE encrypted_files ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE encrypted_files FORCE ROW LEVEL SECURITY;")
    op.execute(
        """
        CREATE POLICY encrypted_files_strict_access ON encrypted_files
        USING (
            current_setting('app.is_founder', true) = 'true'
            OR current_setting('app.is_system', true) = 'true'
            OR (
                college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
                AND (
                    NOT is_private
                    OR owner_user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                )
            )
        )
        WITH CHECK (
            current_setting('app.is_founder', true) = 'true'
            OR current_setting('app.is_system', true) = 'true'
            OR (
                college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
                AND owner_user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
            )
        );
        """
    )


def downgrade() -> None:
    op.execute("DROP POLICY IF EXISTS encrypted_files_strict_access ON encrypted_files;")
    for table in COLLEGE_RLS_TABLES:
        op.execute(f"DROP POLICY IF EXISTS {table}_college_isolation ON {table};")

    for table in [
        "background_jobs",
        "audit_logs",
        "notifications",
        "reports",
        "id_file_access_logs",
        "id_verifications",
        "encrypted_files",
        "sessions",
        "password_resets",
        "email_verifications",
        "faculty_profiles",
        "student_profiles",
        "users",
        "college_domains",
        "colleges",
    ]:
        op.drop_table(table)
