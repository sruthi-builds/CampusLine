"""Shared Pydantic v2 schemas and error/pagination contracts for Stage 2 clubs."""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

ClubRoleName = Literal[
    "faculty_coordinator",
    "faculty_advisor",
    "club_head",
    "senior_core",
    "junior_core",
    "custom",
    "member",
]
ClubJoiningMode = Literal["open", "application"]
AppointableClubRole = Literal[
    "faculty_coordinator",
    "faculty_advisor",
    "club_head",
    "senior_core",
    "junior_core",
    "custom",
]
ApplicationStatus = Literal["pending", "approved", "rejected", "withdrawn"]
ApplicationDecision = Literal["approved", "rejected"]
HandoverStatus = Literal["pending", "accepted", "declined", "cancelled"]
HandoverTargetDecision = Literal["accepted", "declined"]
HandoverDecision = HandoverTargetDecision

HEX_COLOR_PATTERN = r"^#[0-9A-Fa-f]{6}$"
MAX_APPLICATION_FORM_FIELDS = 30
MAX_APPLICATION_FORM_BYTES = 16_384
MAX_APPLICATION_ANSWERS = 50
MAX_APPLICATION_ANSWERS_BYTES = 16_384
MAX_JSON_DEPTH = 4


def _check_json_depth(value: Any, *, max_depth: int, _depth: int = 0) -> None:
    if _depth > max_depth:
        raise ValueError(f"JSON nesting depth must not exceed {max_depth}")
    if isinstance(value, dict):
        for v in value.values():
            _check_json_depth(v, max_depth=max_depth, _depth=_depth + 1)
    elif isinstance(value, list):
        for item in value:
            _check_json_depth(item, max_depth=max_depth, _depth=_depth + 1)


def _validate_application_form(value: list[dict] | None) -> list[dict] | None:
    if value is None:
        return None
    if len(value) > MAX_APPLICATION_FORM_FIELDS:
        raise ValueError(f"application_form_json must have at most {MAX_APPLICATION_FORM_FIELDS} fields")
    _check_json_depth(value, max_depth=MAX_JSON_DEPTH)
    encoded_size = len(json.dumps(value, separators=(",", ":")).encode("utf-8"))
    if encoded_size > MAX_APPLICATION_FORM_BYTES:
        raise ValueError(
            f"application_form_json must not exceed {MAX_APPLICATION_FORM_BYTES} bytes"
        )
    return value


def _validate_application_answers(value: dict) -> dict:
    if len(value) > MAX_APPLICATION_ANSWERS:
        raise ValueError(f"answers_json must have at most {MAX_APPLICATION_ANSWERS} entries")
    _check_json_depth(value, max_depth=MAX_JSON_DEPTH)
    encoded_size = len(json.dumps(value, separators=(",", ":")).encode("utf-8"))
    if encoded_size > MAX_APPLICATION_ANSWERS_BYTES:
        raise ValueError(f"answers_json must not exceed {MAX_APPLICATION_ANSWERS_BYTES} bytes")
    return value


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
    approval_status: Literal["pending_approval", "approved", "rejected"] = "approved"
    verticals_configured: bool = False
    verticals_configured_at: datetime | None = None
    designated_club_head_ids: list[str] = Field(default_factory=list)
    joining_mode: ClubJoiningMode = "application"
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
    slug: str | None = Field(default=None, min_length=2, max_length=100, pattern=r"^[a-z0-9][a-z0-9-]*[a-z0-9]$")
    short_tagline: str | None = Field(default=None, max_length=200)
    description: str = Field(default="", max_length=4000)
    category: str = Field(default="General", min_length=2, max_length=64)
    ticket_color: str | None = Field(default=None, pattern=HEX_COLOR_PATTERN)
    joining_mode: ClubJoiningMode = "application"
    application_form_json: list[dict] = Field(default_factory=list)
    faculty_coordinator_ids: list[UUID] = Field(default_factory=list, max_length=20)
    faculty_advisor_ids: list[UUID] = Field(default_factory=list, max_length=20)
    club_head_ids: list[UUID] = Field(default_factory=list, max_length=20)
    coordinator_note: str | None = Field(default=None, max_length=500)

    @field_validator("application_form_json")
    @classmethod
    def validate_form_bounds(cls, value: list[dict]) -> list[dict]:
        validated = _validate_application_form(value)
        return validated if validated is not None else []


class ClubUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=160)
    short_tagline: str | None = Field(default=None, max_length=200)
    description: str | None = Field(default=None, max_length=4000)
    category: str | None = Field(default=None, min_length=2, max_length=64)
    ticket_color: str | None = Field(default=None, pattern=HEX_COLOR_PATTERN)
    joining_mode: ClubJoiningMode | None = None
    application_form_json: list[dict] | None = None
    club_head_ids: list[UUID] | None = Field(default=None, max_length=20)
    is_active: bool | None = None

    @field_validator("application_form_json")
    @classmethod
    def validate_form_bounds(cls, value: list[dict] | None) -> list[dict] | None:
        return _validate_application_form(value)


class ClubApplicationFormUpdateRequest(BaseModel):
    """Dedicated schema for updating club application forms (faculty or student coordinator)."""

    application_form_json: list[dict] = Field(default_factory=list)

    @field_validator("application_form_json")
    @classmethod
    def validate_form_bounds(cls, value: list[dict]) -> list[dict]:
        validated = _validate_application_form(value)
        return validated if validated is not None else []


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

    @field_validator("answers_json")
    @classmethod
    def validate_answers_bounds(cls, value: dict) -> dict:
        return _validate_application_answers(value)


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
    def validate_permissions_dict(cls, value: dict) -> dict:
        if not isinstance(value, dict):
            raise TypeError("permissions_json must be a JSON object")
        for k, v in value.items():
            if not isinstance(k, str) or not isinstance(v, bool):
                raise TypeError("permissions_json entries must map string capability names to booleans")
        return value


class ClubRoleTitleUpdateRequest(BaseModel):
    custom_title: str | None = Field(default=None, max_length=80)
    permissions_json: dict | None = None

    @field_validator("permissions_json")
    @classmethod
    def validate_optional_permissions_dict(cls, value: dict | None) -> dict | None:
        if value is None:
            return None
        if not isinstance(value, dict):
            raise TypeError("permissions_json must be a JSON object")
        for k, v in value.items():
            if not isinstance(k, str) or not isinstance(v, bool):
                raise TypeError("permissions_json entries must map string capability names to booleans")
        return value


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
    """Target-only response to a pending handover (`accepted` or `declined`)."""

    decision: HandoverTargetDecision
    note: str | None = Field(default=None, max_length=1000)


class ClubHandoverCancelRequest(BaseModel):
    """Initiator-only cancellation of a pending handover."""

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
