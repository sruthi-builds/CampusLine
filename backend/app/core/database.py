"""SQLAlchemy 2 engine, session factory, and PostgreSQL RLS context helpers."""

from __future__ import annotations

from collections.abc import Generator
from contextlib import contextmanager
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import create_engine, event, text
from sqlalchemy.exc import OperationalError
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


def _apply_rls_gucs(target, ctx: dict[str, str]) -> None:
    target.execute(
        text(
            """
            SELECT
                set_config('app.current_college_id', :college_id, true),
                set_config('app.is_founder', :is_founder, true),
                set_config('app.current_user_id', :user_id, true),
                set_config('app.is_system', :is_system, true),
                set_config('app.recovery_club_id', :recovery_club_id, true),
                set_config('app.current_user_role', :user_role, true)
            """
        ),
        ctx,
    )


@event.listens_for(Session, "after_begin")
def _reapply_rls_on_new_transaction(session: Session, transaction, connection) -> None:
    """Re-apply session-scoped RLS context as SET LOCAL whenever a new transaction begins
    (e.g. immediately after `db.commit()` inside a multi-step route handler or worker)."""
    ctx = session.info.get("rls_context")
    if ctx is None or connection.dialect.name != "postgresql":
        return
    if transaction.nested:
        # SAVEPOINTs inherit outer transaction GUCs; never overwrite temporary_system/recovery contexts.
        return
    if session.info.get("_rls_applying"):
        return
    session.info["_rls_applying"] = True
    try:
        _apply_rls_gucs(connection, ctx)
    finally:
        session.info["_rls_applying"] = False


def set_rls_context(
    db: Session,
    *,
    college_id: UUID | str | None = None,
    is_founder: bool = False,
    current_user_id: UUID | str | None = None,
    is_system: bool = False,
    recovery_club_id: UUID | str | None = None,
    current_user_role: str | None = None,
) -> None:
    """Bind transaction-local GUCs read by PostgreSQL Row-Level Security policies.

    Using SET LOCAL (is_local=true) guarantees the values clear automatically when the
    transaction ends, preventing context leaks across pooled connections. The session
    context is also stored on `db.info['rls_context']` so any new transaction started on
    this same `Session` after `db.commit()` re-applies the authoritative GUCs automatically.
    """
    ctx = {
        "college_id": str(college_id) if college_id else "",
        "is_founder": "true" if is_founder else "false",
        "user_id": str(current_user_id) if current_user_id else "",
        "is_system": "true" if is_system else "false",
        "recovery_club_id": str(recovery_club_id) if recovery_club_id else "",
        "user_role": current_user_role or "",
    }
    db.info["rls_context"] = ctx
    if db.bind is None or db.bind.dialect.name != "postgresql":
        return

    db.info["_rls_applying"] = True
    try:
        _apply_rls_gucs(db, ctx)
    finally:
        db.info["_rls_applying"] = False


def _snapshot_rls_guccs(db: Session) -> tuple[str, str, str, str, str, str]:
    row = db.execute(
        text(
            """
            SELECT
                COALESCE(current_setting('app.current_college_id', true), ''),
                COALESCE(current_setting('app.is_founder', true), ''),
                COALESCE(current_setting('app.current_user_id', true), ''),
                COALESCE(current_setting('app.is_system', true), ''),
                COALESCE(current_setting('app.recovery_club_id', true), ''),
                COALESCE(current_setting('app.current_user_role', true), '')
            """
        )
    ).one()
    return (row[0], row[1], row[2], row[3], row[4], row[5])


def _restore_rls_gucs(db: Session, snapshot: tuple[str, str, str, str, str, str], *, active_exc: bool) -> None:
    if not db.is_active:
        return
    try:
        db.execute(
            text(
                """
                SELECT
                    set_config('app.current_college_id', :college_id, true),
                    set_config('app.is_founder', :is_founder, true),
                    set_config('app.current_user_id', :user_id, true),
                    set_config('app.is_system', :is_system, true),
                    set_config('app.recovery_club_id', :recovery_club_id, true),
                    set_config('app.current_user_role', :user_role, true)
                """
            ),
            {
                "college_id": snapshot[0],
                "is_founder": snapshot[1],
                "user_id": snapshot[2],
                "is_system": snapshot[3],
                "recovery_club_id": snapshot[4],
                "user_role": snapshot[5],
            },
        )
    except Exception:
        if not active_exc:
            raise


@contextmanager
def temporary_system_rls_context(db: Session) -> Generator[None, None, None]:
    """Temporarily scope transaction-local PostgreSQL RLS GUCs to system context.

    Snapshots all five RLS settings before setting `app.is_system = 'true'` (is_local=true)
    and restores the exact previous values in `finally:` so system access cannot leak to
    subsequent statements in the same transaction or across pooled connections.
    """
    if db.bind is None or db.bind.dialect.name != "postgresql":
        yield
        return

    snapshot = _snapshot_rls_guccs(db)

    db.execute(
        text(
            """
            SELECT
                set_config('app.current_college_id', '', true),
                set_config('app.is_founder', 'false', true),
                set_config('app.current_user_id', '', true),
                set_config('app.is_system', 'true', true),
                set_config('app.recovery_club_id', '', true),
                set_config('app.current_user_role', '', true)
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
        # caller without rolling back.
        _restore_rls_gucs(db, snapshot, active_exc=active_exc)


@contextmanager
def temporary_founder_recovery_rls_context(
    db: Session,
    *,
    founder_user_id: UUID,
    club_id: UUID,
) -> Generator[None, None, None]:
    """Scope transaction-local PostgreSQL RLS to single-club founder coordinator recovery.

    Never grants access to `club_applications`, `club_handovers`, `club_follows`,
    `club_visits`, or non-`faculty_coordinator` rows in `club_roles`.
    """
    if db.bind is None or db.bind.dialect.name != "postgresql":
        yield
        return

    snapshot = _snapshot_rls_guccs(db)

    db.execute(
        text(
            """
            SELECT
                set_config('app.current_college_id', '', true),
                set_config('app.is_founder', 'true', true),
                set_config('app.current_user_id', :user_id, true),
                set_config('app.is_system', 'false', true),
                set_config('app.recovery_club_id', :club_id, true),
                set_config('app.current_user_role', '', true)
            """
        ),
        {"user_id": str(founder_user_id), "club_id": str(club_id)},
    )
    active_exc = False
    try:
        yield
    except BaseException:
        active_exc = True
        raise
    finally:
        _restore_rls_gucs(db, snapshot, active_exc=active_exc)


def configure_mutation_timeouts(
    db: Session,
    *,
    lock_timeout: str = "3s",
    statement_timeout: str = "10s",
) -> None:
    """Apply transaction-local PostgreSQL lock and statement timeouts before row locks."""
    if db.bind is None or db.bind.dialect.name != "postgresql":
        return
    db.execute(
        text(
            "SELECT set_config('lock_timeout', :lt, true), set_config('statement_timeout', :st, true)"
        ),
        {"lt": lock_timeout, "st": statement_timeout},
    )


def handle_pg_concurrency_error(db: Session, exc: OperationalError) -> None:
    """Roll back aborted PG transactions on lock timeout (55P03) or deadlock (40P01).

    Raises HTTP 409 Conflict for retryable PG concurrency errors; re-raises everything else
    after ensuring the aborted transaction is rolled back.
    """
    pgcode = getattr(getattr(exc, "orig", None), "sqlstate", None) or getattr(
        getattr(exc, "orig", None), "pgcode", None
    )
    db.rollback()
    if pgcode in ("55P03", "40P01"):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Concurrent update conflict; please retry.",
        ) from None
    raise exc


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
