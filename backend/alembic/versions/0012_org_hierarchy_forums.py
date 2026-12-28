"""Hierarchical authority, 4-role account model, verticals, nested sub-events,
recipient-specific forum invitations, explicit Open Club Forum moderators,
and strict membership-enforcing PostgreSQL RLS on chat_messages.

Revision ID: 0012_org_hierarchy_forums
Revises: 0011_student_id_only
Create Date: 2026-12-27

NOTE: Do NOT apply to the live CampusLine database without explicit user approval.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0012_org_hierarchy_forums"
down_revision: str | None = "0011_student_id_only"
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
    # 1. Create college_admin_appointments BEFORE migrating users.role / users.is_college_admin
    op.create_table(
        "college_admin_appointments",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True),
        sa.Column("user_id", sa.Uuid(), nullable=False, index=True),
        sa.Column("position", sa.String(32), nullable=False),
        sa.Column("permissions_json", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
        sa.Column("appointed_by_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("revoked_by_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("responded_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_caa_college_user",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "position IN ('primary_college_admin', 'additional_college_admin')",
            name="ck_college_admin_appt_position",
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'active', 'declined', 'revoked')",
            name="ck_college_admin_appt_status",
        ),
        sa.CheckConstraint(
            "jsonb_typeof(permissions_json) = 'object'",
            name="ck_college_admin_appt_perms_obj",
        ),
    )
    op.create_index(
        "uq_active_primary_college_admin",
        "college_admin_appointments",
        ["college_id"],
        unique=True,
        postgresql_where=sa.text("position = 'primary_college_admin' AND status = 'active'"),
    )
    _enable_college_rls("college_admin_appointments")
    _grant_app_role("college_admin_appointments")

    # 2. Migrate primary roles strictly to ('founder', 'college_admin', 'faculty', 'student')
    op.execute("ALTER TABLE users DROP CONSTRAINT IF EXISTS ck_users_role;")
    op.execute(
        """
        UPDATE users
        SET role = CASE
            WHEN role = 'faculty_mgmt' AND is_college_admin = true THEN 'college_admin'
            WHEN role = 'faculty_mgmt' THEN 'faculty'
            ELSE role
        END
        WHERE role = 'faculty_mgmt';
        """
    )
    op.execute(
        """
        INSERT INTO college_admin_appointments (
            id, college_id, user_id, position, permissions_json, status, created_at, responded_at
        )
        SELECT
            gen_random_uuid(),
            college_id,
            id,
            CASE
                WHEN ROW_NUMBER() OVER (PARTITION BY college_id ORDER BY created_at ASC, id ASC) = 1
                THEN 'primary_college_admin'
                ELSE 'additional_college_admin'
            END,
            '{}'::jsonb,
            'active',
            now(),
            now()
        FROM users
        WHERE role = 'college_admin' AND college_id IS NOT NULL;
        """
    )
    op.execute(
        """
        ALTER TABLE users
        ADD CONSTRAINT ck_users_role
        CHECK (role IN ('founder', 'college_admin', 'faculty', 'student'));
        """
    )

    # 3. Expand club_roles and club_role_invitations for full organisational hierarchy
    op.execute("ALTER TABLE club_roles DROP CONSTRAINT IF EXISTS ck_club_roles_role;")
    op.execute("UPDATE club_roles SET role = 'faculty_advisor' WHERE role = 'advisor';")
    op.execute("UPDATE club_roles SET role = 'club_head' WHERE role = 'student_coordinator';")
    op.execute(
        """
        ALTER TABLE club_roles
        ADD CONSTRAINT ck_club_roles_role
        CHECK (role IN (
            'faculty_coordinator',
            'faculty_advisor',
            'club_head',
            'senior_core',
            'junior_core',
            'custom',
            'member'
        ));
        """
    )
    op.execute("ALTER TABLE club_roles DROP CONSTRAINT IF EXISTS ck_club_roles_permissions_empty_allowlist;")
    op.execute("ALTER TABLE club_roles DROP CONSTRAINT IF EXISTS ck_club_roles_permissions_empty;")
    op.execute(
        """
        ALTER TABLE club_roles
        ADD CONSTRAINT ck_club_roles_perms_obj
        CHECK (jsonb_typeof(permissions_json) = 'object');
        """
    )

    op.execute("ALTER TABLE club_role_invitations DROP CONSTRAINT IF EXISTS ck_club_role_inv_role;")
    op.execute("UPDATE club_role_invitations SET role = 'faculty_advisor' WHERE role = 'advisor';")
    op.execute("UPDATE club_role_invitations SET role = 'club_head' WHERE role = 'student_coordinator';")
    op.execute(
        """
        ALTER TABLE club_role_invitations
        ADD CONSTRAINT ck_club_role_inv_role
        CHECK (role IN (
            'faculty_coordinator',
            'faculty_advisor',
            'club_head',
            'senior_core',
            'junior_core',
            'custom'
        ));
        """
    )
    op.add_column(
        "club_role_invitations",
        sa.Column("permissions_json", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
    )

    # 4. Update college_domains allowed_role constraint to match new primary roles
    op.execute("ALTER TABLE college_domains DROP CONSTRAINT IF EXISTS ck_college_domains_allowed_role;")
    op.execute("UPDATE college_domains SET allowed_role = 'faculty' WHERE allowed_role = 'faculty_mgmt';")
    op.execute(
        """
        ALTER TABLE college_domains
        ADD CONSTRAINT ck_college_domains_allowed_role
        CHECK (allowed_role IN ('both', 'student', 'faculty', 'college_admin'));
        """
    )

    # 5. Update email_verifications role_intent constraint
    op.execute("ALTER TABLE email_verifications DROP CONSTRAINT IF EXISTS ck_ev_role_intent;")
    op.execute("UPDATE email_verifications SET role_intent = 'faculty' WHERE role_intent = 'faculty_mgmt';")
    op.execute(
        """
        ALTER TABLE email_verifications
        ADD CONSTRAINT ck_ev_role_intent
        CHECK (role_intent IN ('student', 'faculty', 'college_admin'));
        """
    )

    # 6. Flexible verticals & delegated vertical positions
    op.add_column(
        "club_teams",
        sa.Column("parent_vertical_id", sa.Uuid(), sa.ForeignKey("club_teams.id", ondelete="SET NULL"), nullable=True),
    )
    op.add_column(
        "club_team_members",
        sa.Column("position", sa.String(64), nullable=False, server_default="vertical_member"),
    )
    op.add_column(
        "club_team_members",
        sa.Column("permissions_json", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
    )

    # 7. Nested sub-events (unlimited practical nesting under main events/fests)
    op.add_column(
        "events",
        sa.Column("parent_event_id", sa.Uuid(), sa.ForeignKey("events.id", ondelete="SET NULL"), nullable=True, index=True),
    )

    # 8. Explicit, revocable, audited moderation table for Open Club Forums
    op.create_table(
        "forum_moderators",
        sa.Column("forum_id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), primary_key=True),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True),
        sa.Column("granted_by_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("granted_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_by_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.ForeignKeyConstraint(
            ["college_id", "forum_id"],
            ["forums.college_id", "forums.id"],
            name="fk_forum_mod_college_forum",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_forum_mod_college_user",
            ondelete="CASCADE",
        ),
    )
    _enable_college_rls("forum_moderators")
    _grant_app_role("forum_moderators")

    # 9. Recipient-specific restricted forum invitations
    op.add_column(
        "forum_invites",
        sa.Column("target_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True),
    )
    op.add_column(
        "forum_invites",
        sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
    )
    op.add_column(
        "forum_invites",
        sa.Column("club_id", sa.Uuid(), sa.ForeignKey("clubs.id", ondelete="CASCADE"), nullable=True),
    )
    op.add_column(
        "forum_invites",
        sa.Column("vertical_id", sa.Uuid(), sa.ForeignKey("club_teams.id", ondelete="CASCADE"), nullable=True),
    )
    op.add_column(
        "forum_invites",
        sa.Column("responded_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_check_constraint(
        "ck_forum_invites_status",
        "forum_invites",
        "status IN ('pending', 'accepted', 'declined', 'revoked')",
    )

    # 10. Expand forum_type to explicitly include club_members alongside existing types
    op.execute("ALTER TABLE forums DROP CONSTRAINT IF EXISTS ck_forums_forum_type;")
    op.execute(
        """
        ALTER TABLE forums
        ADD CONSTRAINT ck_forums_forum_type
        CHECK (forum_type IN (
            'general',
            'club_members',
            'faculty_coordinators',
            'student_coordinators',
            'organizing',
            'team',
            'college_faculty'
        ));
        """
    )

    # 11. Replace permissive chat_messages_college_isolation policy so OR-semantics CANNOT bypass membership RLS!
    op.execute("DROP POLICY IF EXISTS chat_messages_college_isolation ON chat_messages;")
    op.execute("DROP POLICY IF EXISTS chat_messages_forum_member_select ON chat_messages;")
    op.execute("DROP POLICY IF EXISTS chat_messages_forum_member_insert ON chat_messages;")
    op.execute("DROP POLICY IF EXISTS chat_messages_forum_member_update ON chat_messages;")
    op.execute("DROP POLICY IF EXISTS chat_messages_forum_member_delete ON chat_messages;")

    membership_pred = """
        current_setting('app.is_system', true) = 'true'
        OR (
            college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
            AND forum_id IS NOT NULL
            AND (
                EXISTS (
                    SELECT 1 FROM forum_members fm
                    WHERE fm.forum_id = chat_messages.forum_id
                      AND fm.college_id = chat_messages.college_id
                      AND fm.user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                )
                OR EXISTS (
                    SELECT 1 FROM forum_moderators fmod
                    WHERE fmod.forum_id = chat_messages.forum_id
                      AND fmod.college_id = chat_messages.college_id
                      AND fmod.user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                      AND fmod.revoked_at IS NULL
                )
            )
        )
    """
    op.execute(
        f"""
        CREATE POLICY chat_messages_forum_member_select ON chat_messages
        FOR SELECT USING ({membership_pred});
        """
    )
    op.execute(
        f"""
        CREATE POLICY chat_messages_forum_member_insert ON chat_messages
        FOR INSERT WITH CHECK ({membership_pred});
        """
    )
    op.execute(
        f"""
        CREATE POLICY chat_messages_forum_member_update ON chat_messages
        FOR UPDATE USING ({membership_pred}) WITH CHECK ({membership_pred});
        """
    )
    op.execute(
        """
        CREATE POLICY chat_messages_forum_member_delete ON chat_messages
        FOR DELETE USING (current_setting('app.is_system', true) = 'true');
        """
    )


def downgrade() -> None:
    raise RuntimeError(
        "Refusing automatic downgrade of 0012_org_hierarchy_forums: remapping the 4-role model, "
        "college_admin_appointments, forum_moderators, and strict chat_messages RLS back to legacy "
        "faculty_mgmt requires explicit data-mapping review."
    )
