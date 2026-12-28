"""College Administrator general-purpose calendar, unique Open Club Forum constraint,
and RESTRICTIVE RLS blocking faculty/college_admin from Open Club Forums.

Revision ID: 0014_admin_calendar_and_forums
Revises: 0013_institution_onboarding
Create Date: 2026-12-27

NOTE: Additive migration only. Do NOT apply to the live CampusLine database
without explicit user approval.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0014_admin_calendar_and_forums"
down_revision: str | None = "0013_institution_onboarding"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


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
    # 1. General-purpose College Administrator calendar entries (distinct from published events/fests)
    op.create_table(
        "admin_calendar_entries",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("owner_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("location", sa.String(200), nullable=True),
        sa.Column("category", sa.String(48), nullable=False, server_default="general"),
        sa.Column("start_at", sa.DateTime(timezone=True), nullable=False, index=True),
        sa.Column("end_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("end_at >= start_at", name="ck_admin_cal_time_order"),
    )
    op.execute("ALTER TABLE admin_calendar_entries ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE admin_calendar_entries FORCE ROW LEVEL SECURITY;")
    op.execute(
        """
        CREATE POLICY admin_calendar_entries_owner_isolation ON admin_calendar_entries
        USING (
            current_setting('app.is_system', true) = 'true'
            OR (
                college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
                AND owner_user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                AND current_setting('app.current_user_role', true) = 'college_admin'
            )
        )
        WITH CHECK (
            current_setting('app.is_system', true) = 'true'
            OR (
                college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
                AND owner_user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                AND current_setting('app.current_user_role', true) = 'college_admin'
            )
        );
        """
    )
    _grant_app_role("admin_calendar_entries")

    # 2. Enforce at most ONE Open Club Forum (forum_type='general', visibility='public') per club
    op.create_index(
        "uq_one_open_club_forum_per_club",
        "forums",
        ["club_id"],
        unique=True,
        postgresql_where=sa.text("club_id IS NOT NULL AND forum_type = 'general' AND visibility = 'public'"),
    )

    # 3. RESTRICTIVE RLS policies preventing faculty & college_admin from discovering/reading/posting in Open Club Forums
    op.execute("DROP POLICY IF EXISTS forums_hide_open_from_staff ON forums;")
    op.execute(
        """
        CREATE POLICY forums_hide_open_from_staff ON forums AS RESTRICTIVE
        FOR ALL
        USING (
            current_setting('app.is_system', true) = 'true'
            OR NOT (forum_type = 'general' AND visibility = 'public')
            OR COALESCE(current_setting('app.current_user_role', true), '') NOT IN ('faculty', 'college_admin')
        )
        WITH CHECK (
            current_setting('app.is_system', true) = 'true'
            OR NOT (forum_type = 'general' AND visibility = 'public')
            OR COALESCE(current_setting('app.current_user_role', true), '') NOT IN ('faculty', 'college_admin')
        );
        """
    )

    op.execute("DROP POLICY IF EXISTS chat_messages_block_open_for_staff ON chat_messages;")
    op.execute(
        """
        CREATE POLICY chat_messages_block_open_for_staff ON chat_messages AS RESTRICTIVE
        FOR ALL
        USING (
            current_setting('app.is_system', true) = 'true'
            OR COALESCE(current_setting('app.current_user_role', true), '') NOT IN ('faculty', 'college_admin')
            OR NOT EXISTS (
                SELECT 1 FROM forums f
                WHERE f.id = chat_messages.forum_id
                  AND f.college_id = chat_messages.college_id
                  AND f.forum_type = 'general'
                  AND f.visibility = 'public'
            )
        )
        WITH CHECK (
            current_setting('app.is_system', true) = 'true'
            OR COALESCE(current_setting('app.current_user_role', true), '') NOT IN ('faculty', 'college_admin')
            OR NOT EXISTS (
                SELECT 1 FROM forums f
                WHERE f.id = chat_messages.forum_id
                  AND f.college_id = chat_messages.college_id
                  AND f.forum_type = 'general'
                  AND f.visibility = 'public'
            )
        );
        """
    )


def downgrade() -> None:
    op.execute("DROP POLICY IF EXISTS chat_messages_block_open_for_staff ON chat_messages;")
    op.execute("DROP POLICY IF EXISTS forums_hide_open_from_staff ON forums;")
    op.drop_index("uq_one_open_club_forum_per_club", table_name="forums")
    op.drop_table("admin_calendar_entries")
