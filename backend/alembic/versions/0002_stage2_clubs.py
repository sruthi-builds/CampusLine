"""Stage 2A clubs, roles, follows, applications, handovers, visits + composite FKs & RLS.

Revision ID: 0002_stage2_clubs
Revises: 0001_stage1_initial
Create Date: 2026-12-26
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0002_stage2_clubs"
down_revision: str | None = "0001_stage1_initial"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


STAGE2_RLS_TABLES = [
    "clubs",
    "club_roles",
    "club_follows",
    "club_applications",
    "club_handovers",
    "club_visits",
]


def upgrade() -> None:
    # Enable college-aware composite foreign keys referencing users(college_id, id)
    # and encrypted_files(college_id, id). Founders have college_id IS NULL; PostgreSQL
    # UNIQUE allows multiple NULLs and leaves existing Stage 1 rows untouched.
    op.create_unique_constraint("uq_users_college_id_id", "users", ["college_id", "id"])
    op.create_unique_constraint(
        "uq_encrypted_files_college_id_id", "encrypted_files", ["college_id", "id"]
    )

    # --- clubs ---
    op.create_table(
        "clubs",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("slug", sa.String(100), nullable=False),
        sa.Column("short_tagline", sa.String(200), nullable=True),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("category", sa.String(64), nullable=False, server_default="General"),
        sa.Column("logo_file_id", sa.Uuid(), nullable=True),
        sa.Column("ticket_color", sa.String(16), nullable=True),
        sa.Column(
            "application_form_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("payments_disabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("college_id", "slug", name="uq_clubs_college_slug"),
        sa.UniqueConstraint("college_id", "id", name="uq_clubs_college_id_id"),
        sa.ForeignKeyConstraint(
            ["college_id", "created_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_clubs_college_creator",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "logo_file_id"],
            ["encrypted_files.college_id", "encrypted_files.id"],
            name="fk_clubs_college_logo",
            ondelete="RESTRICT",
        ),
    )
    op.create_index("ix_clubs_college_id", "clubs", ["college_id"])
    op.create_index("ix_clubs_college_active", "clubs", ["college_id", "is_active"])

    # --- club_roles ---
    op.create_table(
        "club_roles",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("club_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("role", sa.String(24), nullable=False),
        sa.Column("custom_title", sa.String(80), nullable=True),
        sa.Column(
            "permissions_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        sa.Column("appointed_by_user_id", sa.Uuid(), nullable=True),
        sa.Column(
            "appointed_by_founder_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=True,
        ),
        sa.Column("removed_by_user_id", sa.Uuid(), nullable=True),
        sa.Column(
            "removed_by_founder_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=True,
        ),
        sa.Column("removal_reason", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "role IN ('faculty_coordinator', 'advisor', 'student_coordinator', 'member')",
            name="ck_club_roles_role",
        ),
        # Strict empty-object allowlist: NO role (including student_coordinator) may store
        # arbitrary permission keys until explicit flags are approved in a later migration.
        sa.CheckConstraint(
            "jsonb_typeof(permissions_json) = 'object' AND permissions_json = '{}'::jsonb",
            name="ck_club_roles_permissions_empty_allowlist",
        ),
        sa.CheckConstraint(
            "NOT (appointed_by_user_id IS NOT NULL AND appointed_by_founder_id IS NOT NULL)",
            name="ck_club_roles_single_appointer_kind",
        ),
        sa.CheckConstraint(
            "NOT (removed_by_user_id IS NOT NULL AND removed_by_founder_id IS NOT NULL)",
            name="ck_club_roles_single_remover_kind",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "club_id"],
            ["clubs.college_id", "clubs.id"],
            name="fk_club_roles_college_club",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_roles_college_user",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "appointed_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_roles_college_appointer",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "removed_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_roles_college_remover",
            ondelete="RESTRICT",
        ),
    )
    op.create_index("ix_club_roles_college_id", "club_roles", ["college_id"])
    op.create_index("ix_club_roles_club_id", "club_roles", ["club_id"])
    op.create_index("ix_club_roles_user_id", "club_roles", ["user_id"])
    op.create_index(
        "uq_club_roles_active",
        "club_roles",
        ["club_id", "user_id", "role"],
        unique=True,
        postgresql_where=sa.text("removed_at IS NULL"),
    )
    op.create_index(
        "ix_club_roles_club_active_role",
        "club_roles",
        ["club_id", "role"],
        postgresql_where=sa.text("removed_at IS NULL"),
    )

    # --- club_follows (completely separate from official club membership) ---
    op.create_table(
        "club_follows",
        sa.Column("club_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("user_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(
            ["college_id", "club_id"],
            ["clubs.college_id", "clubs.id"],
            name="fk_club_follows_college_club",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_follows_college_user",
            ondelete="CASCADE",
        ),
    )
    op.create_index("ix_club_follows_user_id", "club_follows", ["user_id"])
    op.create_index("ix_club_follows_college_id", "club_follows", ["college_id"])

    # --- club_applications (required for official club membership) ---
    op.create_table(
        "club_applications",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("club_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column(
            "answers_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
        sa.Column("reviewed_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("review_note", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'rejected', 'withdrawn')",
            name="ck_club_applications_status",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "club_id"],
            ["clubs.college_id", "clubs.id"],
            name="fk_club_applications_college_club",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_applications_college_user",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "reviewed_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_applications_college_reviewer",
            ondelete="RESTRICT",
        ),
    )
    op.create_index("ix_club_applications_college_id", "club_applications", ["college_id"])
    op.create_index("ix_club_applications_club_id", "club_applications", ["club_id"])
    op.create_index("ix_club_applications_user_id", "club_applications", ["user_id"])
    op.create_index("ix_club_applications_club_status", "club_applications", ["club_id", "status"])
    op.create_index(
        "uq_club_applications_pending",
        "club_applications",
        ["club_id", "user_id"],
        unique=True,
        postgresql_where=sa.text("status = 'pending'"),
    )

    # --- club_handovers ---
    op.create_table(
        "club_handovers",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("club_id", sa.Uuid(), nullable=False),
        sa.Column("from_user_id", sa.Uuid(), nullable=False),
        sa.Column("to_user_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("responded_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('pending', 'accepted', 'declined', 'cancelled')",
            name="ck_club_handovers_status",
        ),
        sa.CheckConstraint("from_user_id <> to_user_id", name="ck_club_handovers_distinct_users"),
        sa.ForeignKeyConstraint(
            ["college_id", "club_id"],
            ["clubs.college_id", "clubs.id"],
            name="fk_club_handovers_college_club",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "from_user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_handovers_college_from_user",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "to_user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_handovers_college_to_user",
            ondelete="CASCADE",
        ),
    )
    op.create_index("ix_club_handovers_college_id", "club_handovers", ["college_id"])
    op.create_index("ix_club_handovers_club_id", "club_handovers", ["club_id"])
    op.create_index("ix_club_handovers_from_user_id", "club_handovers", ["from_user_id"])
    op.create_index("ix_club_handovers_to_user_id", "club_handovers", ["to_user_id"])
    op.create_index(
        "uq_club_handovers_pending",
        "club_handovers",
        ["club_id", "from_user_id"],
        unique=True,
        postgresql_where=sa.text("status = 'pending'"),
    )

    # --- club_visits ---
    op.create_table(
        "club_visits",
        sa.Column("user_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("club_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("college_id", sa.Uuid(), sa.ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("last_visited_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(
            ["college_id", "club_id"],
            ["clubs.college_id", "clubs.id"],
            name="fk_club_visits_college_club",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_visits_college_user",
            ondelete="CASCADE",
        ),
    )
    op.create_index("ix_club_visits_club_id", "club_visits", ["club_id"])
    op.create_index("ix_club_visits_college_id", "club_visits", ["college_id"])
    op.create_index("ix_club_visits_user_recent", "club_visits", ["user_id", "last_visited_at"])

    # --- PostgreSQL trigger enforcing founder actor columns reference real founders ---
    # Temporarily sets transaction-local `app.is_system` solely for the lookup (so FORCE RLS
    # on `users` does not hide NULL-college founders) and immediately restores the prior value.
    op.execute(
        """
        CREATE OR REPLACE FUNCTION validate_club_role_founder_actors()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = public, pg_temp
        AS $$
        DECLARE
            prev_is_system text;
            v_role text;
            v_college_id uuid;
        BEGIN
            IF NEW.appointed_by_founder_id IS NULL AND NEW.removed_by_founder_id IS NULL THEN
                RETURN NEW;
            END IF;

            prev_is_system := COALESCE(current_setting('app.is_system', true), '');
            PERFORM set_config('app.is_system', 'true', true);

            IF NEW.appointed_by_founder_id IS NOT NULL THEN
                SELECT role, college_id INTO v_role, v_college_id
                FROM public.users
                WHERE id = NEW.appointed_by_founder_id;

                IF NOT FOUND OR v_role <> 'founder' OR v_college_id IS NOT NULL THEN
                    PERFORM set_config('app.is_system', prev_is_system, true);
                    RAISE EXCEPTION
                        'club_roles.appointed_by_founder_id must reference a founder user (role = founder AND college_id IS NULL)'
                        USING ERRCODE = 'check_violation';
                END IF;
            END IF;

            IF NEW.removed_by_founder_id IS NOT NULL THEN
                SELECT role, college_id INTO v_role, v_college_id
                FROM public.users
                WHERE id = NEW.removed_by_founder_id;

                IF NOT FOUND OR v_role <> 'founder' OR v_college_id IS NOT NULL THEN
                    PERFORM set_config('app.is_system', prev_is_system, true);
                    RAISE EXCEPTION
                        'club_roles.removed_by_founder_id must reference a founder user (role = founder AND college_id IS NULL)'
                        USING ERRCODE = 'check_violation';
                END IF;
            END IF;

            PERFORM set_config('app.is_system', prev_is_system, true);
            RETURN NEW;
        END;
        $$;
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_club_roles_validate_founder_actors
        BEFORE INSERT OR UPDATE OF appointed_by_founder_id, removed_by_founder_id
        ON club_roles
        FOR EACH ROW
        EXECUTE FUNCTION validate_club_role_founder_actors();
        """
    )

    # --- PostgreSQL Row-Level Security (PG 16 & PG 18 compatible) ---
    for table in STAGE2_RLS_TABLES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY;")
        op.execute(
            f"""
            CREATE POLICY {table}_college_isolation ON {table}
            USING (
                current_setting('app.is_founder', true) = 'true'
                OR current_setting('app.is_system', true) = 'true'
                OR college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
            )
            WITH CHECK (
                current_setting('app.is_founder', true) = 'true'
                OR current_setting('app.is_system', true) = 'true'
                OR college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
            );
            """
        )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_club_roles_validate_founder_actors ON club_roles;")
    op.execute("DROP FUNCTION IF EXISTS validate_club_role_founder_actors();")

    for table in STAGE2_RLS_TABLES:
        op.execute(f"DROP POLICY IF EXISTS {table}_college_isolation ON {table};")

    for table in [
        "club_visits",
        "club_handovers",
        "club_applications",
        "club_follows",
        "club_roles",
        "clubs",
    ]:
        op.drop_table(table)

    op.drop_constraint("uq_encrypted_files_college_id_id", "encrypted_files", type_="unique")
    op.drop_constraint("uq_users_college_id_id", "users", type_="unique")
