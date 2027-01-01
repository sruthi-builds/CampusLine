"""Add personal_calendar_entries (FORCE RLS), clubs.approval_status,
club_role_invitations.expires_at / 'expired', and forums 'faculty_advisors' type.

Revision ID: 0019_personal_cal_club_approval
Revises: 0018_rls_financial_hardening
Create Date: 2026-12-30

Additive and backwards-compatible:
- Existing clubs default to `approval_status = 'approved'` (no change to live active clubs).
- Existing invitations keep their statuses; `'expired'` is added to `ck_club_role_inv_status`.
- `faculty_advisors` is added to `ck_forums_forum_type` (existing forums untouched).
- `personal_calendar_entries` is a new table with ENABLE + FORCE RLS strictly scoped to owner.
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "0019_personal_cal_club_approval"
down_revision = "0018_rls_financial_hardening"
branch_labels = None
depends_on = None


def _grant_app_role(table: str) -> None:
    op.execute(
        f"""
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'campusline_app') THEN
                GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE {table} TO campusline_app;
            END IF;
        END $$;
        """
    )


def upgrade() -> None:
    # 1. Personal calendar entries (owner-only within college under FORCE RLS)
    op.create_table(
        "personal_calendar_entries",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "college_id",
            sa.Uuid(),
            sa.ForeignKey("colleges.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "owner_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("location", sa.String(200), nullable=True),
        sa.Column("category", sa.String(48), nullable=False, server_default="personal"),
        sa.Column("start_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("end_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.CheckConstraint("end_at >= start_at", name="ck_personal_cal_time_order"),
    )
    op.create_index("ix_personal_calendar_entries_college_id", "personal_calendar_entries", ["college_id"])
    op.create_index("ix_personal_calendar_entries_owner_user_id", "personal_calendar_entries", ["owner_user_id"])
    op.create_index(
        "ix_personal_cal_owner_start",
        "personal_calendar_entries",
        ["college_id", "owner_user_id", "start_at"],
    )

    if op.get_bind().dialect.name == "postgresql":
        op.execute("ALTER TABLE personal_calendar_entries ENABLE ROW LEVEL SECURITY;")
        op.execute("ALTER TABLE personal_calendar_entries FORCE ROW LEVEL SECURITY;")
        op.execute("DROP POLICY IF EXISTS personal_calendar_entries_owner_isolation ON personal_calendar_entries;")
        op.execute(
            """
            CREATE POLICY personal_calendar_entries_owner_isolation ON personal_calendar_entries
            FOR ALL
            USING (
                COALESCE(current_setting('app.is_system', true), 'false') = 'true'
                OR (
                    college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
                    AND owner_user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                )
            )
            WITH CHECK (
                COALESCE(current_setting('app.is_system', true), 'false') = 'true'
                OR (
                    college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
                    AND owner_user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
                )
            );
            """
        )
        _grant_app_role("personal_calendar_entries")

    # 2. Club approval workflow status (existing clubs default to 'approved')
    op.add_column(
        "clubs",
        sa.Column("approval_status", sa.String(20), nullable=False, server_default="approved"),
    )
    if op.get_bind().dialect.name == "postgresql":
        op.execute(
            """
            ALTER TABLE clubs
            ADD CONSTRAINT ck_clubs_approval_status
            CHECK (approval_status IN ('pending_approval', 'approved', 'rejected'));
            """
        )

    # 3. Invitation expiry support
    op.add_column(
        "club_role_invitations",
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
    )
    if op.get_bind().dialect.name == "postgresql":
        op.execute("ALTER TABLE club_role_invitations DROP CONSTRAINT IF EXISTS ck_club_role_inv_status;")
        op.execute(
            """
            ALTER TABLE club_role_invitations
            ADD CONSTRAINT ck_club_role_inv_status
            CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'expired'));
            """
        )

    # 4. Dedicated strictly faculty/advisor-only club forum type
    if op.get_bind().dialect.name == "postgresql":
        op.execute("ALTER TABLE forums DROP CONSTRAINT IF EXISTS ck_forums_forum_type;")
        op.execute(
            """
            ALTER TABLE forums
            ADD CONSTRAINT ck_forums_forum_type
            CHECK (
                forum_type IN (
                    'general',
                    'club_members',
                    'faculty_coordinators',
                    'faculty_advisors',
                    'student_coordinators',
                    'organizing',
                    'team',
                    'college_faculty'
                )
            );
            """
        )
        op.execute("DROP POLICY IF EXISTS forums_hide_faculty_advisors_from_students ON forums;")
        op.execute(
            """
            CREATE POLICY forums_hide_faculty_advisors_from_students ON forums AS RESTRICTIVE
            FOR ALL
            USING (
                COALESCE(current_setting('app.is_system', true), 'false') = 'true'
                OR forum_type <> 'faculty_advisors'
                OR COALESCE(current_setting('app.current_user_role', true), '') IN ('faculty', 'college_admin')
            )
            WITH CHECK (
                COALESCE(current_setting('app.is_system', true), 'false') = 'true'
                OR forum_type <> 'faculty_advisors'
                OR COALESCE(current_setting('app.current_user_role', true), '') IN ('faculty', 'college_admin')
            );
            """
        )


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP POLICY IF EXISTS forums_hide_faculty_advisors_from_students ON forums;")
        op.execute("DELETE FROM forums WHERE forum_type = 'faculty_advisors';")
        op.execute("ALTER TABLE forums DROP CONSTRAINT IF EXISTS ck_forums_forum_type;")
        op.execute(
            """
            ALTER TABLE forums
            ADD CONSTRAINT ck_forums_forum_type
            CHECK (
                forum_type IN (
                    'general',
                    'club_members',
                    'faculty_coordinators',
                    'student_coordinators',
                    'organizing',
                    'team',
                    'college_faculty'
                )
            );
            """
        )
        op.execute("UPDATE club_role_invitations SET status = 'cancelled' WHERE status = 'expired';")
        op.execute("ALTER TABLE club_role_invitations DROP CONSTRAINT IF EXISTS ck_club_role_inv_status;")
        op.execute(
            """
            ALTER TABLE club_role_invitations
            ADD CONSTRAINT ck_club_role_inv_status
            CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled'));
            """
        )
        op.execute("ALTER TABLE clubs DROP CONSTRAINT IF EXISTS ck_clubs_approval_status;")

    op.drop_column("club_role_invitations", "expires_at")
    op.drop_column("clubs", "approval_status")

    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP POLICY IF EXISTS personal_calendar_entries_owner_isolation ON personal_calendar_entries;")
        op.execute("ALTER TABLE personal_calendar_entries NO FORCE ROW LEVEL SECURITY;")
        op.execute("ALTER TABLE personal_calendar_entries DISABLE ROW LEVEL SECURITY;")

    op.drop_index("ix_personal_cal_owner_start", table_name="personal_calendar_entries")
    op.drop_index("ix_personal_calendar_entries_owner_user_id", table_name="personal_calendar_entries")
    op.drop_index("ix_personal_calendar_entries_college_id", table_name="personal_calendar_entries")
    op.drop_table("personal_calendar_entries")
