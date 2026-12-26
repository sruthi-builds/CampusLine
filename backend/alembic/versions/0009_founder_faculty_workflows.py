"""Stage 6 additive schema: college verification admin & policies, coordinator invites,
organizing teams, community forum types, single-pass fest columns.

Revision ID: 0009_founder_faculty_workflows
Revises: 0008_platform_completeness
Create Date: 2026-12-26
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0009_founder_faculty_workflows"
down_revision: str | None = "0008_platform_completeness"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _enable_college_rls(table: str, *, allow_founder: bool = False) -> None:
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY;")
    founder_clause = "OR current_setting('app.is_founder', true) = 'true'" if allow_founder else ""
    op.execute(
        f"""
        CREATE POLICY {table}_college_isolation ON {table}
        USING (
            current_setting('app.is_system', true) = 'true'
            {founder_clause}
            OR college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
        )
        WITH CHECK (
            current_setting('app.is_system', true) = 'true'
            {founder_clause}
            OR college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
        );
        """
    )


def upgrade() -> None:
    # 1. College verification kill switch & user college-admin flag
    op.add_column(
        "colleges",
        sa.Column("verification_suspended", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.add_column(
        "users",
        sa.Column("is_college_admin", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )

    # 2. Club coordinator limits
    op.add_column("clubs", sa.Column("max_faculty_coordinators", sa.Integer(), nullable=True))
    op.add_column("clubs", sa.Column("max_student_coordinators", sa.Integer(), nullable=True))

    # 3. Single-pass fest configuration columns (backwards-compatible with existing fest_passes)
    op.add_column("fests", sa.Column("is_paid", sa.Boolean(), nullable=False, server_default=sa.text("false")))
    op.add_column("fests", sa.Column("pass_price_paise", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("fests", sa.Column("pass_capacity", sa.Integer(), nullable=False, server_default="500"))
    op.add_column("fests", sa.Column("is_published", sa.Boolean(), nullable=False, server_default=sa.text("true")))

    # 4. Community forum typing + nullable club_id for college_faculty forums
    op.alter_column("forums", "club_id", existing_type=sa.Uuid(), nullable=True)
    op.add_column(
        "forums",
        sa.Column("forum_type", sa.String(length=32), nullable=False, server_default="general"),
    )
    op.add_column("forums", sa.Column("team_id", sa.Uuid(), nullable=True))
    op.create_index("ix_forums_team_id", "forums", ["team_id"])
    op.create_check_constraint(
        "ck_forums_forum_type",
        "forums",
        "forum_type IN ('general', 'faculty_coordinators', 'student_coordinators', 'organizing', 'team', 'college_faculty')",
    )

    # 5. College admin requests (founder approves authorized college representatives)
    op.create_table(
        "college_admin_requests",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False, server_default=""),
        sa.Column("status", sa.String(length=20), nullable=False, server_default="pending"),
        sa.Column("reviewed_by_founder_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("review_note", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("status IN ('pending', 'approved', 'rejected')", name="ck_college_admin_req_status"),
        sa.ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_college_admin_req_college_user",
            ondelete="CASCADE",
        ),
    )
    op.create_index("ix_college_admin_req_college", "college_admin_requests", ["college_id"])
    op.create_index("ix_college_admin_req_status", "college_admin_requests", ["status"])
    _enable_college_rls("college_admin_requests", allow_founder=True)

    # 6. Per-college verification policies (regex patterns, grad year bounds, reserved auto_approve flag)
    op.create_table(
        "college_verification_policies",
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="CASCADE"), primary_key=True, nullable=False),
        sa.Column("student_reg_regex", sa.String(length=200), nullable=True),
        sa.Column("faculty_emp_regex", sa.String(length=200), nullable=True),
        sa.Column("student_id_prefix", sa.String(length=40), nullable=True),
        sa.Column("faculty_id_prefix", sa.String(length=40), nullable=True),
        sa.Column("eligible_grad_year_min", sa.Integer(), nullable=True),
        sa.Column("eligible_grad_year_max", sa.Integer(), nullable=True),
        sa.Column("auto_approve_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("updated_by_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    _enable_college_rls("college_verification_policies", allow_founder=True)

    # 7. Invitation-based coordinator appointments (no silent coordinator additions)
    op.create_table(
        "club_role_invitations",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("club_id", sa.Uuid(), nullable=False),
        sa.Column("from_user_id", sa.Uuid(), nullable=False),
        sa.Column("to_user_id", sa.Uuid(), nullable=False),
        sa.Column("role", sa.String(length=24), nullable=False),
        sa.Column("custom_title", sa.String(length=80), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="pending"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("responded_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("role IN ('faculty_coordinator', 'advisor', 'student_coordinator')", name="ck_club_role_inv_role"),
        sa.CheckConstraint("status IN ('pending', 'accepted', 'declined', 'cancelled')", name="ck_club_role_inv_status"),
        sa.ForeignKeyConstraint(
            ["college_id", "club_id"],
            ["clubs.college_id", "clubs.id"],
            name="fk_club_role_inv_college_club",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "from_user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_role_inv_college_from_user",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "to_user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_role_inv_college_to_user",
            ondelete="CASCADE",
        ),
    )
    op.create_index("ix_club_role_inv_college", "club_role_invitations", ["college_id"])
    op.create_index("ix_club_role_inv_club_status", "club_role_invitations", ["club_id", "status"])
    op.create_index("ix_club_role_inv_to_user", "club_role_invitations", ["to_user_id", "status"])
    op.execute(
        "CREATE UNIQUE INDEX uq_club_role_inv_pending ON club_role_invitations (club_id, to_user_id, role) WHERE status = 'pending';"
    )
    _enable_college_rls("club_role_invitations")

    # 8. Club organizing teams & member invitations
    op.create_table(
        "club_teams",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("club_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("forum_id", sa.Uuid(), nullable=True),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("club_id", "name", name="uq_club_teams_club_name"),
        sa.UniqueConstraint("college_id", "id", name="uq_club_teams_college_id_id"),
        sa.ForeignKeyConstraint(
            ["college_id", "club_id"],
            ["clubs.college_id", "clubs.id"],
            name="fk_club_teams_college_club",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "created_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_teams_college_creator",
            ondelete="RESTRICT",
        ),
    )
    op.execute(
        "ALTER TABLE club_teams ADD CONSTRAINT fk_club_teams_college_forum "
        "FOREIGN KEY (college_id, forum_id) REFERENCES forums (college_id, id) ON DELETE SET NULL (forum_id);"
    )
    op.execute(
        "ALTER TABLE forums ADD CONSTRAINT fk_forums_college_team "
        "FOREIGN KEY (college_id, team_id) REFERENCES club_teams (college_id, id) ON DELETE SET NULL (team_id);"
    )
    op.create_index("ix_club_teams_college", "club_teams", ["college_id"])
    op.create_index("ix_club_teams_club", "club_teams", ["club_id"])
    op.create_index("ix_club_teams_forum_id", "club_teams", ["forum_id"])
    _enable_college_rls("club_teams")

    op.create_table(
        "club_team_members",
        sa.Column("team_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("user_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="invited"),
        sa.Column("invited_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("responded_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("status IN ('invited', 'accepted', 'declined', 'removed')", name="ck_club_team_members_status"),
        sa.ForeignKeyConstraint(
            ["college_id", "team_id"],
            ["club_teams.college_id", "club_teams.id"],
            name="fk_club_team_members_college_team",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_team_members_college_user",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "invited_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_team_members_college_inviter",
            ondelete="RESTRICT",
        ),
    )
    op.create_index("ix_club_team_members_college", "club_team_members", ["college_id"])
    op.create_index("ix_club_team_members_user", "club_team_members", ["user_id", "status"])
    _enable_college_rls("club_team_members")


def downgrade() -> None:
    # Refuse destructive downgrade if college-wide faculty forums exist (never delete user data silently).
    conn = op.get_bind()
    orphan_count = conn.execute(sa.text("SELECT count(*) FROM forums WHERE club_id IS NULL;")).scalar() or 0
    if orphan_count > 0:
        raise RuntimeError(
            f"Refusing downgrade 0009->0008: {orphan_count} college-wide faculty forum(s) exist with club_id IS NULL. "
            "Export/archive or relocate them explicitly before downgrading."
        )

    op.execute("ALTER TABLE forums DROP CONSTRAINT IF EXISTS fk_forums_college_team;")
    op.execute("ALTER TABLE club_teams DROP CONSTRAINT IF EXISTS fk_club_teams_college_forum;")

    for tbl in (
        "club_team_members",
        "club_teams",
        "club_role_invitations",
    ):
        op.execute(f"DROP POLICY IF EXISTS {tbl}_college_isolation ON {tbl};")
        op.drop_table(tbl)

    for tbl in ("college_verification_policies", "college_admin_requests"):
        op.execute(f"DROP POLICY IF EXISTS {tbl}_college_isolation ON {tbl};")
        op.drop_table(tbl)

    op.drop_constraint("ck_forums_forum_type", "forums", type_="check")
    op.drop_index("ix_forums_team_id", table_name="forums")
    op.drop_column("forums", "team_id")
    op.drop_column("forums", "forum_type")
    op.alter_column("forums", "club_id", existing_type=sa.Uuid(), nullable=False)

    for col in ("is_published", "pass_capacity", "pass_price_paise", "is_paid"):
        op.drop_column("fests", col)

    op.drop_column("clubs", "max_student_coordinators")
    op.drop_column("clubs", "max_faculty_coordinators")
    op.drop_column("users", "is_college_admin")
    op.drop_column("colleges", "verification_suspended")
