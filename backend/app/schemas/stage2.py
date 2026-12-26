"""Shared Pydantic v2 schemas and error/pagination contracts for Stage 2 clubs."""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

ClubRoleName = Literal["faculty_coordinator", "advisor", "student_coordinator", "member"]
AppointableClubRole = Literal["faculty_coordinator", "advisor", "student_coordinator"]
ApplicationStatus = Literal["pending", "approved", "rejected", "withdrawn"]
ApplicationDecision = Literal["approved", "rejected"]
HandoverStatus = Literal["pending", "accepted", "declined", "cancelled"]
HandoverDecision = Literal["accepted", "declined", "cancelled"]


class PageOut[T](BaseModel):
    items: list[T]
    total: int
    limit: int
    offset: int


class ApiErrorOut(BaseModel):
    detail: str


class ClubSummaryOut(BaseModel):
    id: UUID
    college_id: UUID
    name: str
    slug: str
    short_tagline: str | None = None
    category: str
    ticket_color: str | None = None
    logo_file_id: UUID | None = None
    payments_disabled: bool
    is_active: bool
    follower_count: int = 0
    member_count: int = 0
    is_following: bool = False
    my_roles: list[ClubRoleName] = Field(default_factory=list)
    last_visited_at: datetime | None = None


class ClubDetailOut(ClubSummaryOut):
    description: str
    application_form_json: list[dict] = Field(default_factory=list)
    my_pending_application_id: UUID | None = None
    created_by_user_id: UUID
    created_at: datetime
    updated_at: datetime


class ClubCreateRequest(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    slug: str = Field(min_length=2, max_length=100, pattern=r"^[a-z0-9][a-z0-9-]*[a-z0-9]$")
    short_tagline: str | None = Field(default=None, max_length=200)
    description: str = Field(default="", max_length=4000)
    category: str = Field(default="General", min_length=2, max_length=64)
    ticket_color: str | None = Field(default=None, max_length=16)
    application_form_json: list[dict] = Field(default_factory=list)


class ClubUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=160)
    short_tagline: str | None = Field(default=None, max_length=200)
    description: str | None = Field(default=None, max_length=4000)
    category: str | None = Field(default=None, min_length=2, max_length=64)
    ticket_color: str | None = Field(default=None, max_length=16)
    application_form_json: list[dict] | None = None
    is_active: bool | None = None


class ClubPaymentsToggleRequest(BaseModel):
    payments_disabled: bool


class ClubFollowOut(BaseModel):
    club_id: UUID
    is_following: bool


class ClubVisitOut(BaseModel):
    club_id: UUID
    last_visited_at: datetime


class ClubApplicationCreateRequest(BaseModel):
    answers_json: dict = Field(default_factory=dict)


class ClubApplicationDecisionRequest(BaseModel):
    decision: ApplicationDecision
    review_note: str | None = Field(default=None, max_length=1000)


class ClubApplicationOut(BaseModel):
    id: UUID
    college_id: UUID
    club_id: UUID
    club_name: str | None = None
    user_id: UUID
    applicant_name: str | None = None
    applicant_email: str | None = None
    answers_json: dict = Field(default_factory=dict)
    status: ApplicationStatus
    reviewed_by_user_id: UUID | None = None
    review_note: str | None = None
    created_at: datetime
    reviewed_at: datetime | None = None


class ClubRoleAppointRequest(BaseModel):
    user_id: UUID
    role: AppointableClubRole
    custom_title: str | None = Field(default=None, max_length=80)
    permissions_json: dict = Field(default_factory=dict)

    @field_validator("permissions_json")
    @classmethod
    def validate_empty_permissions(cls, value: dict) -> dict:
        if len(value) != 0:
            raise ValueError("permissions_json must be an empty object {}")
        return value


class ClubRoleTitleUpdateRequest(BaseModel):
    custom_title: str | None = Field(default=None, max_length=80)


class ClubRoleRemoveRequest(BaseModel):
    removal_reason: str | None = Field(default=None, max_length=500)


class ClubRoleOut(BaseModel):
    id: UUID
    college_id: UUID
    club_id: UUID
    club_name: str | None = None
    user_id: UUID
    user_name: str | None = None
    user_email: str | None = None
    user_role: str | None = None
    role: ClubRoleName
    custom_title: str | None = None
    permissions_json: dict = Field(default_factory=dict)
    created_at: datetime
    removed_at: datetime | None = None
    removal_reason: str | None = None


class ClubHandoverCreateRequest(BaseModel):
    to_user_id: UUID
    note: str | None = Field(default=None, max_length=1000)


class ClubHandoverRespondRequest(BaseModel):
    decision: HandoverDecision
    note: str | None = Field(default=None, max_length=1000)


class ClubHandoverOut(BaseModel):
    id: UUID
    college_id: UUID
    club_id: UUID
    club_name: str | None = None
    from_user_id: UUID
    to_user_id: UUID
    status: HandoverStatus
    note: str | None = None
    created_at: datetime
    responded_at: datetime | None = None


class FounderCoordinatorReassignRequest(BaseModel):
    new_faculty_user_id: UUID
    remove_existing_user_id: UUID | None = None
    reason: str = Field(min_length=5, max_length=1000)


class FounderCoordinatorReassignOut(BaseModel):
    club_id: UUID
    appointed_role_id: UUID
    removed_role_id: UUID | None = None
