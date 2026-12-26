"""Bootstrap restricted PostgreSQL runtime role (`campusline_app`) with NOBYPASSRLS.

Run once after `alembic upgrade head` using DATABASE_MIGRATION_URL:
    python -m app.bootstrap_db
"""

from __future__ import annotations

from sqlalchemy import create_engine, text
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import get_settings


def bootstrap_runtime_role() -> None:
    settings = get_settings()
    if not settings.app_db_role_password or settings.app_db_role_password.startswith("CHANGE_ME"):
        raise RuntimeError(
            "Set APP_DB_ROLE_PASSWORD in backend/.env before bootstrapping campusline_app."
        )

    engine = create_engine(settings.database_migration_url, isolation_level="AUTOCOMMIT", future=True)
    pwd = settings.app_db_role_password.replace("'", "''")

    try:
        with engine.connect() as conn:
            exists = conn.execute(
                text("SELECT 1 FROM pg_roles WHERE rolname = 'campusline_app'")
            ).scalar()
            if not exists:
                conn.execute(
                    text(
                        f"CREATE ROLE campusline_app LOGIN PASSWORD '{pwd}' "
                        "NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;"
                    )
                )
                print("Created restricted role: campusline_app (NOBYPASSRLS)")
            else:
                conn.execute(
                    text(
                        f"ALTER ROLE campusline_app LOGIN PASSWORD '{pwd}' "
                        "NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;"
                    )
                )
                print("Updated restricted role: campusline_app (NOBYPASSRLS)")

            conn.execute(text("GRANT USAGE ON SCHEMA public TO campusline_app;"))
            conn.execute(
                text("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO campusline_app;")
            )
            conn.execute(
                text("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO campusline_app;")
            )
            conn.execute(
                text(
                    "ALTER DEFAULT PRIVILEGES IN SCHEMA public "
                    "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO campusline_app;"
                )
            )
            conn.execute(
                text(
                    """
                    DO $$
                    BEGIN
                        IF EXISTS (
                            SELECT 1
                            FROM pg_proc p
                            JOIN pg_namespace n ON n.oid = p.pronamespace
                            WHERE n.nspname = 'public'
                              AND p.proname = 'is_active_founder_recovery'
                        ) THEN
                            REVOKE ALL ON FUNCTION public.is_active_founder_recovery(uuid) FROM PUBLIC;
                            GRANT EXECUTE ON FUNCTION public.is_active_founder_recovery(uuid) TO campusline_app;
                        END IF;
                    END;
                    $$;
                    """
                )
            )
            print("Granted DML privileges on public schema tables to campusline_app.")
    except SQLAlchemyError as exc:
        # Never re-raise raw SQLAlchemy error text that could echo SQL containing the role password.
        raise RuntimeError(
            f"Database bootstrap failed ({type(exc).__name__}). Verify PostgreSQL connectivity and credentials."
        ) from None


if __name__ == "__main__":
    bootstrap_runtime_role()
