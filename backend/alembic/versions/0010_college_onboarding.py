"""College onboarding: role-scoped domains, verification requirements, account activations,
and CSV/Excel bulk student import tables with ENABLE + FORCE RLS.

Revision ID: 0010_college_onboarding
Revises: 0009_founder_faculty_workflows
Create Date: 2026-12-27
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0010_college_onboarding"
down_revision: str | None = "0009_founder_faculty_workflows"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _enable_college_rls(table: str) -> None:
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY;")
    op.execute(
        f"""
        CREATE POLICY {table}_college_isolation ON {table}
        USING (
            current_setting('app.is_system', true) = 'true'
            OR college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
        )
        WITH CHECK (
            current_setting('app.is_system', true) = 'true'
            OR college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
        );
        """
    )


def upgrade() -> None:
    # 1. Role-scoped college email domains (student / faculty_mgmt / both)
    op.add_column(
        "college_domains",
        sa.Column("allowed_role", sa.String(length=20), nullable=False, server_default="both"),
    )
    op.create_check_constraint(
        "ck_college_domains_allowed_role",
        "college_domains",
        "allowed_role IN ('both', 'student', 'faculty_mgmt')",
    )

    # 2. College verification requirement toggles (BOTH default to true for maximum safety)
    op.add_column(
        "college_verification_policies",
        sa.Column(
            "require_id_verification_self_reg",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("true"),
        ),
    )
    op.add_column(
        "college_verification_policies",
        sa.Column(
            "require_id_verification_bulk",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("true"),
        ),
    )

    # 3. Allow pending_activation user status for bulk-provisioned students
    op.drop_constraint("ck_users_status", "users", type_="check")
    op.create_check_constraint(
        "ck_users_status",
        "users",
        "status IN ('pending_activation', 'pending_id', 'id_review', 'retake', 'rejected', 'active', 'disabled', 'graduated')",
    )

    # 4. Single-use account activation tokens (strictly college-isolated RLS)
    op.create_table(
        "account_activations",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False, unique=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_by_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_account_activations_college_user",
            ondelete="CASCADE",
        ),
    )
    op.create_index("ix_account_activations_college_id", "account_activations", ["college_id"])
    op.create_index("ix_account_activations_user_id", "account_activations", ["user_id"])
    _enable_college_rls("account_activations")

    # 5. Bulk import batch history
    op.create_table(
        "bulk_import_batches",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False),
        sa.Column("uploaded_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("filename", sa.String(length=255), nullable=False),
        sa.Column("file_format", sa.String(length=10), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False, server_default="previewed"),
        sa.Column("total_rows", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("valid_rows", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("invalid_rows", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("provisioned_rows", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("committed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("file_format IN ('csv', 'xlsx')", name="ck_bulk_import_file_format"),
        sa.CheckConstraint("status IN ('previewed', 'committed', 'failed')", name="ck_bulk_import_status"),
        sa.UniqueConstraint("college_id", "id", name="uq_bulk_import_batches_college_id_id"),
        sa.ForeignKeyConstraint(
            ["college_id", "uploaded_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_bulk_import_batches_college_uploader",
            ondelete="RESTRICT",
        ),
    )
    op.create_index("ix_bulk_import_batches_college_id", "bulk_import_batches", ["college_id"])
    op.create_index("ix_bulk_import_batches_status", "bulk_import_batches", ["status"])
    _enable_college_rls("bulk_import_batches")

    # 6. Bulk import rows (preview + audit trail + error report source)
    op.create_table(
        "bulk_import_rows",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("batch_id", sa.Uuid(), nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False),
        sa.Column("row_number", sa.Integer(), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False, server_default=""),
        sa.Column("reg_number", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("name", sa.String(length=160), nullable=False, server_default=""),
        sa.Column("batch", sa.String(length=32), nullable=False, server_default=""),
        sa.Column("grad_year", sa.Integer(), nullable=True),
        sa.Column("stream", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("specialization", sa.String(length=120), nullable=True),
        sa.Column("class_section", sa.String(length=32), nullable=True),
        sa.Column("is_valid", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("errors_json", sa.JSON(), nullable=False, server_default=sa.text("'[]'::json")),
        sa.Column("provisioned_user_id", sa.Uuid(), nullable=True),
        sa.Column("activation_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.String(length=24), nullable=False, server_default="invalid"),
        sa.CheckConstraint(
            "status IN ('valid', 'invalid', 'provisioned', 'skipped_duplicate', 'email_failed')",
            name="ck_bulk_import_row_status",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "batch_id"],
            ["bulk_import_batches.college_id", "bulk_import_batches.id"],
            name="fk_bulk_import_rows_college_batch",
            ondelete="CASCADE",
        ),
    )
    op.execute(
        "ALTER TABLE bulk_import_rows ADD CONSTRAINT fk_bulk_import_rows_college_user "
        "FOREIGN KEY (college_id, provisioned_user_id) REFERENCES users (college_id, id) "
        "ON DELETE SET NULL (provisioned_user_id);"
    )
    op.create_index("ix_bulk_import_rows_batch_id", "bulk_import_rows", ["batch_id"])
    op.create_index("ix_bulk_import_rows_college_id", "bulk_import_rows", ["college_id"])
    _enable_college_rls("bulk_import_rows")


def downgrade() -> None:
    conn = op.get_bind()
    pending_count = conn.execute(
        sa.text("SELECT count(*) FROM users WHERE status = 'pending_activation';")
    ).scalar() or 0
    if pending_count > 0:
        raise RuntimeError(
            f"Refusing downgrade 0010->0009: {pending_count} pending_activation user(s) exist. "
            "Activate or handle them explicitly before downgrading."
        )

    for tbl in ("bulk_import_rows", "bulk_import_batches", "account_activations"):
        op.execute(f"DROP POLICY IF EXISTS {tbl}_college_isolation ON {tbl};")
        op.drop_table(tbl)

    op.drop_constraint("ck_users_status", "users", type_="check")
    op.create_check_constraint(
        "ck_users_status",
        "users",
        "status IN ('pending_id', 'id_review', 'retake', 'rejected', 'active', 'disabled', 'graduated')",
    )

    op.drop_column("college_verification_policies", "require_id_verification_bulk")
    op.drop_column("college_verification_policies", "require_id_verification_self_reg")
    op.drop_constraint("ck_college_domains_allowed_role", "college_domains", type_="check")
    op.drop_column("college_domains", "allowed_role")
