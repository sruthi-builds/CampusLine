"""Stage 2A SQLAlchemy models: clubs, roles, follows, applications, handovers, visits.

Design guarantees:
- Strictly college-scoped with college-aware composite foreign keys referencing
  `users(college_id, id)` and `clubs(college_id, id)`.
- Official membership (`club_roles`) strictly requires an approved `club_applications` row;
  there is intentionally NO open-joining toggle on `clubs`.
- Following (`club_follows`) is completely separate from membership (`club_roles`).
- Custom role titles (e.g. President, Secretary, Treasurer) are purely descriptive labels
  and NEVER grant permissions on their own.
- `permissions_json` is strictly restricted to `{}` for ALL roles (including `student_coordinator`)
  until explicitly reviewed permission flags are introduced in a later migration.
- Founder overrides use dedicated nullable `appointed_by_founder_id` / `removed_by_founder_id`
  columns (mutually exclusive with the college-scoped `*_by_user_id` composite FK columns) so
  ordinary actors stay DB-locked to the club's college while founders (`college_id IS NULL`) can
  still be audited accurately without ever being allowed as club members.
- Historical role, application, and handover records are preserved (soft-removal via `removed_at`).
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

# Use native JSONB on PostgreSQL (enables key-check constraints) and JSON on SQLite unit harnesses.
JSONType = JSON().with_variant(JSONB(), "postgresql")

CLUB_ROLES = (
    "faculty_coordinator",
    "faculty_advisor",
    "club_head",
    "senior_core",
    "junior_core",
    "custom",
    "member",
)
CLUB_JOINING_MODES = ("open", "application")
STUDENT_GRADUATION_REVOKED_ROLES = ("club_head", "senior_core", "junior_core", "custom", "member")
APPLICATION_STATUSES = ("pending", "approved", "rejected", "withdrawn")
HANDOVER_STATUSES = ("pending", "accepted", "declined", "cancelled")


def utcnow() -> datetime:
    return datetime.now(UTC)


class Club(Base):
    __tablename__ = "clubs"
    __table_args__ = (
        CheckConstraint(
            "joining_mode IN ('open', 'application')",
            name="ck_clubs_joining_mode",
        ),
        CheckConstraint(
            "approval_status IN ('pending_approval', 'approved', 'rejected')",
            name="ck_clubs_approval_status",
        ),
        UniqueConstraint("college_id", "slug", name="uq_clubs_college_slug"),
        UniqueConstraint("college_id", "id", name="uq_clubs_college_id_id"),
        ForeignKeyConstraint(
            ["college_id", "created_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_clubs_college_creator",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["college_id", "logo_file_id"],
            ["encrypted_files.college_id", "encrypted_files.id"],
            name="fk_clubs_college_logo",
            ondelete="RESTRICT",
        ),
        Index("ix_clubs_college_active", "college_id", "is_active"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    slug: Mapped[str] = mapped_column(String(100), nullable=False)
    short_tagline: Mapped[str | None] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    category: Mapped[str] = mapped_column(String(64), nullable=False, default="General")
    logo_file_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    ticket_color: Mapped[str | None] = mapped_column(String(16))
    application_form_json: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    designated_club_head_ids_json: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    joining_mode: Mapped[str] = mapped_column(String(16), nullable=False, default="application")
    payments_disabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    max_faculty_coordinators: Mapped[int | None] = mapped_column(Integer)
    max_student_coordinators: Mapped[int | None] = mapped_column(Integer)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    approval_status: Mapped[str] = mapped_column(String(20), nullable=False, default="approved")
    verticals_configured_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    verticals_configured_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_by_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )


class ClubRole(Base):
    __tablename__ = "club_roles"
    __table_args__ = (
        CheckConstraint(
            "role IN ('faculty_coordinator', 'faculty_advisor', 'club_head', 'senior_core', 'junior_core', 'custom', 'member')",
            name="ck_club_roles_role",
        ),
        CheckConstraint(
            "NOT (appointed_by_user_id IS NOT NULL AND appointed_by_founder_id IS NOT NULL)",
            name="ck_club_roles_single_appointer_kind",
        ),
        CheckConstraint(
            "NOT (removed_by_user_id IS NOT NULL AND removed_by_founder_id IS NOT NULL)",
            name="ck_club_roles_single_remover_kind",
        ),
        ForeignKeyConstraint(
            ["college_id", "club_id"],
            ["clubs.college_id", "clubs.id"],
            name="fk_club_roles_college_club",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_roles_college_user",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "appointed_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_roles_college_appointer",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["college_id", "removed_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_roles_college_remover",
            ondelete="RESTRICT",
        ),
        Index(
            "uq_club_roles_active",
            "club_id",
            "user_id",
            "role",
            unique=True,
            postgresql_where=text("removed_at IS NULL"),
            sqlite_where=text("removed_at IS NULL"),
        ),
        Index(
            "ix_club_roles_club_active_role",
            "club_id",
            "role",
            postgresql_where=text("removed_at IS NULL"),
            sqlite_where=text("removed_at IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    club_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    role: Mapped[str] = mapped_column(String(24), nullable=False)
    # Descriptive display label only — NEVER grants permissions.
    custom_title: Mapped[str | None] = mapped_column(String(80))
    # Strictly `{}` for ALL roles until explicit flags are approved in a later migration.
    permissions_json: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    appointed_by_user_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    appointed_by_founder_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT")
    )
    removed_by_user_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    removed_by_founder_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT")
    )
    removal_reason: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ClubFollow(Base):
    """Unlimited club follows — strictly separate from official club membership (`club_roles`)."""

    __tablename__ = "club_follows"
    __table_args__ = (
        ForeignKeyConstraint(
            ["college_id", "club_id"],
            ["clubs.college_id", "clubs.id"],
            name="fk_club_follows_college_club",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_follows_college_user",
            ondelete="CASCADE",
        ),
    )

    club_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, index=True)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class ClubApplication(Base):
    """Official membership request — required for becoming a club member."""

    __tablename__ = "club_applications"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'approved', 'rejected', 'withdrawn')",
            name="ck_club_applications_status",
        ),
        ForeignKeyConstraint(
            ["college_id", "club_id"],
            ["clubs.college_id", "clubs.id"],
            name="fk_club_applications_college_club",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_applications_college_user",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "reviewed_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_applications_college_reviewer",
            ondelete="RESTRICT",
        ),
        Index(
            "uq_club_applications_pending",
            "club_id",
            "user_id",
            unique=True,
            postgresql_where=text("status = 'pending'"),
            sqlite_where=text("status = 'pending'"),
        ),
        Index("ix_club_applications_club_status", "club_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    club_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    answers_json: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    reviewed_by_user_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    review_note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ClubHandover(Base):
    """Faculty coordinator handover record (sole coordinator cannot leave before acceptance)."""

    __tablename__ = "club_handovers"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'accepted', 'declined', 'cancelled')",
            name="ck_club_handovers_status",
        ),
        CheckConstraint("from_user_id <> to_user_id", name="ck_club_handovers_distinct_users"),
        ForeignKeyConstraint(
            ["college_id", "club_id"],
            ["clubs.college_id", "clubs.id"],
            name="fk_club_handovers_college_club",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "from_user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_handovers_college_from_user",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "to_user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_handovers_college_to_user",
            ondelete="CASCADE",
        ),
        Index(
            "uq_club_handovers_pending",
            "club_id",
            "from_user_id",
            unique=True,
            postgresql_where=text("status = 'pending'"),
            sqlite_where=text("status = 'pending'"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    club_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    from_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    to_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ClubVisit(Base):
    """Tracks recently visited clubs per user for ticket-counter ordering."""

    __tablename__ = "club_visits"
    __table_args__ = (
        ForeignKeyConstraint(
            ["college_id", "club_id"],
            ["clubs.college_id", "clubs.id"],
            name="fk_club_visits_college_club",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_club_visits_college_user",
            ondelete="CASCADE",
        ),
        Index("ix_club_visits_user_recent", "user_id", "last_visited_at"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    club_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, index=True)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    last_visited_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )


class ClubRoleInvitation(Base):
    __tablename__ = "club_role_invitations"
    __table_args__ = (
        CheckConstraint(
            "role IN ('faculty_coordinator', 'faculty_advisor', 'club_head', 'senior_core', 'junior_core', 'custom')",
            name="ck_club_role_inv_role",
        ),
        CheckConstraint("status IN ('pending', 'accepted', 'declined', 'cancelled', 'expired')", name="ck_club_role_inv_status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    club_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("clubs.id", ondelete="CASCADE"), nullable=False)
    from_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    to_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    role: Mapped[str] = mapped_column(String(24), nullable=False)
    custom_title: Mapped[str | None] = mapped_column(String(80))
    note: Mapped[str | None] = mapped_column(Text)
    permissions_json: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ClubTeam(Base):
    __tablename__ = "club_teams"
    __table_args__ = (
        UniqueConstraint("club_id", "name", name="uq_club_teams_club_name"),
        UniqueConstraint("college_id", "id", name="uq_club_teams_college_id_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    club_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("clubs.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    forum_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("forums.id", ondelete="SET NULL"))
    parent_vertical_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("club_teams.id", ondelete="SET NULL"))
    created_by_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class ClubTeamMember(Base):
    __tablename__ = "club_team_members"
    __table_args__ = (
        CheckConstraint("status IN ('invited', 'accepted', 'declined', 'removed')", name="ck_club_team_members_status"),
    )

    team_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("club_teams.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="invited")
    position: Mapped[str] = mapped_column(String(64), nullable=False, default="vertical_member")
    permissions_json: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    invited_by_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
