"""SQLAlchemy 2 engine, session factory, and PostgreSQL RLS context helpers."""

from __future__ import annotations

from collections.abc import Generator
from contextlib import contextmanager
from uuid import UUID

from sqlalchemy import create_engine, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import get_settings


class Base(DeclarativeBase):
    pass


def _make_engine(url: str):
    return create_engine(
        url,
        pool_pre_ping=True,
        pool_size=10,
        max_overflow=20,
        future=True,
    )


_settings = get_settings()
engine = _make_engine(_settings.database_url)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def set_rls_context(
    db: Session,
    *,
    college_id: UUID | str | None = None,
    is_founder: bool = False,
    current_user_id: UUID | str | None = None,
    is_system: bool = False,
) -> None:
    """Bind transaction-local GUCs read by PostgreSQL Row-Level Security policies.

    Using SET LOCAL (is_local=true) guarantees the values clear automatically when the
    transaction ends, preventing context leaks across pooled connections.
    """
    if db.bind is None or db.bind.dialect.name != "postgresql":
        return

    college_val = str(college_id) if college_id else ""
    user_val = str(current_user_id) if current_user_id else ""
    founder_val = "true" if is_founder else "false"
    system_val = "true" if is_system else "false"

    db.execute(
        text(
            """
            SELECT
                set_config('app.current_college_id', :college_id, true),
                set_config('app.is_founder', :is_founder, true),
                set_config('app.current_user_id', :user_id, true),
                set_config('app.is_system', :is_system, true)
            """
        ),
        {
            "college_id": college_val,
            "is_founder": founder_val,
            "user_id": user_val,
            "is_system": system_val,
        },
    )


@contextmanager
def temporary_system_rls_context(db: Session) -> Generator[None, None, None]:
    """Temporarily scope transaction-local PostgreSQL RLS GUCs to system context.

    Snapshots all four RLS settings before setting `app.is_system = 'true'` (is_local=true)
    and restores the exact previous values in `finally:` so system access cannot leak to
    subsequent statements in the same transaction or across pooled connections.
    """
    if db.bind is None or db.bind.dialect.name != "postgresql":
        yield
        return

    prev_college_id, prev_is_founder, prev_user_id, prev_is_system = db.execute(
        text(
            """
            SELECT
                COALESCE(current_setting('app.current_college_id', true), ''),
                COALESCE(current_setting('app.is_founder', true), ''),
                COALESCE(current_setting('app.current_user_id', true), ''),
                COALESCE(current_setting('app.is_system', true), '')
            """
        )
    ).one()

    db.execute(
        text(
            """
            SELECT
                set_config('app.current_college_id', '', true),
                set_config('app.is_founder', 'false', true),
                set_config('app.current_user_id', '', true),
                set_config('app.is_system', 'true', true)
            """
        )
    )
    active_exc = False
    try:
        yield
    except BaseException:
        active_exc = True
        raise
    finally:
        # Restore strictly whenever the session transaction is still active — including after
        # non-DB Python exceptions (e.g. HTTPException / ValueError) that may be caught by the
        # caller without rolling back. If a DB error aborted the transaction, swallow only the
        # restore error when an exception is already propagating so rollback clears SET LOCAL GUCs
        # without masking the root cause.
        if db.is_active:
            try:
                db.execute(
                    text(
                        """
                        SELECT
                            set_config('app.current_college_id', :college_id, true),
                            set_config('app.is_founder', :is_founder, true),
                            set_config('app.current_user_id', :user_id, true),
                            set_config('app.is_system', :is_system, true)
                        """
                    ),
                    {
                        "college_id": prev_college_id,
                        "is_founder": prev_is_founder,
                        "user_id": prev_user_id,
                        "is_system": prev_is_system,
                    },
                )
            except Exception:
                if not active_exc:
                    raise


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
