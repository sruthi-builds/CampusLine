"""Stage 3 SQLAlchemy models: events, teams, registrations, payments, waitlists, sheets, QR, OD."""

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

JSONType = JSON().with_variant(JSONB(), "postgresql")

EVENT_REGISTRATION_STATUSES = (
    "pending_payment",
    "confirmed",
    "waitlisted",
    "waitlist_offered",
    "cancelled",
    "refunded",
    "expired",
)
PAYMENT_STATUSES = ("created", "paid", "failed", "refunded", "expired")
WAITLIST_OFFER_STATUSES = ("offered", "accepted", "expired", "cancelled")


def utcnow() -> datetime:
    return datetime.now(UTC)


class Event(Base):
    __tablename__ = "events"
    __table_args__ = (
        UniqueConstraint("college_id", "id", name="uq_events_college_id_id"),
        CheckConstraint("capacity >= 1", name="ck_events_capacity_pos"),
        CheckConstraint("price_paise >= 0", name="ck_events_price_nonneg"),
        CheckConstraint("team_min_size >= 1 AND team_max_size >= team_min_size", name="ck_events_team_sizes"),
        CheckConstraint("end_at > start_at", name="ck_events_time_order"),
        CheckConstraint("delivery_mode IN ('offline', 'online', 'hybrid')", name="ck_events_delivery_mode"),
        ForeignKeyConstraint(
            ["college_id", "club_id"],
            ["clubs.college_id", "clubs.id"],
            name="fk_events_college_club",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "created_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_events_college_creator",
            ondelete="RESTRICT",
        ),
        Index("ix_events_college_start", "college_id", "start_at"),
        Index("ix_events_club_start", "club_id", "start_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    club_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    parent_event_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("events.id", ondelete="SET NULL"), index=True)
    title: Mapped[str] = mapped_column(String(180), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    category: Mapped[str] = mapped_column(String(64), nullable=False, default="General")
    venue: Mapped[str] = mapped_column(String(200), nullable=False, default="TBD")
    delivery_mode: Mapped[str] = mapped_column(String(16), nullable=False, default="offline")
    eligibility_text: Mapped[str] = mapped_column(Text, nullable=False, default="")
    conflict_override_reason: Mapped[str | None] = mapped_column(Text)
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    capacity: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    price_paise: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    currency: Mapped[str] = mapped_column(String(8), nullable=False, default="INR")
    is_team_event: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    team_min_size: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    team_max_size: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    waitlist_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    od_eligible: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    refund_allowed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    refund_cutoff_hours: Mapped[int] = mapped_column(Integer, nullable=False, default=24)
    is_published: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    is_cancelled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    accent_color: Mapped[str | None] = mapped_column(String(16))
    form_schema_json: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    poster_file_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("encrypted_files.id", ondelete="SET NULL"))
    tags_json: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    external_reg_url: Mapped[str | None] = mapped_column(String(500))
    reg_open_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reg_close_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class EventBookmark(Base):
    __tablename__ = "event_bookmarks"
    __table_args__ = (
        ForeignKeyConstraint(
            ["college_id", "event_id"],
            ["events.college_id", "events.id"],
            name="fk_event_bookmarks_college_event",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_event_bookmarks_college_user",
            ondelete="CASCADE",
        ),
    )

    event_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, index=True)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class EventTeam(Base):
    __tablename__ = "event_teams"
    __table_args__ = (
        UniqueConstraint("college_id", "id", name="uq_event_teams_college_id_id"),
        UniqueConstraint("event_id", "name", name="uq_event_teams_event_name"),
        ForeignKeyConstraint(
            ["college_id", "event_id"],
            ["events.college_id", "events.id"],
            name="fk_event_teams_college_event",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "leader_user_id"],
            ["users.college_id", "users.id"],
            name="fk_event_teams_college_leader",
            ondelete="CASCADE",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    event_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    leader_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    invite_code: Mapped[str] = mapped_column(String(24), nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class EventTeamMember(Base):
    __tablename__ = "event_team_members"
    __table_args__ = (
        UniqueConstraint("event_id", "user_id", name="uq_event_team_members_event_user"),
        ForeignKeyConstraint(
            ["college_id", "team_id"],
            ["event_teams.college_id", "event_teams.id"],
            name="fk_event_team_members_college_team",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "event_id"],
            ["events.college_id", "events.id"],
            name="fk_event_team_members_college_event",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_event_team_members_college_user",
            ondelete="CASCADE",
        ),
    )

    team_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, index=True)
    event_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class EventRegistration(Base):
    __tablename__ = "event_registrations"
    __table_args__ = (
        UniqueConstraint("college_id", "id", name="uq_event_registrations_college_id_id"),
        CheckConstraint(
            "status IN ('pending_payment', 'confirmed', 'waitlisted', 'waitlist_offered', 'cancelled', 'refunded', 'expired')",
            name="ck_event_registrations_status",
        ),
        ForeignKeyConstraint(
            ["college_id", "event_id"],
            ["events.college_id", "events.id"],
            name="fk_event_registrations_college_event",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_event_registrations_college_user",
            ondelete="CASCADE",
        ),
        Index(
            "uq_event_reg_active_user",
            "event_id",
            "user_id",
            unique=True,
            postgresql_where=text("status IN ('pending_payment', 'confirmed', 'waitlisted', 'waitlist_offered')"),
            sqlite_where=text("status IN ('pending_payment', 'confirmed', 'waitlisted', 'waitlist_offered')"),
        ),
        Index("ix_event_reg_event_status", "event_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    event_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    team_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, index=True)
    status: Mapped[str] = mapped_column(String(24), nullable=False)
    answers_json: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    sheet_notes: Mapped[str | None] = mapped_column(Text)
    reservation_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    amount_paise: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    od_marked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class PaymentOrder(Base):
    __tablename__ = "payment_orders"
    __table_args__ = (
        CheckConstraint(
            "status IN ('created', 'paid', 'failed', 'refunded', 'expired')",
            name="ck_payment_orders_status",
        ),
        CheckConstraint("amount_paise >= 0", name="ck_payment_orders_amount_nonneg"),
        ForeignKeyConstraint(
            ["college_id", "registration_id"],
            ["event_registrations.college_id", "event_registrations.id"],
            name="fk_payment_orders_college_reg",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_payment_orders_college_user",
            ondelete="CASCADE",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    registration_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    provider: Mapped[str] = mapped_column(String(24), nullable=False, default="razorpay_test")
    provider_order_id: Mapped[str] = mapped_column(String(120), nullable=False, unique=True)
    provider_payment_id: Mapped[str | None] = mapped_column(String(120), unique=True)
    amount_paise: Mapped[int] = mapped_column(Integer, nullable=False)
    currency: Mapped[str] = mapped_column(String(8), nullable=False, default="INR")
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="created")
    refund_id: Mapped[str | None] = mapped_column(String(120))
    refunded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class PaymentWebhookEvent(Base):
    """Idempotency ledger ensuring duplicate webhooks are processed at most once."""

    __tablename__ = "payment_webhook_events"

    event_key: Mapped[str] = mapped_column(String(160), primary_key=True)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    provider_event_type: Mapped[str] = mapped_column(String(80), nullable=False)
    payload_json: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    processed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class WaitlistOffer(Base):
    __tablename__ = "waitlist_offers"
    __table_args__ = (
        CheckConstraint(
            "status IN ('offered', 'accepted', 'expired', 'cancelled')",
            name="ck_waitlist_offers_status",
        ),
        ForeignKeyConstraint(
            ["college_id", "event_id"],
            ["events.college_id", "events.id"],
            name="fk_waitlist_offers_college_event",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "registration_id"],
            ["event_registrations.college_id", "event_registrations.id"],
            name="fk_waitlist_offers_college_reg",
            ondelete="CASCADE",
        ),
        Index(
            "uq_waitlist_offer_active_reg",
            "registration_id",
            unique=True,
            postgresql_where=text("status = 'offered'"),
            sqlite_where=text("status = 'offered'"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    event_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    registration_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="offered")
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class RegistrationSheetVersion(Base):
    """Immutable snapshots of non-financial registration sheet columns for safe restore."""

    __tablename__ = "registration_sheet_versions"
    __table_args__ = (
        UniqueConstraint("event_id", "version_number", name="uq_reg_sheet_version"),
        ForeignKeyConstraint(
            ["college_id", "event_id"],
            ["events.college_id", "events.id"],
            name="fk_reg_sheet_versions_college_event",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "created_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_reg_sheet_versions_college_creator",
            ondelete="RESTRICT",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    event_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    version_number: Mapped[int] = mapped_column(Integer, nullable=False)
    snapshot_json: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    note: Mapped[str | None] = mapped_column(String(240))
    created_by_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class QrTicket(Base):
    __tablename__ = "qr_tickets"
    __table_args__ = (
        UniqueConstraint("registration_id", name="uq_qr_tickets_reg"),
        ForeignKeyConstraint(
            ["college_id", "event_id"],
            ["events.college_id", "events.id"],
            name="fk_qr_tickets_college_event",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "registration_id"],
            ["event_registrations.college_id", "event_registrations.id"],
            name="fk_qr_tickets_college_reg",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "user_id"],
            ["users.college_id", "users.id"],
            name="fk_qr_tickets_college_user",
            ondelete="CASCADE",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    event_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    registration_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    qr_payload: Mapped[str] = mapped_column(String(256), nullable=False, unique=True)
    is_revoked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    issued_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class AttendanceSession(Base):
    __tablename__ = "attendance_sessions"
    __table_args__ = (
        UniqueConstraint("college_id", "id", name="uq_attendance_sessions_college_id_id"),
        ForeignKeyConstraint(
            ["college_id", "event_id"],
            ["events.college_id", "events.id"],
            name="fk_attendance_sessions_college_event",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "created_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_attendance_sessions_college_creator",
            ondelete="RESTRICT",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    event_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    is_open: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AttendanceRecord(Base):
    __tablename__ = "attendance_records"
    __table_args__ = (
        UniqueConstraint("session_id", "registration_id", name="uq_attendance_session_reg"),
        ForeignKeyConstraint(
            ["college_id", "session_id"],
            ["attendance_sessions.college_id", "attendance_sessions.id"],
            name="fk_attendance_records_college_session",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "registration_id"],
            ["event_registrations.college_id", "event_registrations.id"],
            name="fk_attendance_records_college_reg",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["college_id", "scanned_by_user_id"],
            ["users.college_id", "users.id"],
            name="fk_attendance_records_college_scanner",
            ondelete="RESTRICT",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    session_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    registration_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    scanned_by_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    method: Mapped[str] = mapped_column(String(16), nullable=False, default="qr")
    scanned_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class AttendanceRejection(Base):
    __tablename__ = "attendance_rejections"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("events.id", ondelete="CASCADE"), nullable=False, index=True)
    session_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("attendance_sessions.id", ondelete="CASCADE"))
    scanned_by_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    reason: Mapped[str] = mapped_column(String(200), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class EventScanner(Base):
    """Explicit event-level QR scanning duty assignment (never auto-granted to vertical members or college_admin)."""

    __tablename__ = "event_scanners"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    event_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("events.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    assigned_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
