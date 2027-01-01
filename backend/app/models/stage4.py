"""Stage 4 SQLAlchemy models: forums, invites, messages, DMs, blocks, profiles, teammates, fests."""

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


def utcnow() -> datetime:
    return datetime.now(UTC)


class Forum(Base):
    __tablename__ = "forums"
    __table_args__ = (
        UniqueConstraint("college_id", "id", name="uq_forums_college_id_id"),
        CheckConstraint("visibility IN ('public', 'private_visible', 'private_hidden')", name="ck_forums_visibility"),
        CheckConstraint("posting_policy IN ('everyone', 'admins_only')", name="ck_forums_posting"),
        CheckConstraint(
            "forum_type IN ('general', 'club_members', 'faculty_coordinators', 'faculty_advisors', 'student_coordinators', 'organizing', 'team', 'college_faculty')",
            name="ck_forums_forum_type",
        ),
        ForeignKeyConstraint(["college_id", "club_id"], ["clubs.college_id", "clubs.id"], name="fk_forums_college_club", ondelete="CASCADE"),
        ForeignKeyConstraint(["college_id", "created_by_user_id"], ["users.college_id", "users.id"], name="fk_forums_college_creator", ondelete="RESTRICT"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    club_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    visibility: Mapped[str] = mapped_column(String(24), nullable=False, default="public")
    posting_policy: Mapped[str] = mapped_column(String(20), nullable=False, default="everyone")
    forum_type: Mapped[str] = mapped_column(String(32), nullable=False, default="general")
    team_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, index=True)
    created_by_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class ForumMember(Base):
    __tablename__ = "forum_members"
    __table_args__ = (
        CheckConstraint("role IN ('admin', 'member')", name="ck_forum_members_role"),
        ForeignKeyConstraint(["college_id", "forum_id"], ["forums.college_id", "forums.id"], name="fk_forum_members_college_forum", ondelete="CASCADE"),
        ForeignKeyConstraint(["college_id", "user_id"], ["users.college_id", "users.id"], name="fk_forum_members_college_user", ondelete="CASCADE"),
    )

    forum_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, index=True)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    role: Mapped[str] = mapped_column(String(16), nullable=False, default="member")
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class ForumModerator(Base):
    """Explicit, college-scoped, revocable, audited moderation grant for Open Club Forums."""

    __tablename__ = "forum_moderators"
    __table_args__ = (
        ForeignKeyConstraint(["college_id", "forum_id"], ["forums.college_id", "forums.id"], name="fk_forum_mod_college_forum", ondelete="CASCADE"),
        ForeignKeyConstraint(["college_id", "user_id"], ["users.college_id", "users.id"], name="fk_forum_mod_college_user", ondelete="CASCADE"),
    )

    forum_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    granted_by_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    reason: Mapped[str | None] = mapped_column(Text)
    granted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_by_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))


class ForumInvite(Base):
    __tablename__ = "forum_invites"
    __table_args__ = (
        CheckConstraint("status IN ('pending', 'accepted', 'declined', 'revoked')", name="ck_forum_invites_status"),
        ForeignKeyConstraint(["college_id", "forum_id"], ["forums.college_id", "forums.id"], name="fk_forum_invites_college_forum", ondelete="CASCADE"),
        ForeignKeyConstraint(["college_id", "created_by_user_id"], ["users.college_id", "users.id"], name="fk_forum_invites_college_creator", ondelete="RESTRICT"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    forum_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    code: Mapped[str] = mapped_column(String(32), nullable=False, unique=True)
    target_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    club_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("clubs.id", ondelete="CASCADE"))
    vertical_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("club_teams.id", ondelete="CASCADE"))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    is_revoked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_by_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ChatMessage(Base):
    __tablename__ = "chat_messages"
    __table_args__ = (
        UniqueConstraint("sender_user_id", "client_msg_id", name="uq_chat_msg_client_dedup"),
        ForeignKeyConstraint(["college_id", "sender_user_id"], ["users.college_id", "users.id"], name="fk_chat_messages_college_sender", ondelete="CASCADE"),
        Index("ix_chat_messages_forum_time", "forum_id", "created_at"),
        Index("ix_chat_messages_dm_time", "dm_thread_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    forum_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, index=True)
    dm_thread_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, index=True)
    sender_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    client_msg_id: Mapped[str | None] = mapped_column(String(80))
    body: Mapped[str] = mapped_column(Text, nullable=False)
    attachments_json: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    is_deleted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class DmRequest(Base):
    """Email-style DM request before a 1:1 conversation is activated."""

    __tablename__ = "dm_requests"
    __table_args__ = (
        CheckConstraint("sender_user_id <> recipient_user_id", name="ck_dm_requests_distinct_users"),
        CheckConstraint("status IN ('pending', 'accepted', 'rejected', 'cancelled')", name="ck_dm_requests_status"),
        ForeignKeyConstraint(["college_id", "sender_user_id"], ["users.college_id", "users.id"], name="fk_dm_requests_college_sender", ondelete="CASCADE"),
        ForeignKeyConstraint(["college_id", "recipient_user_id"], ["users.college_id", "users.id"], name="fk_dm_requests_college_recipient", ondelete="CASCADE"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    sender_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    recipient_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    initial_message: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    thread_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("dm_threads.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class DmThread(Base):
    __tablename__ = "dm_threads"
    __table_args__ = (
        UniqueConstraint("college_id", "user_low_id", "user_high_id", name="uq_dm_threads_pair"),
        CheckConstraint("user_low_id < user_high_id", name="ck_dm_threads_ordered"),
        CheckConstraint("status IN ('active', 'closed')", name="ck_dm_threads_status"),
        ForeignKeyConstraint(["college_id", "user_low_id"], ["users.college_id", "users.id"], name="fk_dm_threads_college_low", ondelete="CASCADE"),
        ForeignKeyConstraint(["college_id", "user_high_id"], ["users.college_id", "users.id"], name="fk_dm_threads_college_high", ondelete="CASCADE"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    user_low_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    user_high_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active")
    accepted_request_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("dm_requests.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class UserBlock(Base):
    __tablename__ = "user_blocks"
    __table_args__ = (
        CheckConstraint("blocker_user_id <> blocked_user_id", name="ck_user_blocks_distinct"),
        ForeignKeyConstraint(["college_id", "blocker_user_id"], ["users.college_id", "users.id"], name="fk_user_blocks_college_blocker", ondelete="CASCADE"),
        ForeignKeyConstraint(["college_id", "blocked_user_id"], ["users.college_id", "users.id"], name="fk_user_blocks_college_blocked", ondelete="CASCADE"),
    )

    blocker_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    blocked_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, index=True)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class ExtendedProfile(Base):
    __tablename__ = "extended_profiles"
    __table_args__ = (
        ForeignKeyConstraint(["college_id", "user_id"], ["users.college_id", "users.id"], name="fk_ext_profiles_college_user", ondelete="CASCADE"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    headline: Mapped[str] = mapped_column(String(160), nullable=False, default="")
    bio: Mapped[str] = mapped_column(Text, nullable=False, default="")
    skills_json: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    certifications_json: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    experience_json: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    internships_json: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class TeammatePost(Base):
    __tablename__ = "teammate_posts"
    __table_args__ = (
        UniqueConstraint("college_id", "id", name="uq_teammate_posts_college_id_id"),
        ForeignKeyConstraint(["college_id", "user_id"], ["users.college_id", "users.id"], name="fk_teammate_posts_college_user", ondelete="CASCADE"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    event_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, index=True)
    title: Mapped[str] = mapped_column(String(140), nullable=False)
    looking_for: Mapped[str] = mapped_column(String(240), nullable=False)
    skills_json: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    max_team_size: Mapped[int | None] = mapped_column(Integer)
    is_open: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class TeammateRequest(Base):
    __tablename__ = "teammate_requests"
    __table_args__ = (
        CheckConstraint("status IN ('pending', 'accepted', 'declined')", name="ck_teammate_req_status"),
        UniqueConstraint("post_id", "requester_user_id", name="uq_teammate_req_post_user"),
        ForeignKeyConstraint(["college_id", "post_id"], ["teammate_posts.college_id", "teammate_posts.id"], name="fk_teammate_req_college_post", ondelete="CASCADE"),
        ForeignKeyConstraint(["college_id", "requester_user_id"], ["users.college_id", "users.id"], name="fk_teammate_req_college_user", ondelete="CASCADE"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    post_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    requester_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    note: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class Fest(Base):
    __tablename__ = "fests"
    __table_args__ = (
        UniqueConstraint("college_id", "id", name="uq_fests_college_id_id"),
        CheckConstraint("end_at > start_at", name="ck_fests_time_order"),
        CheckConstraint("reg_close_at IS NULL OR reg_close_at <= end_at", name="ck_fests_reg_close_order"),
        ForeignKeyConstraint(["college_id", "created_by_user_id"], ["users.college_id", "users.id"], name="fk_fests_college_creator", ondelete="RESTRICT"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    reg_close_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    od_per_day: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    max_sub_events_per_club: Mapped[int | None] = mapped_column(Integer)
    is_paid: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    pass_price_paise: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    pass_capacity: Mapped[int] = mapped_column(Integer, nullable=False, default=500)
    is_published: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class FestSubEvent(Base):
    __tablename__ = "fest_sub_events"
    __table_args__ = (
        ForeignKeyConstraint(["college_id", "fest_id"], ["fests.college_id", "fests.id"], name="fk_fest_sub_events_college_fest", ondelete="CASCADE"),
        ForeignKeyConstraint(["college_id", "event_id"], ["events.college_id", "events.id"], name="fk_fest_sub_events_college_event", ondelete="CASCADE"),
    )

    fest_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    event_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    tier: Mapped[str] = mapped_column(String(32), nullable=False, default="standard")


class FestPass(Base):
    __tablename__ = "fest_passes"
    __table_args__ = (
        UniqueConstraint("college_id", "id", name="uq_fest_passes_college_id_id"),
        CheckConstraint("pass_type IN ('common', 'tier', 'choose_n')", name="ck_fest_passes_type"),
        CheckConstraint("capacity >= 1", name="ck_fest_passes_cap"),
        CheckConstraint("price_paise >= 0", name="ck_fest_passes_price"),
        ForeignKeyConstraint(["college_id", "fest_id"], ["fests.college_id", "fests.id"], name="fk_fest_passes_college_fest", ondelete="CASCADE"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    fest_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    pass_type: Mapped[str] = mapped_column(String(16), nullable=False, default="common")
    tier: Mapped[str | None] = mapped_column(String(32))
    max_choices: Mapped[int | None] = mapped_column(Integer)
    price_paise: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    capacity: Mapped[int] = mapped_column(Integer, nullable=False, default=200)


class FestPassPurchase(Base):
    __tablename__ = "fest_pass_purchases"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending_payment', 'confirmed', 'payment_failed', 'cancelled', 'refunded', 'expired')",
            name="ck_fest_pass_purchases_status",
        ),
        Index(
            "uq_fest_pass_user_active",
            "pass_id",
            "user_id",
            unique=True,
            postgresql_where=text("status IN ('pending_payment', 'confirmed')"),
            sqlite_where=text("status IN ('pending_payment', 'confirmed')"),
        ),
        Index(
            "uq_fest_pass_user_idem",
            "college_id",
            "user_id",
            "idempotency_key",
            unique=True,
            postgresql_where=text("idempotency_key IS NOT NULL"),
            sqlite_where=text("idempotency_key IS NOT NULL"),
        ),
        ForeignKeyConstraint(["college_id", "pass_id"], ["fest_passes.college_id", "fest_passes.id"], name="fk_fest_pass_purchases_college_pass", ondelete="CASCADE"),
        ForeignKeyConstraint(["college_id", "user_id"], ["users.college_id", "users.id"], name="fk_fest_pass_purchases_college_user", ondelete="CASCADE"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    pass_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    selected_event_ids_json: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="confirmed")
    amount_paise: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    provider: Mapped[str] = mapped_column(String(24), nullable=False, default="free")
    provider_order_id: Mapped[str | None] = mapped_column(String(120), unique=True)
    provider_payment_id: Mapped[str | None] = mapped_column(String(120), unique=True)
    refund_id: Mapped[str | None] = mapped_column(String(120))
    qr_token: Mapped[str | None] = mapped_column(String(256), unique=True)
    checked_in_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    checked_in_by_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    failure_reason: Mapped[str | None] = mapped_column(String(240))
    idempotency_key: Mapped[str | None] = mapped_column(String(120))
    reservation_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    refunded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class FestCoordinator(Base):
    __tablename__ = "fest_coordinators"
    __table_args__ = (
        UniqueConstraint("fest_id", "user_id", name="uq_fest_coordinators_fest_user"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    fest_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("fests.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    appointed_by_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class ChatReadCursor(Base):
    __tablename__ = "chat_read_cursors"
    __table_args__ = (
        CheckConstraint("scope_type IN ('forum', 'dm')", name="ck_chat_read_cursors_scope"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    scope_type: Mapped[str] = mapped_column(String(12), primary_key=True)
    scope_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), nullable=False, index=True)
    last_read_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class PushToken(Base):
    __tablename__ = "push_tokens"
    __table_args__ = (
        CheckConstraint("platform IN ('android', 'ios', 'web')", name="ck_push_tokens_platform"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    token: Mapped[str] = mapped_column(String(255), nullable=False, unique=True)
    platform: Mapped[str] = mapped_column(String(16), nullable=False, default="android")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class NotificationPreference(Base):
    __tablename__ = "notification_preferences"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    college_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("colleges.id", ondelete="RESTRICT"), index=True)
    in_app_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    email_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    event_reminders_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    club_updates_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    forum_mentions_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class AdminCalendarEntry(Base):
    """General-purpose personal calendar entries owned by a College Administrator.

    Distinct from published college events/fests — adding an entry NEVER publishes an event to students.
    """

    __tablename__ = "admin_calendar_entries"
    __table_args__ = (
        CheckConstraint("end_at >= start_at", name="ck_admin_cal_time_order"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False, index=True)
    owner_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    location: Mapped[str | None] = mapped_column(String(200))
    category: Mapped[str] = mapped_column(String(48), nullable=False, default="general")
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class PersonalCalendarEntry(Base):
    """Owner-only personal calendar entries for any active college member (student, faculty, or admin)."""

    __tablename__ = "personal_calendar_entries"
    __table_args__ = (
        CheckConstraint("end_at >= start_at", name="ck_personal_cal_time_order"),
        Index("ix_personal_cal_owner_start", "college_id", "owner_user_id", "start_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    college_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("colleges.id", ondelete="CASCADE"), nullable=False, index=True)
    owner_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    location: Mapped[str | None] = mapped_column(String(200))
    category: Mapped[str] = mapped_column(String(48), nullable=False, default="personal")
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)
