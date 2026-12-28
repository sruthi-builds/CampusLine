"""Pydantic v2 request/response schemas for Stage 1."""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, EmailStr, Field, model_validator

STREAMS = (
    "CSE",
    "AI & DS",
    "IoT",
    "Cyber Security",
    "IT",
    "ECE",
    "EEE",
    "Mechanical",
    "Civil",
    "Chemical",
    "Biotech",
    "Commerce",
    "Economics",
    "Law",
    "Other",
)

TITLES = ("Dr.", "Prof.", "Mr.", "Ms.", "Mx.", "Other")
DESIGNATIONS = (
    "Assistant Professor",
    "Associate Professor",
    "Professor",
    "HoD",
    "Dean",
    "Registrar",
    "Student Affairs",
    "Other",
)


class StudentRegisterRequest(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    reg_number: str = Field(min_length=2, max_length=64)
    batch: str = Field(min_length=2, max_length=32)
    grad_year: int = Field(ge=2020, le=2040)
    stream: Literal[
        "CSE",
        "AI & DS",
        "IoT",
        "Cyber Security",
        "IT",
        "ECE",
        "EEE",
        "Mechanical",
        "Civil",
        "Chemical",
        "Biotech",
        "Commerce",
        "Economics",
        "Law",
        "Other",
    ]
    stream_other_text: str | None = Field(default=None, max_length=120)
    specialization: str | None = Field(default=None, max_length=120)
    class_section: str | None = Field(default=None, max_length=32)

    @model_validator(mode="after")
    def validate_other_stream(self):
        if self.stream == "Other" and not (self.stream_other_text and self.stream_other_text.strip()):
            raise ValueError("stream_other_text is required when stream is 'Other'")
        return self


class FacultyRegisterRequest(BaseModel):
    title: Literal["Dr.", "Prof.", "Mr.", "Ms.", "Mx.", "Other"] | None = None
    name: str = Field(min_length=2, max_length=160)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    employee_id: str = Field(min_length=2, max_length=64)
    kind: Literal["faculty", "management"]
    department: str = Field(min_length=2, max_length=120)
    designation: Literal[
        "Assistant Professor",
        "Associate Professor",
        "Professor",
        "HoD",
        "Dean",
        "Registrar",
        "Student Affairs",
        "Other",
    ]
    designation_other_text: str | None = Field(default=None, max_length=120)

    @model_validator(mode="after")
    def validate_other_designation(self):
        if self.designation == "Other" and not (
            self.designation_other_text and self.designation_other_text.strip()
        ):
            raise ValueError("designation_other_text is required when designation is 'Other'")
        return self


class VerifyEmailRequest(BaseModel):
    token: str = Field(min_length=16, max_length=256)


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)
    device_label: str | None = Field(default=None, max_length=160)


class RefreshRequest(BaseModel):
    refresh_token: str = Field(min_length=16, max_length=256)


class PasswordResetRequest(BaseModel):
    email: EmailStr


class PasswordResetConfirmRequest(BaseModel):
    token: str = Field(min_length=16, max_length=256)
    new_password: str = Field(min_length=8, max_length=128)


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_at: datetime
    user: UserOut


class StudentProfileOut(BaseModel):
    reg_number: str
    batch: str
    grad_year: int
    stream: str
    stream_other_text: str | None
    specialization: str | None
    class_section: str | None


class FacultyProfileOut(BaseModel):
    title: str | None
    employee_id: str
    kind: str
    department: str
    designation: str
    designation_other_text: str | None


class CollegeOut(BaseModel):
    id: UUID
    name: str
    slug: str
    timezone: str
    city: str | None
    is_active: bool = True
    verification_suspended: bool = False
    is_verified: bool = True
    verification_state: Literal["verified", "unverified", "suspended"] = "verified"


class UserOut(BaseModel):
    id: UUID
    email: EmailStr
    name: str
    role: str
    status: str
    college_id: UUID | None
    college: CollegeOut | None = None
    email_verified_at: datetime | None
    disabled_reason: str | None
    student_profile: StudentProfileOut | None = None
    faculty_profile: FacultyProfileOut | None = None
    is_college_admin: bool = False
    created_at: datetime


class AccountReportRequest(BaseModel):
    target_user_id: UUID
    reason: str = Field(min_length=3, max_length=120)
    details: str | None = Field(default=None, max_length=1000)


class DomainCreateRequest(BaseModel):
    college_name: str | None = Field(default=None, max_length=200)
    college_slug: str | None = Field(default=None, max_length=100)
    college_timezone: str = Field(default="Asia/Kolkata", max_length=64)
    college_city: str | None = Field(default=None, max_length=120)
    college_id: UUID | None = None
    domain: str = Field(min_length=3, max_length=255)


class DomainToggleRequest(BaseModel):
    is_active: bool


class IDDecisionRequest(BaseModel):
    decision: Literal["approve", "reject", "retake"]
    reason: str | None = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def require_reason_for_non_approve(self):
        if self.decision in ("reject", "retake") and not (self.reason and self.reason.strip()):
            raise ValueError("reason is required when rejecting or requesting retake")
        return self


class AccountStatusRequest(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


class ReportResolveRequest(BaseModel):
    status: Literal["reviewed", "actioned", "dismissed"]
    resolution_note: str = Field(min_length=3, max_length=500)
