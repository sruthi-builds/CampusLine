"""Backend RLS hardening, Open Club Forum SECURITY DEFINER helper, founder appointment access,
tailored RLS on core platform tables, and partial unique index enabling fest-pass retries.

Fixes:
- A.1: Recreate 0008 RLS policies on `attendance_rejections` and `fest_coordinators` using
  `app.current_college_id` (was wrongly `app.college_id`).
- A.2: Replace `chat_messages_block_open_for_staff` with a SECURITY DEFINER helper
  `public.is_open_club_forum(uuid, uuid)` so `forums_hide_open_from_staff` cannot blind the
  restrictive policy subquery.
- A.3: Recreate `college_admin_appointments_college_isolation` to allow `app.is_founder = 'true'`.
- D.8: Enable and FORCE tailored, least-privilege RLS on `sessions`, `password_resets`,
  `colleges`, `college_domains`, and `background_jobs`.
- B.7: Replace `uq_fest_pass_user` with partial unique index `uq_fest_pass_user_active`
  (`WHERE status IN ('pending_payment', 'confirmed')`) so students can retry after failed,
  expired, cancelled, or refunded fest pass purchases without deleting history.

Revision ID: 0018_rls_financial_hardening
Revises: 0017_fest_reg_close_at
Create Date: 2026-12-29
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0018_rls_financial_hardening"
down_revision: str | None = "0017_fest_reg_close_at"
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
        END $$;
        """
    )


def upgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    # --- B.7: Allow retry after expired/cancelled/refunded fest pass purchase ---
    if is_pg:
        op.execute("ALTER TABLE fest_pass_purchases DROP CONSTRAINT IF EXISTS uq_fest_pass_user;")
    else:
        with op.batch_alter_table("fest_pass_purchases") as batch:
            batch.drop_constraint("uq_fest_pass_user", type_="unique")

    op.create_index(
        "uq_fest_pass_user_active",
        "fest_pass_purchases",
        ["pass_id", "user_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('pending_payment', 'confirmed')"),
        sqlite_where=sa.text("status IN ('pending_payment', 'confirmed')"),
    )

    if not is_pg:
        return

    # --- A.1: Fix 0008 wrong college context GUC (`app.college_id` -> `app.current_college_id`) ---
    for table in ("attendance_rejections", "fest_coordinators"):
        op.execute(f"DROP POLICY IF EXISTS {table}_college_isolation ON {table};")
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY;")
        op.execute(
            f"""
            CREATE POLICY {table}_college_isolation ON {table}
            USING (
                COALESCE(current_setting('app.is_system', true), 'false') = 'true'
                OR college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
            )
            WITH CHECK (
                COALESCE(current_setting('app.is_system', true), 'false') = 'true'
                OR college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
            );
            """
        )
        _grant_app_role(table)

    # --- A.2: Effective restrictive Open Club Forum policy on `chat_messages` ---
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.is_open_club_forum(p_forum_id uuid, p_college_id uuid)
        RETURNS boolean
        LANGUAGE sql
        STABLE
        SECURITY DEFINER
        SET search_path = public, pg_temp
        AS $$
            SELECT EXISTS (
                SELECT 1
                FROM public.forums f
                WHERE f.id = p_forum_id
                  AND f.college_id = p_college_id
                  AND f.forum_type = 'general'
                  AND f.visibility = 'public'
            );
        $$;
        """
    )
    op.execute("REVOKE ALL ON FUNCTION public.is_open_club_forum(uuid, uuid) FROM PUBLIC;")
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'campusline_app') THEN
                GRANT EXECUTE ON FUNCTION public.is_open_club_forum(uuid, uuid) TO campusline_app;
            END IF;
        END $$;
        """
    )
    op.execute("DROP POLICY IF EXISTS chat_messages_block_open_for_staff ON chat_messages;")
    op.execute(
        """
        CREATE POLICY chat_messages_block_open_for_staff ON chat_messages AS RESTRICTIVE
        FOR ALL
        USING (
            COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR COALESCE(current_setting('app.current_user_role', true), '') NOT IN ('faculty', 'college_admin')
            OR chat_messages.forum_id IS NULL
            OR NOT public.is_open_club_forum(chat_messages.forum_id, chat_messages.college_id)
        )
        WITH CHECK (
            COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR COALESCE(current_setting('app.current_user_role', true), '') NOT IN ('faculty', 'college_admin')
            OR chat_messages.forum_id IS NULL
            OR NOT public.is_open_club_forum(chat_messages.forum_id, chat_messages.college_id)
        );
        """
    )

    # --- A.3: Allow Founder access to `college_admin_appointments` ---
    op.execute("DROP POLICY IF EXISTS college_admin_appointments_college_isolation ON college_admin_appointments;")
    op.execute(
        """
        CREATE POLICY college_admin_appointments_college_isolation ON college_admin_appointments
        USING (
            COALESCE(current_setting('app.is_founder', true), 'false') = 'true'
            OR COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
        )
        WITH CHECK (
            COALESCE(current_setting('app.is_founder', true), 'false') = 'true'
            OR COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
        );
        """
    )

    # --- D.8: Tailored RLS policies on the 5 previously unprotected tables ---

    # 1. `sessions`: owner, founder, or system only.
    op.execute("ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE sessions FORCE ROW LEVEL SECURITY;")
    op.execute("DROP POLICY IF EXISTS sessions_owner_founder_or_system ON sessions;")
    op.execute(
        """
        CREATE POLICY sessions_owner_founder_or_system ON sessions
        FOR ALL
        USING (
            COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR COALESCE(current_setting('app.is_founder', true), 'false') = 'true'
            OR user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
        )
        WITH CHECK (
            COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR COALESCE(current_setting('app.is_founder', true), 'false') = 'true'
            OR user_id::text = NULLIF(current_setting('app.current_user_id', true), '')
        );
        """
    )
    _grant_app_role("sessions")

    # 2. `password_resets`: strictly system context only (token hashes never exposed to tenant queries).
    op.execute("ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE password_resets FORCE ROW LEVEL SECURITY;")
    op.execute("DROP POLICY IF EXISTS password_resets_system_only ON password_resets;")
    op.execute(
        """
        CREATE POLICY password_resets_system_only ON password_resets
        FOR ALL
        USING (COALESCE(current_setting('app.is_system', true), 'false') = 'true')
        WITH CHECK (COALESCE(current_setting('app.is_system', true), 'false') = 'true');
        """
    )
    _grant_app_role("password_resets")

    # 3. `colleges`: active colleges readable (for public discovery/auth), inactive hidden except own/founder/system;
    #    writes restricted strictly to founder or system.
    op.execute("ALTER TABLE colleges ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE colleges FORCE ROW LEVEL SECURITY;")
    op.execute("DROP POLICY IF EXISTS colleges_read_policy ON colleges;")
    op.execute("DROP POLICY IF EXISTS colleges_insert_policy ON colleges;")
    op.execute("DROP POLICY IF EXISTS colleges_update_policy ON colleges;")
    op.execute("DROP POLICY IF EXISTS colleges_delete_policy ON colleges;")
    op.execute(
        """
        CREATE POLICY colleges_read_policy ON colleges
        FOR SELECT
        USING (
            COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR COALESCE(current_setting('app.is_founder', true), 'false') = 'true'
            OR is_active = true
            OR id::text = NULLIF(current_setting('app.current_college_id', true), '')
        );
        """
    )
    op.execute(
        """
        CREATE POLICY colleges_insert_policy ON colleges
        FOR INSERT
        WITH CHECK (
            COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR COALESCE(current_setting('app.is_founder', true), 'false') = 'true'
        );
        """
    )
    op.execute(
        """
        CREATE POLICY colleges_update_policy ON colleges
        FOR UPDATE
        USING (
            COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR COALESCE(current_setting('app.is_founder', true), 'false') = 'true'
        )
        WITH CHECK (
            COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR COALESCE(current_setting('app.is_founder', true), 'false') = 'true'
        );
        """
    )
    op.execute(
        """
        CREATE POLICY colleges_delete_policy ON colleges
        FOR DELETE
        USING (
            COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR COALESCE(current_setting('app.is_founder', true), 'false') = 'true'
        );
        """
    )
    _grant_app_role("colleges")

    # 4. `college_domains`: active domains readable (for public domain lookup), own inactive visible to own college,
    #    writes allowed for founder, system, or college_admin of that college only.
    op.execute("ALTER TABLE college_domains ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE college_domains FORCE ROW LEVEL SECURITY;")
    op.execute("DROP POLICY IF EXISTS college_domains_read_policy ON college_domains;")
    op.execute("DROP POLICY IF EXISTS college_domains_insert_policy ON college_domains;")
    op.execute("DROP POLICY IF EXISTS college_domains_update_policy ON college_domains;")
    op.execute("DROP POLICY IF EXISTS college_domains_delete_policy ON college_domains;")
    op.execute(
        """
        CREATE POLICY college_domains_read_policy ON college_domains
        FOR SELECT
        USING (
            COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR COALESCE(current_setting('app.is_founder', true), 'false') = 'true'
            OR is_active = true
            OR college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
        );
        """
    )
    op.execute(
        """
        CREATE POLICY college_domains_insert_policy ON college_domains
        FOR INSERT
        WITH CHECK (
            COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR COALESCE(current_setting('app.is_founder', true), 'false') = 'true'
            OR (
                college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
                AND COALESCE(current_setting('app.current_user_role', true), '') = 'college_admin'
            )
        );
        """
    )
    op.execute(
        """
        CREATE POLICY college_domains_update_policy ON college_domains
        FOR UPDATE
        USING (
            COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR COALESCE(current_setting('app.is_founder', true), 'false') = 'true'
            OR (
                college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
                AND COALESCE(current_setting('app.current_user_role', true), '') = 'college_admin'
            )
        )
        WITH CHECK (
            COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR COALESCE(current_setting('app.is_founder', true), 'false') = 'true'
            OR (
                college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
                AND COALESCE(current_setting('app.current_user_role', true), '') = 'college_admin'
            )
        );
        """
    )
    op.execute(
        """
        CREATE POLICY college_domains_delete_policy ON college_domains
        FOR DELETE
        USING (
            COALESCE(current_setting('app.is_system', true), 'false') = 'true'
            OR COALESCE(current_setting('app.is_founder', true), 'false') = 'true'
            OR (
                college_id::text = NULLIF(current_setting('app.current_college_id', true), '')
                AND COALESCE(current_setting('app.current_user_role', true), '') = 'college_admin'
            )
        );
        """
    )
    _grant_app_role("college_domains")

    # 5. `background_jobs`: strictly system context only (worker queue & heartbeat).
    op.execute("ALTER TABLE background_jobs ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE background_jobs FORCE ROW LEVEL SECURITY;")
    op.execute("DROP POLICY IF EXISTS background_jobs_system_only ON background_jobs;")
    op.execute(
        """
        CREATE POLICY background_jobs_system_only ON background_jobs
        FOR ALL
        USING (COALESCE(current_setting('app.is_system', true), 'false') = 'true')
        WITH CHECK (COALESCE(current_setting('app.is_system', true), 'false') = 'true');
        """
    )
    _grant_app_role("background_jobs")


def downgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    if is_pg:
        # Check before restoring stricter unique constraint so historical retry rows are never deleted.
        dups = bind.execute(
            sa.text(
                """
                SELECT COUNT(*) FROM (
                    SELECT pass_id, user_id FROM fest_pass_purchases
                    GROUP BY pass_id, user_id HAVING COUNT(*) > 1
                ) t
                """
            )
        ).scalar()
        if dups and dups > 0:
            raise RuntimeError(
                "Cannot downgrade 0018: duplicate (pass_id, user_id) rows exist in fest_pass_purchases from retries."
            )

        # Disable RLS and drop policies added in 0018.
        op.execute("DROP POLICY IF EXISTS background_jobs_system_only ON background_jobs;")
        op.execute("ALTER TABLE background_jobs NO FORCE ROW LEVEL SECURITY;")
        op.execute("ALTER TABLE background_jobs DISABLE ROW LEVEL SECURITY;")

        for p in (
            "college_domains_read_policy",
            "college_domains_insert_policy",
            "college_domains_update_policy",
            "college_domains_delete_policy",
        ):
            op.execute(f"DROP POLICY IF EXISTS {p} ON college_domains;")
        op.execute("ALTER TABLE college_domains NO FORCE ROW LEVEL SECURITY;")
        op.execute("ALTER TABLE college_domains DISABLE ROW LEVEL SECURITY;")

        for p in (
            "colleges_read_policy",
            "colleges_insert_policy",
            "colleges_update_policy",
            "colleges_delete_policy",
        ):
            op.execute(f"DROP POLICY IF EXISTS {p} ON colleges;")
        op.execute("ALTER TABLE colleges NO FORCE ROW LEVEL SECURITY;")
        op.execute("ALTER TABLE colleges DISABLE ROW LEVEL SECURITY;")

        op.execute("DROP POLICY IF EXISTS password_resets_system_only ON password_resets;")
        op.execute("ALTER TABLE password_resets NO FORCE ROW LEVEL SECURITY;")
        op.execute("ALTER TABLE password_resets DISABLE ROW LEVEL SECURITY;")

        op.execute("DROP POLICY IF EXISTS sessions_owner_founder_or_system ON sessions;")
        op.execute("ALTER TABLE sessions NO FORCE ROW LEVEL SECURITY;")
        op.execute("ALTER TABLE sessions DISABLE ROW LEVEL SECURITY;")

        # Restore 0012 college_admin_appointments policy.
        op.execute("DROP POLICY IF EXISTS college_admin_appointments_college_isolation ON college_admin_appointments;")
        op.execute(
            """
            CREATE POLICY college_admin_appointments_college_isolation ON college_admin_appointments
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

        # Restore 0014 chat_messages_block_open_for_staff and drop helper function.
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
        op.execute("DROP FUNCTION IF EXISTS public.is_open_club_forum(uuid, uuid);")

        # Restore 0008 policies (intentionally only for exact schema rollback).
        for table in ("attendance_rejections", "fest_coordinators"):
            op.execute(f"DROP POLICY IF EXISTS {table}_college_isolation ON {table};")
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

    op.drop_index("uq_fest_pass_user_active", table_name="fest_pass_purchases")
    if is_pg:
        op.create_unique_constraint("uq_fest_pass_user", "fest_pass_purchases", ["pass_id", "user_id"])
    else:
        with op.batch_alter_table("fest_pass_purchases") as batch:
            batch.create_unique_constraint("uq_fest_pass_user", ["pass_id", "user_id"])
