"""FastAPI dependencies enforcing JWT validation, live session checks, and PostgreSQL RLS."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.core.database import get_db, set_rls_context
from app.core.security import decode_access_token
from app.models.stage1 import College, User, UserSession

bearer_scheme = HTTPBearer(auto_error=False)


def _unauthorized(detail: str = "Authentication required") -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    if credentials is None or not credentials.credentials:
        raise _unauthorized()

    try:
        payload = decode_access_token(credentials.credentials)
        user_id = UUID(payload["sub"])
        session_id = UUID(payload["sid"])
        role = str(payload["role"])
        college_id_str = payload.get("college_id")
        college_id = UUID(college_id_str) if college_id_str else None
    except (jwt.InvalidTokenError, ValueError, KeyError):
        raise _unauthorized("Invalid or expired access token")

    # Bind RLS context BEFORE reading user rows.
    set_rls_context(
        db,
        college_id=college_id,
        is_founder=(role == "founder"),
        current_user_id=user_id,
        current_user_role=role,
    )

    session_row = (
        db.query(UserSession)
        .filter(UserSession.id == session_id, UserSession.user_id == user_id)
        .first()
    )
    now = datetime.now(UTC)
    if (
        session_row is None
        or session_row.revoked_at is not None
        or (session_row.expires_at if session_row.expires_at.tzinfo else session_row.expires_at.replace(tzinfo=UTC)) <= now
    ):
        raise _unauthorized("Session expired or revoked")

    user = db.query(User).filter(User.id == user_id).first()
    if user is None:
        raise _unauthorized("Account not found")

    if user.status in ("disabled", "graduated", "pending_activation"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Account is {user.status}. Please contact CampusLine support.",
        )

    # Re-bind with authoritative DB values so stale tokens can never elevate scope.
    set_rls_context(
        db,
        college_id=user.college_id,
        is_founder=(user.role == "founder"),
        current_user_id=user.id,
        current_user_role=user.role,
    )
    session_row.last_used_at = now
    return user


def get_current_session_id(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> UUID:
    if credentials is None or not credentials.credentials:
        raise _unauthorized()
    try:
        payload = decode_access_token(credentials.credentials)
        return UUID(payload["sid"])
    except (jwt.InvalidTokenError, ValueError, KeyError):
        raise _unauthorized()


def get_college_gate_error(db: Session, user: User) -> str | None:
    """Authoritative backend check for college verification & suspension status.

    Returns None when access is allowed, or a user-facing error message when blocked.
    Founders have no college_id and are unaffected.
    """
    if user.role == "founder" or user.college_id is None:
        return None
    college = db.query(College).filter(College.id == user.college_id).first()
    if college is None or not college.is_active:
        return (
            "Your college isn't verified yet. "
            "Access will become available after your institution is verified."
        )
    if college.verification_suspended:
        return (
            "Your college's verification is currently suspended. "
            "Access is temporarily unavailable until verification resumes."
        )
    return None


def require_active_user(
    user: User = Depends(get_current_user),
    db: Session | None = Depends(get_db),
) -> User:
    if isinstance(db, Session):
        college_err = get_college_gate_error(db, user)
        if college_err is not None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=college_err,
            )
    if user.status != "active":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Verification required. Current account status: {user.status}",
        )
    return user


def require_founder(user: User = Depends(get_current_user)) -> User:
    if user.role != "founder" or user.status != "active":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Founder access required",
        )
    return user


def require_college_member(user: User = Depends(require_active_user)) -> User:
    """Allow active student, faculty, or college_admin accounts belonging to a college."""
    if user.role not in ("student", "faculty", "college_admin") or user.college_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Active college member account required",
        )
    return user


def require_student(user: User = Depends(require_active_user)) -> User:
    """Allow only active student accounts belonging to a college."""
    if user.role != "student" or user.college_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Student account required",
        )
    return user


def require_college_admin(user: User = Depends(require_active_user)) -> User:
    """Allow only active primary/additional college_admin accounts scoped to their college."""
    if user.role != "college_admin" or user.college_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="College administrator account required",
        )
    return user


def require_faculty_or_admin(user: User = Depends(require_active_user)) -> User:
    """Allow active faculty or college_admin accounts belonging to a college."""
    if user.role not in ("faculty", "college_admin") or user.college_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Faculty or college administrator account required",
        )
    return user


# Backwards-compatible alias while routes transition from legacy naming
require_faculty_mgmt = require_faculty_or_admin
