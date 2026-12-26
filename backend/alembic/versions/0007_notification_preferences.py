"""Add notification_preferences table with FORCE RLS.

Revision ID: 0007_notification_preferences
Revises: 0006_stage4_forums_chat_fests
Create Date: 2026-12-26
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0007_notification_preferences"
down_revision: str | None = "0006_stage4_forums_chat_fests"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "notification_preferences",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("in_app_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("email_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("event_reminders_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("club_updates_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("forum_mentions_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_notification_preferences_college_id", "notification_preferences", ["college_id"])
    op.execute("ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE notification_preferences FORCE ROW LEVEL SECURITY;")
    op.execute(
        """
        CREATE POLICY notification_preferences_owner_or_system ON notification_preferences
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


def downgrade() -> None:
    op.execute("DROP POLICY IF EXISTS notification_preferences_owner_or_system ON notification_preferences;")
    op.drop_table("notification_preferences")
