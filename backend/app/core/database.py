"""SQLAlchemy 2 engine, session factory, and PostgreSQL RLS context helpers."""

from __future__ import annotations

from collections.abc import Generator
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


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
