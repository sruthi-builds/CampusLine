"""Stage 2B: Narrow founder RLS on Stage 2 tables to single-club faculty_coordinator recovery.

Security guarantees:
- Removes the broad `app.is_founder = 'true'` bypass from all 6 Stage 2 table policies.
  Ordinary founder requests now see 0 rows in clubs, club_roles, club_follows,
  club_applications, club_handovers, and club_visits.
- Defines `is_active_founder_recovery(p_club_id uuid)` (VOLATILE SECURITY DEFINER with
  fixed `search_path = public, pg_temp`, revoked from PUBLIC, granted to `campusline_app`).
- Grants scoped recovery policies ONLY for:
  - `clubs`: SELECT for the single `app.recovery_club_id`
  - `club_roles`: SELECT / INSERT / soft-remove UPDATE for `role = 'faculty_coordinator'`
    on the single `app.recovery_club_id`, stamped with the active founder's ID
- Adds a BEFORE UPDATE immutability trigger preventing founder recovery updates from
  modifying `id`, `college_id`, `club_id`, `user_id`, `role`, `custom_title`,
  `permissions_json`, `appointed_by_user_id`, `appointed_by_founder_id`, or `created_at`.

Revision ID: 0004_stage2b_scoped_founder_rls
Revises: 0003_stage2b_joining_mode
Create Date: 2026-12-26
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0004_stage2b_scoped_founder_rls"
down_revision: str | None = "0003_stage2b_joining_mode"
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
    # 1. Replace broad founder bypass on all 6 Stage 2 tables with strict college/system isolation.
    for table in STAGE2_RLS_TABLES:
        op.execute(f"DROP POLICY IF EXISTS {table}_college_isolation ON {table};")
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

    # 2. Scoped active-founder recovery predicate (SECURITY DEFINER with fixed search_path).
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.is_active_founder_recovery(p_club_id uuid)
        RETURNS boolean
        LANGUAGE plpgsql
        VOLATILE
        SECURITY DEFINER
        SET search_path = public, pg_temp
        AS $$
        DECLARE
            v_user_id uuid;
            v_user_text text;
            v_prev_is_system text;
            v_is_valid boolean := false;
        BEGIN
            IF p_club_id IS NULL THEN
                RETURN false;
            END IF;

            IF current_setting('app.is_founder', true) <> 'true' THEN
                RETURN false;
            END IF;

            IF NULLIF(current_setting('app.recovery_club_id', true), '') IS DISTINCT FROM p_club_id::text THEN
                RETURN false;
            END IF;

            v_user_text := NULLIF(current_setting('app.current_user_id', true), '');
            IF v_user_text IS NULL THEN
                RETURN false;
            END IF;

            BEGIN
                v_user_id := v_user_text::uuid;
            EXCEPTION WHEN invalid_text_representation THEN
                RETURN false;
            END;

            v_prev_is_system := COALESCE(current_setting('app.is_system', true), '');
            BEGIN
                PERFORM set_config('app.is_system', 'true', true);
                SELECT EXISTS (
                    SELECT 1
                    FROM public.users u
                    WHERE u.id = v_user_id
                      AND u.role = 'founder'
                      AND u.status = 'active'
                      AND u.college_id IS NULL
                ) INTO v_is_valid;
                PERFORM set_config('app.is_system', v_prev_is_system, true);
            EXCEPTION WHEN OTHERS THEN
                PERFORM set_config('app.is_system', v_prev_is_system, true);
                RAISE;
            END;

            RETURN v_is_valid;
        END;
        $$;
        """
    )
    op.execute("REVOKE ALL ON FUNCTION public.is_active_founder_recovery(uuid) FROM PUBLIC;")
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'campusline_app') THEN
                GRANT EXECUTE ON FUNCTION public.is_active_founder_recovery(uuid) TO campusline_app;
            END IF;
        END;
        $$;
        """
    )

    # 3. Narrow founder recovery policies on `clubs` (SELECT only) and `club_roles`
    #    (faculty_coordinator SELECT / INSERT / soft-remove UPDATE only).
    op.execute(
        """
        CREATE POLICY clubs_founder_recovery_select ON clubs
        FOR SELECT
        USING (public.is_active_founder_recovery(id));
        """
    )
    op.execute(
        """
        CREATE POLICY club_roles_founder_recovery_select ON club_roles
        FOR SELECT
        USING (
            role = 'faculty_coordinator'
            AND public.is_active_founder_recovery(club_id)
        );
        """
    )
    op.execute(
        """
        CREATE POLICY club_roles_founder_recovery_insert ON club_roles
        FOR INSERT
        WITH CHECK (
            role = 'faculty_coordinator'
            AND appointed_by_user_id IS NULL
            AND appointed_by_founder_id IS NOT NULL
            AND appointed_by_founder_id::text = NULLIF(current_setting('app.current_user_id', true), '')
            AND removed_at IS NULL
            AND removed_by_user_id IS NULL
            AND removed_by_founder_id IS NULL
            AND public.is_active_founder_recovery(club_id)
        );
        """
    )
    op.execute(
        """
        CREATE POLICY club_roles_founder_recovery_update ON club_roles
        FOR UPDATE
        USING (
            role = 'faculty_coordinator'
            AND public.is_active_founder_recovery(club_id)
        )
        WITH CHECK (
            role = 'faculty_coordinator'
            AND removed_at IS NOT NULL
            AND removed_by_user_id IS NULL
            AND removed_by_founder_id IS NOT NULL
            AND removed_by_founder_id::text = NULLIF(current_setting('app.current_user_id', true), '')
            AND public.is_active_founder_recovery(club_id)
        );
        """
    )

    # 4. Immutability trigger preventing founder recovery UPDATE from altering identity/role fields.
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.validate_club_roles_founder_recovery_update()
        RETURNS TRIGGER
        LANGUAGE plpgsql
        SET search_path = public, pg_temp
        AS $$
        BEGIN
            IF current_setting('app.is_founder', true) = 'true'
               AND COALESCE(current_setting('app.is_system', true), '') <> 'true' THEN
                IF NEW.id IS DISTINCT FROM OLD.id
                   OR NEW.college_id IS DISTINCT FROM OLD.college_id
                   OR NEW.club_id IS DISTINCT FROM OLD.club_id
                   OR NEW.user_id IS DISTINCT FROM OLD.user_id
                   OR NEW.role IS DISTINCT FROM OLD.role
                   OR NEW.custom_title IS DISTINCT FROM OLD.custom_title
                   OR NEW.permissions_json IS DISTINCT FROM OLD.permissions_json
                   OR NEW.appointed_by_user_id IS DISTINCT FROM OLD.appointed_by_user_id
                   OR NEW.appointed_by_founder_id IS DISTINCT FROM OLD.appointed_by_founder_id
                   OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
                    RAISE EXCEPTION
                        'Founder recovery update may only soft-remove an existing faculty_coordinator role'
                        USING ERRCODE = 'check_violation';
                END IF;

                IF OLD.role <> 'faculty_coordinator'
                   OR OLD.removed_at IS NOT NULL
                   OR NEW.removed_at IS NULL
                   OR NEW.removed_by_user_id IS NOT NULL
                   OR NEW.removed_by_founder_id IS NULL
                   OR NEW.removed_by_founder_id::text IS DISTINCT FROM NULLIF(current_setting('app.current_user_id', true), '') THEN
                    RAISE EXCEPTION
                        'Founder recovery update must stamp removed_at and removed_by_founder_id for the active founder'
                        USING ERRCODE = 'check_violation';
                END IF;
            END IF;

            RETURN NEW;
        END;
        $$;
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_club_roles_founder_recovery_immutable
        BEFORE UPDATE ON club_roles
        FOR EACH ROW
        EXECUTE FUNCTION public.validate_club_roles_founder_recovery_update();
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_club_roles_founder_recovery_immutable ON club_roles;")
    op.execute("DROP FUNCTION IF EXISTS public.validate_club_roles_founder_recovery_update();")

    op.execute("DROP POLICY IF EXISTS club_roles_founder_recovery_update ON club_roles;")
    op.execute("DROP POLICY IF EXISTS club_roles_founder_recovery_insert ON club_roles;")
    op.execute("DROP POLICY IF EXISTS club_roles_founder_recovery_select ON club_roles;")
    op.execute("DROP POLICY IF EXISTS clubs_founder_recovery_select ON clubs;")

    op.execute("DROP FUNCTION IF EXISTS public.is_active_founder_recovery(uuid);")

    for table in STAGE2_RLS_TABLES:
        op.execute(f"DROP POLICY IF EXISTS {table}_college_isolation ON {table};")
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
