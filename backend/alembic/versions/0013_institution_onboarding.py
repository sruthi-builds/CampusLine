"""Public Institution & Initial College Administrator Onboarding tables with strict RLS.

Revision ID: 0013_institution_onboarding
Revises: 0012_org_hierarchy_forums
Create Date: 2026-12-27

NOTE: Additive migration only. Do NOT apply to the live CampusLine database
without explicit user approval.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0013_institution_onboarding"
down_revision: str | None = "0012_org_hierarchy_forums"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _enable_founder_system_rls(table: str) -> None:
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY;")
    op.execute(
        f"""
        CREATE POLICY {table}_founder_system_only ON {table}
        USING (
            current_setting('app.is_system', true) = 'true'
            OR current_setting('app.is_founder', true) = 'true'
        )
        WITH CHECK (
            current_setting('app.is_system', true) = 'true'
            OR current_setting('app.is_founder', true) = 'true'
        );
        """
    )


def _grant_app_role(table: str) -> None:
    op.execute(
        f"""
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'campusline_app') THEN
                GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE {table} TO campusline_app;
            END IF;
        END;
        $$;
        """
    )


def upgrade() -> None:
    op.create_table(
        "institution_applications",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("institution_name", sa.String(200), nullable=False),
        sa.Column("college_slug", sa.String(100), nullable=False, index=True),
        sa.Column("city", sa.String(120), nullable=False),
        sa.Column("state_region", sa.String(120), nullable=True),
        sa.Column("country", sa.String(120), nullable=False, server_default="India"),
        sa.Column("timezone", sa.String(64), nullable=False, server_default="Asia/Kolkata"),
        sa.Column("website_url", sa.String(255), nullable=True),
        sa.Column("official_domains_json", postgresql.JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("student_email_format", sa.String(200), nullable=True),
        sa.Column("faculty_email_format", sa.String(200), nullable=True),
        sa.Column("student_reg_regex", sa.String(200), nullable=True),
        sa.Column("student_id_prefix", sa.String(40), nullable=True),
        sa.Column("faculty_emp_regex", sa.String(200), nullable=True),
        sa.Column("faculty_id_prefix", sa.String(40), nullable=True),
        sa.Column("departments_json", postgresql.JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("designations_json", postgresql.JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
        # Initial Primary College Administrator applicant details (account is NOT created until founder approval)
        sa.Column("applicant_title", sa.String(24), nullable=True),
        sa.Column("applicant_name", sa.String(160), nullable=False),
        sa.Column("applicant_email", sa.String(320), nullable=False, index=True),
        sa.Column("applicant_password_hash", sa.Text(), nullable=False),
        sa.Column("applicant_employee_id", sa.String(64), nullable=False),
        sa.Column("applicant_department", sa.String(120), nullable=False),
        sa.Column("applicant_designation", sa.String(64), nullable=False),
        sa.Column("applicant_designation_other_text", sa.String(120), nullable=True),
        sa.Column("applicant_phone", sa.String(40), nullable=True),
        sa.Column("applicant_note", sa.Text(), nullable=True),
        # High-entropy status token (SHA-256 hash only) for unauthenticated status lookup & document upload
        sa.Column("status_token_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending", index=True),
        sa.Column("existing_college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="SET NULL"), nullable=True),
        sa.Column("approved_college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="SET NULL"), nullable=True),
        sa.Column("approved_admin_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("reviewed_by_founder_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("review_note", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'rejected')",
            name="ck_inst_app_status",
        ),
        sa.CheckConstraint(
            "jsonb_typeof(official_domains_json) = 'array'",
            name="ck_inst_app_domains_arr",
        ),
        sa.CheckConstraint(
            "jsonb_typeof(departments_json) = 'array'",
            name="ck_inst_app_depts_arr",
        ),
        sa.CheckConstraint(
            "jsonb_typeof(designations_json) = 'array'",
            name="ck_inst_app_desigs_arr",
        ),
    )
    op.create_index(
        "uq_inst_app_pending_slug",
        "institution_applications",
        ["college_slug"],
        unique=True,
        postgresql_where=sa.text("status = 'pending'"),
    )
    op.create_index(
        "uq_inst_app_pending_email",
        "institution_applications",
        ["applicant_email"],
        unique=True,
        postgresql_where=sa.text("status = 'pending'"),
    )
    _enable_founder_system_rls("institution_applications")
    _grant_app_role("institution_applications")

    op.create_table(
        "institution_onboarding_documents",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "application_id",
            sa.Uuid(),
            sa.ForeignKey("institution_applications.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("doc_kind", sa.String(40), nullable=False, server_default="authorization_letter"),
        sa.Column("original_filename", sa.String(255), nullable=False),
        sa.Column("storage_key", sa.String(255), nullable=False, unique=True),
        sa.Column("nonce_b64", sa.String(64), nullable=False),
        sa.Column("content_type", sa.String(100), nullable=False),
        sa.Column("byte_size", sa.Integer(), nullable=False),
        sa.Column("sha256_ciphertext", sa.String(64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint(
            "doc_kind IN ('authorization_letter', 'accreditation', 'institutional_id', 'domain_proof', 'other')",
            name="ck_inst_doc_kind",
        ),
        sa.CheckConstraint(
            "content_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')",
            name="ck_inst_doc_content_type",
        ),
        sa.CheckConstraint(
            "byte_size > 0 AND byte_size <= 10485760",
            name="ck_inst_doc_byte_size",
        ),
    )
    _enable_founder_system_rls("institution_onboarding_documents")
    _grant_app_role("institution_onboarding_documents")


def downgrade() -> None:
    op.drop_table("institution_onboarding_documents")
    op.drop_index("uq_inst_app_pending_email", table_name="institution_applications")
    op.drop_index("uq_inst_app_pending_slug", table_name="institution_applications")
    op.drop_table("institution_applications")
