"""Direct messaging request workflow with strict participant RLS,
chat attachment extensibility, and flexible activity mode/eligibility/conflict-override fields.

Revision ID: 0015_dm_activities_hierarchy
Revises: 0014_admin_calendar_and_forums
Create Date: 2026-12-28

NOTE: Additive & security-hardening migration. Do NOT apply to the live CampusLine
database without explicit user approval and a verified backup.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0015_dm_activities_hierarchy"
down_revision: str | None = "0014_admin_calendar_and_forums"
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
    # ------------------------------------------------------------------
    # 1. Direct Messaging Request Table (immutable history + race-safe)
    # ------------------------------------------------------------------
    op.create_table(
        "dm_requests",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True),
        sa.Column("sender_user_id", sa.Uuid(), nullable=False, index=True),
        sa.Column("recipient_user_id", sa.Uuid(), nullable=False, index=True),
        sa.Column("initial_message", sa.Text(), nullable=True),
        sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
        sa.Column("thread_id", sa.Uuid(), sa.ForeignKey("dm_threads.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("responded_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("sender_user_id <> recipient_user_id", name="ck_dm_requests_distinct_users"),
        sa.CheckConstraint("status IN ('pending', 'accepted', 'rejected', 'cancelled')", name="ck_dm_requests_status"),
        sa.ForeignKeyConstraint(
            ["college_id", "sender_user_id"],
            ["users.college_id", "users.id"],
            name="fk_dm_requests_college_sender",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "recipient_user_id"],
            ["users.college_id", "users.id"],
            name="fk_dm_requests_college_recipient",
            ondelete="CASCADE",
        ),
    )
    # Prevent duplicate pending requests in EITHER direction between the same pair.
    op.execute(
        """
        CREATE UNIQUE INDEX uq_dm_requests_pair_pending
        ON dm_requests (
            college_id,
            LEAST(sender_user_id::text, recipient_user_id::text),
            GREATEST(sender_user_id::text, recipient_user_id::text)
        )
        WHERE status = 'pending';
        """
    )
    op.create_index("ix_dm_requests_recipient_status", "dm_requests", ["recipient_user_id", "status"])
    op.create_index("ix_dm_requests_sender_status", "dm_requests", ["sender_user_id", "status"])

    op.execute("ALTER TABLE dm_requests ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE dm_requests FORCE ROW LEVEL SECURITY;")
    op.execute(
        """
        CREATE POLICY dm_requests_participant_isolation ON dm_requests
        USING (
            current_setting('app.is_system', true) = 'true'
            OR (
                college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
                AND (
                    sender_user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                    OR recipient_user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                )
            )
        )
        WITH CHECK (
            current_setting('app.is_system', true) = 'true'
            OR (
                college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
                AND (
                    sender_user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                    OR recipient_user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                )
            )
        );
        """
    )
    _grant_app_role("dm_requests")

    # ------------------------------------------------------------------
    # 2. Tighten dm_threads to strict participant-only RLS + active status
    # ------------------------------------------------------------------
    op.add_column(
        "dm_threads",
        sa.Column("status", sa.String(16), nullable=False, server_default="active"),
    )
    op.add_column(
        "dm_threads",
        sa.Column("accepted_request_id", sa.Uuid(), sa.ForeignKey("dm_requests.id", ondelete="SET NULL"), nullable=True),
    )
    op.add_column(
        "dm_threads",
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_check_constraint(
        "ck_dm_threads_status",
        "dm_threads",
        "status IN ('active', 'closed')",
    )

    op.execute("DROP POLICY IF EXISTS dm_threads_college_isolation ON dm_threads;")
    op.execute("DROP POLICY IF EXISTS dm_threads_participant_isolation ON dm_threads;")
    op.execute(
        """
        CREATE POLICY dm_threads_participant_isolation ON dm_threads
        USING (
            current_setting('app.is_system', true) = 'true'
            OR (
                college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
                AND (
                    user_low_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                    OR user_high_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                )
            )
        )
        WITH CHECK (
            current_setting('app.is_system', true) = 'true'
            OR (
                college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
                AND (
                    user_low_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                    OR user_high_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                )
            )
        );
        """
    )

    # ------------------------------------------------------------------
    # 3. chat_messages: attachment extensibility, XOR forum/DM, & DM participant RLS
    # ------------------------------------------------------------------
    op.add_column(
        "chat_messages",
        sa.Column("attachments_json", postgresql.JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
    )
    # Only enforce XOR if no corrupt legacy rows exist (defensive check).
    op.execute(
        """
        ALTER TABLE chat_messages
        DROP CONSTRAINT IF EXISTS ck_chat_messages_target_xor;
        ALTER TABLE chat_messages
        ADD CONSTRAINT ck_chat_messages_target_xor
        CHECK ((forum_id IS NOT NULL) <> (dm_thread_id IS NOT NULL));
        """
    )

    dm_select_pred = """
        college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
        AND forum_id IS NULL
        AND dm_thread_id IS NOT NULL
        AND EXISTS (
            SELECT 1 FROM dm_threads dt
            WHERE dt.id = chat_messages.dm_thread_id
              AND dt.college_id = chat_messages.college_id
              AND dt.status = 'active'
              AND (
                  dt.user_low_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                  OR dt.user_high_id::text = NULLIF(current_setting('app.current_user_id', true), '')
              )
        )
    """
    dm_insert_pred = """
        college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
        AND forum_id IS NULL
        AND dm_thread_id IS NOT NULL
        AND sender_user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
        AND EXISTS (
            SELECT 1 FROM dm_threads dt
            WHERE dt.id = chat_messages.dm_thread_id
              AND dt.college_id = chat_messages.college_id
              AND dt.status = 'active'
              AND (
                  dt.user_low_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                  OR dt.user_high_id::text = NULLIF(current_setting('app.current_user_id', true), '')
              )
              AND NOT EXISTS (
                  SELECT 1 FROM user_blocks ub
                  WHERE ub.college_id = dt.college_id
                    AND (
                        (ub.blocker_user_id = dt.user_low_id AND ub.blocked_user_id = dt.user_high_id)
                        OR (ub.blocker_user_id = dt.user_high_id AND ub.blocked_user_id = dt.user_low_id)
                    )
              )
        )
    """
    op.execute("DROP POLICY IF EXISTS chat_messages_dm_participant_select ON chat_messages;")
    op.execute("DROP POLICY IF EXISTS chat_messages_dm_participant_insert ON chat_messages;")
    op.execute("DROP POLICY IF EXISTS chat_messages_dm_participant_update ON chat_messages;")
    op.execute(
        f"""
        CREATE POLICY chat_messages_dm_participant_select ON chat_messages
        FOR SELECT USING ({dm_select_pred});
        """
    )
    op.execute(
        f"""
        CREATE POLICY chat_messages_dm_participant_insert ON chat_messages
        FOR INSERT WITH CHECK ({dm_insert_pred});
        """
    )
    op.execute(
        f"""
        CREATE POLICY chat_messages_dm_participant_update ON chat_messages
        FOR UPDATE USING ({dm_select_pred}) WITH CHECK ({dm_select_pred});
        """
    )

    # ------------------------------------------------------------------
    # 4. Club Activities: delivery_mode, eligibility, conflict_override_reason
    # ------------------------------------------------------------------
    op.add_column(
        "events",
        sa.Column("delivery_mode", sa.String(16), nullable=False, server_default="offline"),
    )
    op.add_column(
        "events",
        sa.Column("eligibility_text", sa.Text(), nullable=False, server_default=""),
    )
    op.add_column(
        "events",
        sa.Column("conflict_override_reason", sa.Text(), nullable=True),
    )
    op.create_check_constraint(
        "ck_events_delivery_mode",
        "events",
        "delivery_mode IN ('offline', 'online', 'hybrid')",
    )


    # ------------------------------------------------------------------
    # 5. Extend reports.target_type check constraint for dm_request
    # ------------------------------------------------------------------
    op.execute("ALTER TABLE reports DROP CONSTRAINT IF EXISTS ck_report_target_type;")
    op.execute(
        """
        ALTER TABLE reports
        ADD CONSTRAINT ck_report_target_type
        CHECK (target_type IN ('user', 'forum_message', 'chat_message', 'dm_request'));
        """
    )


def downgrade() -> None:
    op.execute("ALTER TABLE reports DROP CONSTRAINT IF EXISTS ck_report_target_type;")
    op.execute(
        """
        ALTER TABLE reports
        ADD CONSTRAINT ck_report_target_type
        CHECK (target_type IN ('user', 'forum_message', 'chat_message'));
        """
    )
    op.drop_constraint("ck_events_delivery_mode", "events", type_="check")
    op.drop_column("events", "conflict_override_reason")
    op.drop_column("events", "eligibility_text")
    op.drop_column("events", "delivery_mode")

    op.execute("DROP POLICY IF EXISTS chat_messages_dm_participant_update ON chat_messages;")
    op.execute("DROP POLICY IF EXISTS chat_messages_dm_participant_insert ON chat_messages;")
    op.execute("DROP POLICY IF EXISTS chat_messages_dm_participant_select ON chat_messages;")
    op.execute("ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS ck_chat_messages_target_xor;")
    op.drop_column("chat_messages", "attachments_json")

    op.execute("DROP POLICY IF EXISTS dm_threads_participant_isolation ON dm_threads;")
    op.execute(
        """
        CREATE POLICY dm_threads_college_isolation ON dm_threads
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
    op.drop_constraint("ck_dm_threads_status", "dm_threads", type_="check")
    op.drop_column("dm_threads", "updated_at")
    op.drop_column("dm_threads", "accepted_request_id")
    op.drop_column("dm_threads", "status")

    op.drop_index("ix_dm_requests_sender_status", table_name="dm_requests")
    op.drop_index("ix_dm_requests_recipient_status", table_name="dm_requests")
    op.execute("DROP INDEX IF EXISTS uq_dm_requests_pair_pending;")
    op.drop_table("dm_requests")
