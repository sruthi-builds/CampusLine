"""Pydantic v2 schemas for Stage 3: events, registrations, payments, waitlists, sheets, QR, OD."""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

HEX_COLOR_PATTERN = r"^#[0-9A-Fa-f]{6}$"
EventTimeFilter = Literal["all", "today", "this_week", "later"]
EventDeliveryMode = Literal["offline", "online", "hybrid"]


class EventCreateRequest(BaseModel):
    club_id: UUID
    parent_event_id: UUID | None = None
    title: str = Field(min_length=2, max_length=180)
    description: str = Field(default="", max_length=4000)
    category: str = Field(default="General", min_length=2, max_length=64)
    venue: str = Field(default="TBD", min_length=2, max_length=200)
    delivery_mode: EventDeliveryMode = "offline"
    eligibility_text: str = Field(default="", max_length=1000)
    conflict_override_reason: str | None = Field(default=None, max_length=500)
    start_at: datetime
    end_at: datetime
    capacity: int = Field(ge=1, le=50000)
    price_paise: int = Field(default=0, ge=0, le=10_000_000)
    currency: str = Field(default="INR", min_length=3, max_length=8)
    is_team_event: bool = False
    team_min_size: int = Field(default=1, ge=1, le=50)
    team_max_size: int = Field(default=1, ge=1, le=50)
    waitlist_enabled: bool = True
    od_eligible: bool = False
    refund_allowed: bool = True
    refund_cutoff_hours: int = Field(default=24, ge=0, le=720)
    is_published: bool = True
    accent_color: str | None = Field(default=None, pattern=HEX_COLOR_PATTERN)
    form_schema_json: list[dict] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list, max_length=20)
    external_reg_url: str | None = Field(default=None, max_length=500)
    reg_open_at: datetime | None = None
    reg_close_at: datetime | None = None


class EventUpdateRequest(BaseModel):
    parent_event_id: UUID | None = None
    title: str | None = Field(default=None, min_length=2, max_length=180)
    description: str | None = Field(default=None, max_length=4000)
    category: str | None = Field(default=None, min_length=2, max_length=64)
    venue: str | None = Field(default=None, min_length=2, max_length=200)
    delivery_mode: EventDeliveryMode | None = None
    eligibility_text: str | None = Field(default=None, max_length=1000)
    conflict_override_reason: str | None = Field(default=None, max_length=500)
    start_at: datetime | None = None
    end_at: datetime | None = None
    capacity: int | None = Field(default=None, ge=1, le=50000)
    price_paise: int | None = Field(default=None, ge=0, le=10_000_000)
    waitlist_enabled: bool | None = None
    od_eligible: bool | None = None
    refund_allowed: bool | None = None
    refund_cutoff_hours: int | None = Field(default=None, ge=0, le=720)
    is_published: bool | None = None
    is_cancelled: bool | None = None
    accent_color: str | None = Field(default=None, pattern=HEX_COLOR_PATTERN)
    tags: list[str] | None = None
    external_reg_url: str | None = Field(default=None, max_length=500)
    reg_open_at: datetime | None = None
    reg_close_at: datetime | None = None


class EventOut(BaseModel):
    id: UUID
    college_id: UUID
    club_id: UUID
    club_name: str | None = None
    parent_event_id: UUID | None = None
    title: str
    description: str
    category: str
    venue: str
    delivery_mode: EventDeliveryMode = "offline"
    eligibility_text: str = ""
    conflict_override_reason: str | None = None
    start_at: datetime
    end_at: datetime
    capacity: int
    seats_taken: int = 0
    seats_remaining: int = 0
    waitlist_count: int = 0
    price_paise: int
    currency: str
    is_team_event: bool
    team_min_size: int
    team_max_size: int
    waitlist_enabled: bool
    od_eligible: bool
    refund_allowed: bool
    refund_cutoff_hours: int
    is_published: bool
    is_cancelled: bool
    accent_color: str | None = None
    form_schema_json: list[dict] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    external_reg_url: str | None = None
    reg_open_at: datetime | None = None
    reg_close_at: datetime | None = None
    has_poster: bool = False
    is_bookmarked: bool = False
    my_registration_status: str | None = None
    my_registration_id: UUID | None = None
    created_at: datetime


class TeamCreateRequest(BaseModel):
    name: str = Field(min_length=2, max_length=120)


class TeamJoinRequest(BaseModel):
    invite_code: str = Field(min_length=4, max_length=24)


class TeamOut(BaseModel):
    id: UUID
    event_id: UUID
    name: str
    leader_user_id: UUID
    invite_code: str
    member_ids: list[UUID] = Field(default_factory=list)


class EventRegisterRequest(BaseModel):
    answers_json: dict = Field(default_factory=dict)
    team_id: UUID | None = None


class PaymentOrderOut(BaseModel):
    id: UUID
    registration_id: UUID
    provider: str
    provider_order_id: str
    amount_paise: int
    currency: str
    status: str
    razorpay_key_id: str | None = None


class RegistrationOut(BaseModel):
    id: UUID
    event_id: UUID
    event_title: str | None = None
    user_id: UUID
    user_name: str | None = None
    user_email: str | None = None
    team_id: UUID | None = None
    status: str
    answers_json: dict = Field(default_factory=dict)
    sheet_notes: str | None = None
    reservation_expires_at: datetime | None = None
    amount_paise: int
    od_marked: bool = False
    qr_payload: str | None = None
    payment_order: PaymentOrderOut | None = None
    created_at: datetime


class PaymentConfirmRequest(BaseModel):
    provider_order_id: str
    provider_payment_id: str
    razorpay_signature: str


class PaymentFailRequest(BaseModel):
    provider_order_id: str
    reason: str | None = Field(default=None, max_length=240)


class SheetRowEditRequest(BaseModel):
    sheet_notes: str | None = Field(default=None, max_length=500)
    od_marked: bool | None = None


class SheetVersionOut(BaseModel):
    id: UUID
    event_id: UUID
    version_number: int
    note: str | None = None
    created_at: datetime


class AttendanceSessionCreateRequest(BaseModel):
    name: str = Field(min_length=2, max_length=120)


class AttendanceSessionOut(BaseModel):
    id: UUID
    event_id: UUID
    name: str
    is_open: bool
    created_at: datetime


class QrScanRequest(BaseModel):
    session_id: UUID
    qr_payload: str


class ManualAttendanceRequest(BaseModel):
    session_id: UUID
    registration_id: UUID


class AttendanceRecordOut(BaseModel):
    id: UUID
    session_id: UUID
    registration_id: UUID
    user_name: str | None = None
    user_email: str | None = None
    student_reg_number: str | None = None
    student_stream: str | None = None
    student_batch: str | None = None
    has_id_image: bool = False
    id_image_path: str | None = None
    method: str
    scanned_at: datetime


class WalletTicketOut(BaseModel):
    registration_id: UUID
    event_id: UUID
    event_title: str
    club_name: str
    venue: str
    start_at: datetime
    end_at: datetime
    status: str
    ticket_state: str = "valid"
    amount_paise: int
    currency: str
    od_eligible: bool
    od_marked: bool
    attended: bool
    qr_payload: str
    accent_color: str | None = None


class PaymentTransactionOut(BaseModel):
    id: UUID
    registration_id: UUID
    event_id: UUID
    event_title: str
    provider: str
    provider_order_id: str
    provider_payment_id: str | None = None
    amount_paise: int
    currency: str
    status: str
    refund_id: str | None = None
    paid_at: datetime | None = None
    refunded_at: datetime | None = None
    created_at: datetime
