"""Stage 5 additive schema: event metadata, fest payment fields, read cursors, push tokens, coordinators, rejections.

Revision ID: 0008_platform_completeness
Revises: 0007_notification_preferences
Create Date: 2026-12-26
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0008_platform_completeness"
down_revision: str | None = "0007_notification_preferences"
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
            OR college_id::text = NULLIF(current_setting('app.college_id', true), '')
        )
        WITH CHECK (
            current_setting('app.is_system', true) = 'true'
            OR college_id::text = NULLIF(current_setting('app.college_id', true), '')
        );
        """
    )


def _enable_owner_rls(table: str) -> None:
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY;")
    op.execute(
        f"""
        CREATE POLICY {table}_owner_or_system ON {table}
        USING (
            current_setting('app.is_system', true) = 'true'
            OR user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
        )
        WITH CHECK (
            current_setting('app.is_system', true) = 'true'
            OR user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
        );
        """
    )


def upgrade() -> None:
    # 1. Event metadata extensions
    op.add_column("events", sa.Column("poster_file_id", sa.Uuid(), sa.ForeignKey("encrypted_files.id", ondelete="SET NULL"), nullable=True))
    op.add_column("events", sa.Column("tags_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")))
    op.add_column("events", sa.Column("external_reg_url", sa.String(length=500), nullable=True))
    op.add_column("events", sa.Column("reg_open_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("events", sa.Column("reg_close_at", sa.DateTime(timezone=True), nullable=True))

    # 2. Profile internships & teammate team size
    op.add_column("extended_profiles", sa.Column("internships_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")))
    op.add_column("teammate_posts", sa.Column("max_team_size", sa.Integer(), nullable=True))

    # 3. Fest per-club limit & paid fest pass purchase tracking
    op.add_column("fests", sa.Column("max_sub_events_per_club", sa.Integer(), nullable=True))
    op.add_column("fest_pass_purchases", sa.Column("status", sa.String(length=24), nullable=False, server_default="confirmed"))
    op.add_column("fest_pass_purchases", sa.Column("amount_paise", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("fest_pass_purchases", sa.Column("provider", sa.String(length=24), nullable=False, server_default="free"))
    op.add_column("fest_pass_purchases", sa.Column("provider_order_id", sa.String(length=120), nullable=True))
    op.add_column("fest_pass_purchases", sa.Column("provider_payment_id", sa.String(length=120), nullable=True))
    op.add_column("fest_pass_purchases", sa.Column("refund_id", sa.String(length=120), nullable=True))
    op.add_column("fest_pass_purchases", sa.Column("reservation_expires_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("fest_pass_purchases", sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("fest_pass_purchases", sa.Column("refunded_at", sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint(
        "ck_fest_pass_purchases_status",
        "fest_pass_purchases",
        "status IN ('pending_payment', 'confirmed', 'cancelled', 'refunded', 'expired')",
    )
    op.create_unique_constraint("uq_fest_pass_purchases_order_id", "fest_pass_purchases", ["provider_order_id"])
    op.create_unique_constraint("uq_fest_pass_purchases_payment_id", "fest_pass_purchases", ["provider_payment_id"])

    # 4. Attendance scan rejection log
    op.create_table(
        "attendance_rejections",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("event_id", sa.Uuid(), sa.ForeignKey("events.id", ondelete="CASCADE"), nullable=False),
        sa.Column("session_id", sa.Uuid(), sa.ForeignKey("attendance_sessions.id", ondelete="CASCADE"), nullable=True),
        sa.Column("scanned_by_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("reason", sa.String(length=200), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_attendance_rejections_event", "attendance_rejections", ["event_id"])
    op.create_index("ix_attendance_rejections_college", "attendance_rejections", ["college_id"])
    _enable_college_rls("attendance_rejections")

    # 5. Fest coordinators delegation
    op.create_table(
        "fest_coordinators",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("fest_id", sa.Uuid(), sa.ForeignKey("fests.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("appointed_by_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("fest_id", "user_id", name="uq_fest_coordinators_fest_user"),
    )
    op.create_index("ix_fest_coordinators_college", "fest_coordinators", ["college_id"])
    op.create_index("ix_fest_coordinators_fest", "fest_coordinators", ["fest_id"])
    _enable_college_rls("fest_coordinators")

    # 6. Per-user chat read cursors (accurate unread counts for forums & DMs)
    op.create_table(
        "chat_read_cursors",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, nullable=False),
        sa.Column("scope_type", sa.String(length=12), primary_key=True, nullable=False),
        sa.Column("scope_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("last_read_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("scope_type IN ('forum', 'dm')", name="ck_chat_read_cursors_scope"),
    )
    op.create_index("ix_chat_read_cursors_college", "chat_read_cursors", ["college_id"])
    _enable_owner_rls("chat_read_cursors")

    # 7. Expo push notification device tokens
    op.create_table(
        "push_tokens",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("token", sa.String(length=255), nullable=False, unique=True),
        sa.Column("platform", sa.String(length=16), nullable=False, server_default="android"),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("platform IN ('android', 'ios', 'web')", name="ck_push_tokens_platform"),
    )
    op.create_index("ix_push_tokens_user_active", "push_tokens", ["user_id", "is_active"])
    _enable_owner_rls("push_tokens")


def downgrade() -> None:
    op.execute("DROP POLICY IF EXISTS push_tokens_owner_or_system ON push_tokens;")
    op.drop_table("push_tokens")

    op.execute("DROP POLICY IF EXISTS chat_read_cursors_owner_or_system ON chat_read_cursors;")
    op.drop_table("chat_read_cursors")

    op.execute("DROP POLICY IF EXISTS fest_coordinators_college_isolation ON fest_coordinators;")
    op.drop_table("fest_coordinators")

    op.execute("DROP POLICY IF EXISTS attendance_rejections_college_isolation ON attendance_rejections;")
    op.drop_table("attendance_rejections")

    op.drop_constraint("uq_fest_pass_purchases_payment_id", "fest_pass_purchases", type_="unique")
    op.drop_constraint("uq_fest_pass_purchases_order_id", "fest_pass_purchases", type_="unique")
    op.drop_constraint("ck_fest_pass_purchases_status", "fest_pass_purchases", type_="check")
    for col in (
        "refunded_at",
        "paid_at",
        "reservation_expires_at",
        "refund_id",
        "provider_payment_id",
        "provider_order_id",
        "provider",
        "amount_paise",
        "status",
    ):
        op.drop_column("fest_pass_purchases", col)

    op.drop_column("fests", "max_sub_events_per_club")
    op.drop_column("teammate_posts", "max_team_size")
    op.drop_column("extended_profiles", "internships_json")

    for col in ("reg_close_at", "reg_open_at", "external_reg_url", "tags_json", "poster_file_id"):
        op.drop_column("events", col)
