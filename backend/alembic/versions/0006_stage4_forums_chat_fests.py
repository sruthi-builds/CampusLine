"""Stage 4: forums, invites, real-time chat, DMs, blocks, profiles, teammates, and fests.

Revision ID: 0006_stage4_forums_chat_fests
Revises: 0005_stage3_events_payments_qr
Create Date: 2026-12-26
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0006_stage4_forums_chat_fests"
down_revision: str | None = "0005_stage3_events_payments_qr"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

STAGE4_RLS_TABLES = [
    "forums",
    "forum_members",
    "forum_invites",
    "chat_messages",
    "dm_threads",
    "user_blocks",
    "extended_profiles",
    "teammate_posts",
    "teammate_requests",
    "fests",
    "fest_sub_events",
    "fest_passes",
    "fest_pass_purchases",
]


def upgrade() -> None:
    op.create_table(
        "forums",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("club_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("visibility", sa.String(24), nullable=False, server_default="public"),
        sa.Column("posting_policy", sa.String(20), nullable=False, server_default="everyone"),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("college_id", "id", name="uq_forums_college_id_id"),
        sa.CheckConstraint("visibility IN ('public', 'private_visible', 'private_hidden')", name="ck_forums_visibility"),
        sa.CheckConstraint("posting_policy IN ('everyone', 'admins_only')", name="ck_forums_posting"),
        sa.ForeignKeyConstraint(["college_id", "club_id"], ["clubs.college_id", "clubs.id"], name="fk_forums_college_club", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "created_by_user_id"], ["users.college_id", "users.id"], name="fk_forums_college_creator", ondelete="RESTRICT"),
    )
    op.create_index("ix_forums_college_id", "forums", ["college_id"])
    op.create_index("ix_forums_club_id", "forums", ["club_id"])

    op.create_table(
        "forum_members",
        sa.Column("forum_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("user_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("role", sa.String(16), nullable=False, server_default="member"),
        sa.Column("joined_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("role IN ('admin', 'member')", name="ck_forum_members_role"),
        sa.ForeignKeyConstraint(["college_id", "forum_id"], ["forums.college_id", "forums.id"], name="fk_forum_members_college_forum", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "user_id"], ["users.college_id", "users.id"], name="fk_forum_members_college_user", ondelete="CASCADE"),
    )
    op.create_index("ix_forum_members_user_id", "forum_members", ["user_id"])
    op.create_index("ix_forum_members_college_id", "forum_members", ["college_id"])

    op.create_table(
        "forum_invites",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("forum_id", sa.Uuid(), nullable=False),
        sa.Column("code", sa.String(32), nullable=False, unique=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("is_revoked", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["college_id", "forum_id"], ["forums.college_id", "forums.id"], name="fk_forum_invites_college_forum", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "created_by_user_id"], ["users.college_id", "users.id"], name="fk_forum_invites_college_creator", ondelete="RESTRICT"),
    )
    op.create_index("ix_forum_invites_college_id", "forum_invites", ["college_id"])
    op.create_index("ix_forum_invites_forum_id", "forum_invites", ["forum_id"])

    op.create_table(
        "chat_messages",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("forum_id", sa.Uuid(), nullable=True),
        sa.Column("dm_thread_id", sa.Uuid(), nullable=True),
        sa.Column("sender_user_id", sa.Uuid(), nullable=False),
        sa.Column("client_msg_id", sa.String(80), nullable=True),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("sender_user_id", "client_msg_id", name="uq_chat_msg_client_dedup"),
        sa.ForeignKeyConstraint(["college_id", "sender_user_id"], ["users.college_id", "users.id"], name="fk_chat_messages_college_sender", ondelete="CASCADE"),
    )
    op.create_index("ix_chat_messages_college_id", "chat_messages", ["college_id"])
    op.create_index("ix_chat_messages_forum_id", "chat_messages", ["forum_id"])
    op.create_index("ix_chat_messages_dm_thread_id", "chat_messages", ["dm_thread_id"])
    op.create_index("ix_chat_messages_forum_time", "chat_messages", ["forum_id", "created_at"])
    op.create_index("ix_chat_messages_dm_time", "chat_messages", ["dm_thread_id", "created_at"])

    op.create_table(
        "dm_threads",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("user_low_id", sa.Uuid(), nullable=False),
        sa.Column("user_high_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("college_id", "user_low_id", "user_high_id", name="uq_dm_threads_pair"),
        sa.CheckConstraint("user_low_id < user_high_id", name="ck_dm_threads_ordered"),
        sa.ForeignKeyConstraint(["college_id", "user_low_id"], ["users.college_id", "users.id"], name="fk_dm_threads_college_low", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "user_high_id"], ["users.college_id", "users.id"], name="fk_dm_threads_college_high", ondelete="CASCADE"),
    )
    op.create_index("ix_dm_threads_college_id", "dm_threads", ["college_id"])

    op.create_table(
        "user_blocks",
        sa.Column("blocker_user_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("blocked_user_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("blocker_user_id <> blocked_user_id", name="ck_user_blocks_distinct"),
        sa.ForeignKeyConstraint(["college_id", "blocker_user_id"], ["users.college_id", "users.id"], name="fk_user_blocks_college_blocker", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "blocked_user_id"], ["users.college_id", "users.id"], name="fk_user_blocks_college_blocked", ondelete="CASCADE"),
    )
    op.create_index("ix_user_blocks_blocked_user_id", "user_blocks", ["blocked_user_id"])
    op.create_index("ix_user_blocks_college_id", "user_blocks", ["college_id"])

    op.create_table(
        "extended_profiles",
        sa.Column("user_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("headline", sa.String(160), nullable=False, server_default=""),
        sa.Column("bio", sa.Text(), nullable=False, server_default=""),
        sa.Column("skills_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("certifications_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("experience_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["college_id", "user_id"], ["users.college_id", "users.id"], name="fk_ext_profiles_college_user", ondelete="CASCADE"),
    )
    op.create_index("ix_extended_profiles_college_id", "extended_profiles", ["college_id"])

    op.create_table(
        "teammate_posts",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=True),
        sa.Column("title", sa.String(140), nullable=False),
        sa.Column("looking_for", sa.String(240), nullable=False),
        sa.Column("skills_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("is_open", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("college_id", "id", name="uq_teammate_posts_college_id_id"),
        sa.ForeignKeyConstraint(["college_id", "user_id"], ["users.college_id", "users.id"], name="fk_teammate_posts_college_user", ondelete="CASCADE"),
    )
    op.create_index("ix_teammate_posts_college_id", "teammate_posts", ["college_id"])
    op.create_index("ix_teammate_posts_user_id", "teammate_posts", ["user_id"])
    op.create_index("ix_teammate_posts_event_id", "teammate_posts", ["event_id"])

    op.create_table(
        "teammate_requests",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("post_id", sa.Uuid(), nullable=False),
        sa.Column("requester_user_id", sa.Uuid(), nullable=False),
        sa.Column("note", sa.String(300), nullable=False, server_default=""),
        sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("status IN ('pending', 'accepted', 'declined')", name="ck_teammate_req_status"),
        sa.UniqueConstraint("post_id", "requester_user_id", name="uq_teammate_req_post_user"),
        sa.ForeignKeyConstraint(["college_id", "post_id"], ["teammate_posts.college_id", "teammate_posts.id"], name="fk_teammate_req_college_post", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "requester_user_id"], ["users.college_id", "users.id"], name="fk_teammate_req_college_user", ondelete="CASCADE"),
    )
    op.create_index("ix_teammate_requests_college_id", "teammate_requests", ["college_id"])
    op.create_index("ix_teammate_requests_post_id", "teammate_requests", ["post_id"])

    op.create_table(
        "fests",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("start_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("end_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("od_per_day", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("college_id", "id", name="uq_fests_college_id_id"),
        sa.CheckConstraint("end_at > start_at", name="ck_fests_time_order"),
        sa.ForeignKeyConstraint(["college_id", "created_by_user_id"], ["users.college_id", "users.id"], name="fk_fests_college_creator", ondelete="RESTRICT"),
    )
    op.create_index("ix_fests_college_id", "fests", ["college_id"])

    op.create_table(
        "fest_sub_events",
        sa.Column("fest_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("event_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("tier", sa.String(32), nullable=False, server_default="standard"),
        sa.ForeignKeyConstraint(["college_id", "fest_id"], ["fests.college_id", "fests.id"], name="fk_fest_sub_events_college_fest", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "event_id"], ["events.college_id", "events.id"], name="fk_fest_sub_events_college_event", ondelete="CASCADE"),
    )
    op.create_index("ix_fest_sub_events_college_id", "fest_sub_events", ["college_id"])

    op.create_table(
        "fest_passes",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("fest_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("pass_type", sa.String(16), nullable=False, server_default="common"),
        sa.Column("tier", sa.String(32), nullable=True),
        sa.Column("max_choices", sa.Integer(), nullable=True),
        sa.Column("price_paise", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("capacity", sa.Integer(), nullable=False, server_default="200"),
        sa.UniqueConstraint("college_id", "id", name="uq_fest_passes_college_id_id"),
        sa.CheckConstraint("pass_type IN ('common', 'tier', 'choose_n')", name="ck_fest_passes_type"),
        sa.CheckConstraint("capacity >= 1", name="ck_fest_passes_cap"),
        sa.CheckConstraint("price_paise >= 0", name="ck_fest_passes_price"),
        sa.ForeignKeyConstraint(["college_id", "fest_id"], ["fests.college_id", "fests.id"], name="fk_fest_passes_college_fest", ondelete="CASCADE"),
    )
    op.create_index("ix_fest_passes_college_id", "fest_passes", ["college_id"])
    op.create_index("ix_fest_passes_fest_id", "fest_passes", ["fest_id"])

    op.create_table(
        "fest_pass_purchases",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("pass_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("selected_event_ids_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("pass_id", "user_id", name="uq_fest_pass_user"),
        sa.ForeignKeyConstraint(["college_id", "pass_id"], ["fest_passes.college_id", "fest_passes.id"], name="fk_fest_pass_purchases_college_pass", ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["college_id", "user_id"], ["users.college_id", "users.id"], name="fk_fest_pass_purchases_college_user", ondelete="CASCADE"),
    )
    op.create_index("ix_fest_pass_purchases_college_id", "fest_pass_purchases", ["college_id"])
    op.create_index("ix_fest_pass_purchases_pass_id", "fest_pass_purchases", ["pass_id"])
    op.create_index("ix_fest_pass_purchases_user_id", "fest_pass_purchases", ["user_id"])

    for table in STAGE4_RLS_TABLES:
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
    for table in STAGE4_RLS_TABLES:
        op.execute(f"DROP POLICY IF EXISTS {table}_college_isolation ON {table};")
    for table in reversed(STAGE4_RLS_TABLES):
        op.drop_table(table)
