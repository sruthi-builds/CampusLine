"""Serialization helpers converting SQLAlchemy models into safe API responses."""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.models.stage1 import College, User
from app.schemas.stage1 import CollegeOut, FacultyProfileOut, StudentProfileOut, UserOut


def serialize_user(db: Session, user: User) -> UserOut:
    college_out = None
    if user.college_id is not None:
        college = db.query(College).filter(College.id == user.college_id).first()
        if college is not None:
            if not college.is_active:
                ver_state = "unverified"
            elif college.verification_suspended:
                ver_state = "suspended"
            else:
                ver_state = "verified"
            college_out = CollegeOut(
                id=college.id,
                name=college.name,
                slug=college.slug,
                timezone=college.timezone,
                city=college.city,
                is_active=bool(college.is_active),
                verification_suspended=bool(college.verification_suspended),
                is_verified=(ver_state == "verified"),
                verification_state=ver_state,
            )

    student_out = None
    if user.student_profile is not None:
        sp = user.student_profile
        student_out = StudentProfileOut(
            reg_number=sp.reg_number,
            batch=sp.batch,
            grad_year=sp.grad_year,
            stream=sp.stream,
            stream_other_text=sp.stream_other_text,
            specialization=sp.specialization,
            class_section=sp.class_section,
        )

    faculty_out = None
    if user.faculty_profile is not None:
        fp = user.faculty_profile
        faculty_out = FacultyProfileOut(
            title=fp.title,
            employee_id=fp.employee_id,
            kind=fp.kind,
            department=fp.department,
            designation=fp.designation,
            designation_other_text=fp.designation_other_text,
        )

    return UserOut(
        id=user.id,
        email=user.email,
        name=user.name,
        role=user.role,
        status=user.status,
        college_id=user.college_id,
        college=college_out,
        email_verified_at=user.email_verified_at,
        disabled_reason=user.disabled_reason,
        is_college_admin=(user.role == "college_admin"),
        student_profile=student_out,
        faculty_profile=faculty_out,
        created_at=user.created_at,
    )
