"""Stage 3: events, bookmarks, teams, registrations, payments, webhooks, waitlists, sheets, QR, attendance.

Revision ID: 0005_stage3_events_payments_qr
Revises: 0004_stage2b_scoped_founder_rls
Create Date: 2026-12-26
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0005_stage3_events_payments_qr"
down_revision: str | None = "0004_stage2b_scoped_founder_rls"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

STAGE3_RLS_TABLES = [
    "events",
    "event_bookmarks",
    "event_teams",
    "event_team_members",
    "event_registrations",
    "payment_orders",
    "payment_webhook_events",
    "waitlist_offers",
    "registration_sheet_versions",
    "qr_tickets",
    "attendance_sessions",
    "attendance_records",
]


def upgrade() -> None:
    op.create_table(
        "events",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("club_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(180), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("category", sa.String(64), nullable=False, server_default="General"),
        sa.Column("venue", sa.String(200), nullable=False, server_default="TBD"),
        sa.Column("start_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("end_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("capacity", sa.Integer(), nullable=False, server_default="100"),
        sa.Column("price_paise", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("currency", sa.String(8), nullable=False, server_default="INR"),
        sa.Column("is_team_event", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("team_min_size", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("team_max_size", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("waitlist_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("od_eligible", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("refund_allowed", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("refund_cutoff_hours", sa.Integer(), nullable=False, server_default="24"),
        sa.Column("is_published", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("is_cancelled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("accent_color", sa.String(16), nullable=True),
        sa.Column("form_schema_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("college_id", "id", name="uq_events_college_id_id"),
        sa.CheckConstraint("capacity >= 1", name="ck_events_capacity_pos"),
        sa.CheckConstraint("price_paise >= 0", name="ck_events_price_nonneg"),
        sa.CheckConstraint("team_min_size >= 1 AND team_max_size >= team_min_size", name="ck_events_team_sizes"),
        sa.CheckConstraint("end_at > start_at", name="ck_events_time_order"),
        sa.ForeignKeyConstraint(["college_id", "club_id"], ["clubs.college_id", "clubs.id"], name="fk_events_college_club", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "created_by_user_id"], ["users.college_id", "users.id"], name="fk_events_college_creator", ondelete="RESTRICT"),
    )
    op.create_index("ix_events_college_id", "events", ["college_id"])
    op.create_index("ix_events_club_id", "events", ["club_id"])
    op.create_index("ix_events_college_start", "events", ["college_id", "start_at"])
    op.create_index("ix_events_club_start", "events", ["club_id", "start_at"])

    op.create_table(
        "event_bookmarks",
        sa.Column("event_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("user_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["college_id", "event_id"], ["events.college_id", "events.id"], name="fk_event_bookmarks_college_event", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "user_id"], ["users.college_id", "users.id"], name="fk_event_bookmarks_college_user", ondelete="CASCADE"),
    )
    op.create_index("ix_event_bookmarks_user_id", "event_bookmarks", ["user_id"])
    op.create_index("ix_event_bookmarks_college_id", "event_bookmarks", ["college_id"])

    op.create_table(
        "event_teams",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("leader_user_id", sa.Uuid(), nullable=False),
        sa.Column("invite_code", sa.String(24), nullable=False, unique=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("college_id", "id", name="uq_event_teams_college_id_id"),
        sa.UniqueConstraint("event_id", "name", name="uq_event_teams_event_name"),
        sa.ForeignKeyConstraint(["college_id", "event_id"], ["events.college_id", "events.id"], name="fk_event_teams_college_event", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "leader_user_id"], ["users.college_id", "users.id"], name="fk_event_teams_college_leader", ondelete="CASCADE"),
    )
    op.create_index("ix_event_teams_college_id", "event_teams", ["college_id"])
    op.create_index("ix_event_teams_event_id", "event_teams", ["event_id"])

    op.create_table(
        "event_team_members",
        sa.Column("team_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("user_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("joined_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("event_id", "user_id", name="uq_event_team_members_event_user"),
        sa.ForeignKeyConstraint(["college_id", "team_id"], ["event_teams.college_id", "event_teams.id"], name="fk_event_team_members_college_team", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "event_id"], ["events.college_id", "events.id"], name="fk_event_team_members_college_event", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "user_id"], ["users.college_id", "users.id"], name="fk_event_team_members_college_user", ondelete="CASCADE"),
    )
    op.create_index("ix_event_team_members_user_id", "event_team_members", ["user_id"])
    op.create_index("ix_event_team_members_event_id", "event_team_members", ["event_id"])
    op.create_index("ix_event_team_members_college_id", "event_team_members", ["college_id"])

    op.create_table(
        "event_registrations",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("team_id", sa.Uuid(), nullable=True),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("answers_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("sheet_notes", sa.Text(), nullable=True),
        sa.Column("reservation_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("amount_paise", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("od_marked", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("college_id", "id", name="uq_event_registrations_college_id_id"),
        sa.CheckConstraint(
            "status IN ('pending_payment', 'confirmed', 'waitlisted', 'waitlist_offered', 'cancelled', 'refunded', 'expired')",
            name="ck_event_registrations_status",
        ),
        sa.ForeignKeyConstraint(["college_id", "event_id"], ["events.college_id", "events.id"], name="fk_event_registrations_college_event", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "user_id"], ["users.college_id", "users.id"], name="fk_event_registrations_college_user", ondelete="CASCADE"),
    )
    op.create_index("ix_event_registrations_college_id", "event_registrations", ["college_id"])
    op.create_index("ix_event_registrations_event_id", "event_registrations", ["event_id"])
    op.create_index("ix_event_registrations_user_id", "event_registrations", ["user_id"])
    op.create_index("ix_event_registrations_team_id", "event_registrations", ["team_id"])
    op.create_index("ix_event_reg_event_status", "event_registrations", ["event_id", "status"])
    op.create_index(
        "uq_event_reg_active_user",
        "event_registrations",
        ["event_id", "user_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('pending_payment', 'confirmed', 'waitlisted', 'waitlist_offered')"),
    )

    op.create_table(
        "payment_orders",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("registration_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("provider", sa.String(24), nullable=False, server_default="razorpay_test"),
        sa.Column("provider_order_id", sa.String(120), nullable=False, unique=True),
        sa.Column("provider_payment_id", sa.String(120), nullable=True, unique=True),
        sa.Column("amount_paise", sa.Integer(), nullable=False),
        sa.Column("currency", sa.String(8), nullable=False, server_default="INR"),
        sa.Column("status", sa.String(20), nullable=False, server_default="created"),
        sa.Column("refund_id", sa.String(120), nullable=True),
        sa.Column("refunded_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("status IN ('created', 'paid', 'failed', 'refunded', 'expired')", name="ck_payment_orders_status"),
        sa.CheckConstraint("amount_paise >= 0", name="ck_payment_orders_amount_nonneg"),
        sa.ForeignKeyConstraint(["college_id", "registration_id"], ["event_registrations.college_id", "event_registrations.id"], name="fk_payment_orders_college_reg", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "user_id"], ["users.college_id", "users.id"], name="fk_payment_orders_college_user", ondelete="CASCADE"),
    )
    op.create_index("ix_payment_orders_college_id", "payment_orders", ["college_id"])
    op.create_index("ix_payment_orders_registration_id", "payment_orders", ["registration_id"])
    op.create_index("ix_payment_orders_user_id", "payment_orders", ["user_id"])

    op.create_table(
        "payment_webhook_events",
        sa.Column("event_key", sa.String(160), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("provider_event_type", sa.String(80), nullable=False),
        sa.Column("payload_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("processed_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_payment_webhook_events_college_id", "payment_webhook_events", ["college_id"])

    op.create_table(
        "waitlist_offers",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=False),
        sa.Column("registration_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False, server_default="offered"),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("responded_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("status IN ('offered', 'accepted', 'expired', 'cancelled')", name="ck_waitlist_offers_status"),
        sa.ForeignKeyConstraint(["college_id", "event_id"], ["events.college_id", "events.id"], name="fk_waitlist_offers_college_event", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "registration_id"], ["event_registrations.college_id", "event_registrations.id"], name="fk_waitlist_offers_college_reg", ondelete="CASCADE"),
    )
    op.create_index("ix_waitlist_offers_college_id", "waitlist_offers", ["college_id"])
    op.create_index("ix_waitlist_offers_event_id", "waitlist_offers", ["event_id"])
    op.create_index("ix_waitlist_offers_registration_id", "waitlist_offers", ["registration_id"])
    op.create_index(
        "uq_waitlist_offer_active_reg",
        "waitlist_offers",
        ["registration_id"],
        unique=True,
        postgresql_where=sa.text("status = 'offered'"),
    )

    op.create_table(
        "registration_sheet_versions",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=False),
        sa.Column("version_number", sa.Integer(), nullable=False),
        sa.Column("snapshot_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("note", sa.String(240), nullable=True),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("event_id", "version_number", name="uq_reg_sheet_version"),
        sa.ForeignKeyConstraint(["college_id", "event_id"], ["events.college_id", "events.id"], name="fk_reg_sheet_versions_college_event", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "created_by_user_id"], ["users.college_id", "users.id"], name="fk_reg_sheet_versions_college_creator", ondelete="RESTRICT"),
    )
    op.create_index("ix_registration_sheet_versions_college_id", "registration_sheet_versions", ["college_id"])
    op.create_index("ix_registration_sheet_versions_event_id", "registration_sheet_versions", ["event_id"])

    op.create_table(
        "qr_tickets",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=False),
        sa.Column("registration_id", sa.Uuid(), nullable=False, unique=True),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("qr_payload", sa.String(256), nullable=False, unique=True),
        sa.Column("is_revoked", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("issued_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["college_id", "event_id"], ["events.college_id", "events.id"], name="fk_qr_tickets_college_event", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "registration_id"], ["event_registrations.college_id", "event_registrations.id"], name="fk_qr_tickets_college_reg", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "user_id"], ["users.college_id", "users.id"], name="fk_qr_tickets_college_user", ondelete="CASCADE"),
    )
    op.create_index("ix_qr_tickets_college_id", "qr_tickets", ["college_id"])
    op.create_index("ix_qr_tickets_event_id", "qr_tickets", ["event_id"])
    op.create_index("ix_qr_tickets_user_id", "qr_tickets", ["user_id"])

    op.create_table(
        "attendance_sessions",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("is_open", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("college_id", "id", name="uq_attendance_sessions_college_id_id"),
        sa.ForeignKeyConstraint(["college_id", "event_id"], ["events.college_id", "events.id"], name="fk_attendance_sessions_college_event", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "created_by_user_id"], ["users.college_id", "users.id"], name="fk_attendance_sessions_college_creator", ondelete="RESTRICT"),
    )
    op.create_index("ix_attendance_sessions_college_id", "attendance_sessions", ["college_id"])
    op.create_index("ix_attendance_sessions_event_id", "attendance_sessions", ["event_id"])

    op.create_table(
        "attendance_records",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("session_id", sa.Uuid(), nullable=False),
        sa.Column("registration_id", sa.Uuid(), nullable=False),
        sa.Column("scanned_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("method", sa.String(16), nullable=False, server_default="qr"),
        sa.Column("scanned_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("session_id", "registration_id", name="uq_attendance_session_reg"),
        sa.ForeignKeyConstraint(["college_id", "session_id"], ["attendance_sessions.college_id", "attendance_sessions.id"], name="fk_attendance_records_college_session", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "registration_id"], ["event_registrations.college_id", "event_registrations.id"], name="fk_attendance_records_college_reg", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "scanned_by_user_id"], ["users.college_id", "users.id"], name="fk_attendance_records_college_scanner", ondelete="RESTRICT"),
    )
    op.create_index("ix_attendance_records_college_id", "attendance_records", ["college_id"])
    op.create_index("ix_attendance_records_session_id", "attendance_records", ["session_id"])
    op.create_index("ix_attendance_records_registration_id", "attendance_records", ["registration_id"])

    for table in STAGE3_RLS_TABLES:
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


def downgrade() -> None:
    for table in STAGE3_RLS_TABLES:
        op.execute(f"DROP POLICY IF EXISTS {table}_college_isolation ON {table};")
    for table in reversed(STAGE3_RLS_TABLES):
        op.drop_table(table)
