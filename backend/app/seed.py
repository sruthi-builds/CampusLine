"""Idempotent, collision-safe seed script for founders (from env vars) and optional dev demo data.

Run with:
    python -m app.seed

Security & safety guarantees:
- Founders are seeded strictly from environment variables and skipped if unset or CHANGE_ME*.
- Never elevates or overwrites an existing non-founder user who happens to share a founder email.
- Demo users (with DemoPass#2026) are seeded ONLY when APP_ENV is local development/dev/local/test,
  NEVER in staging or production.
- Student registration number and faculty employee ID collisions are detected and skipped cleanly
  without crashing or overwriting unrelated user records.
"""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings, get_settings
from app.core.database import set_rls_context
from app.core.security import hash_password
from app.models.stage1 import (
    College,
    CollegeAdminAppointment,
    CollegeDomain,
    FacultyProfile,
    StudentProfile,
    User,
)


def _upsert_founder(db: Session, *, name: str, email: str, password: str) -> str:
    if not password or password.startswith("CHANGE_ME"):
        print(f"Skipping founder {name} ({email}): password not configured in env.")
        return "skipped_unconfigured"

    email_norm = email.strip().lower()
    existing = db.query(User).filter(User.email == email_norm).first()
    if existing:
        if existing.role != "founder":
            raise RuntimeError(
                f"Refusing to overwrite non-founder account ({email_norm}, role={existing.role}) "
                f"with founder seed '{name}'."
            )
        existing.password_hash = hash_password(password)
        existing.status = "active"
        print(f"Updated founder: {name} <{email_norm}>")
        return "updated"

    db.add(
        User(
            college_id=None,
            email=email_norm,
            password_hash=hash_password(password),
            role="founder",
            status="active",
            name=name,
            email_verified_at=datetime.now(UTC),
        )
    )
    print(f"Seeded founder: {name} <{email_norm}>")
    return "created"


def _upsert_college(
    db: Session,
    *,
    name: str,
    slug: str,
    domain: str,
    city: str,
    tz: str,
) -> College:
    domain_norm = domain.strip().lower()
    college = db.query(College).filter(College.slug == slug).first()
    if not college:
        college = College(name=name, slug=slug, city=city, timezone=tz, is_active=True)
        db.add(college)
        db.flush()

    existing_dom = db.query(CollegeDomain).filter(CollegeDomain.domain == domain_norm).first()
    if not existing_dom:
        db.add(CollegeDomain(college_id=college.id, domain=domain_norm, is_active=True))
    elif existing_dom.college_id != college.id:
        print(
            f"Warning: domain '{domain_norm}' is already assigned to another college; "
            f"skipping reassignment to '{slug}'."
        )
    return college


def _seed_demo_student(
    db: Session,
    *,
    college: College,
    email: str,
    name: str,
    password_hash: str,
    reg_number: str,
    batch: str,
    grad_year: int,
    stream: str,
    specialization: str | None = None,
    class_section: str | None = None,
) -> str:
    email_norm = email.strip().lower()
    if db.query(User).filter(User.email == email_norm).first() is not None:
        return "exists_email"

    collision = (
        db.query(StudentProfile)
        .filter(
            StudentProfile.college_id == college.id,
            StudentProfile.reg_number == reg_number,
        )
        .first()
    )
    if collision is not None:
        print(
            f"Warning: reg_number '{reg_number}' already exists in college '{college.slug}'; "
            f"skipping demo student '{email_norm}' without modifying existing user."
        )
        return "skipped_id_collision"

    u = User(
        college_id=college.id,
        email=email_norm,
        password_hash=password_hash,
        role="student",
        status="active",
        name=name,
        email_verified_at=datetime.now(UTC),
    )
    db.add(u)
    db.flush()
    db.add(
        StudentProfile(
            user_id=u.id,
            college_id=college.id,
            reg_number=reg_number,
            batch=batch,
            grad_year=grad_year,
            stream=stream,
            specialization=specialization,
            class_section=class_section,
        )
    )
    return "created"


def _seed_demo_faculty(
    db: Session,
    *,
    college: College,
    email: str,
    name: str,
    password_hash: str,
    title: str | None,
    employee_id: str,
    kind: str,
    department: str,
    designation: str,
    role: str = "faculty",
) -> str:
    email_norm = email.strip().lower()
    if db.query(User).filter(User.email == email_norm).first() is not None:
        return "exists_email"

    collision = (
        db.query(FacultyProfile)
        .filter(
            FacultyProfile.college_id == college.id,
            FacultyProfile.employee_id == employee_id,
        )
        .first()
    )
    if collision is not None:
        print(
            f"Warning: employee_id '{employee_id}' already exists in college '{college.slug}'; "
            f"skipping demo faculty '{email_norm}' without modifying existing user."
        )
        return "skipped_id_collision"

    f = User(
        college_id=college.id,
        email=email_norm,
        password_hash=password_hash,
        role=role,
        status="active",
        name=name,
        email_verified_at=datetime.now(UTC),
    )
    db.add(f)
    db.flush()
    if role == "college_admin":
        db.add(
            CollegeAdminAppointment(
                college_id=college.id,
                user_id=f.id,
                position="primary_college_admin",
                status="active",
                reason="Initial college administrator seed",
                responded_at=datetime.now(UTC),
            )
        )
    db.add(
        FacultyProfile(
            user_id=f.id,
            college_id=college.id,
            title=title,
            employee_id=employee_id,
            kind=kind,
            department=department,
            designation=designation,
        )
    )
    return "created"


def seed_database(db: Session, settings: Settings) -> dict:
    """Execute idempotent seeding against an open SQLAlchemy session."""
    set_rls_context(db, is_system=True)

    summary = {
        "founders": {},
        "demo_users_seeded": False,
        "demo_results": {},
    }

    # 1. Founders strictly from environment variables (never registerable via public API).
    summary["founders"]["neel"] = _upsert_founder(
        db,
        name="Neel",
        email=settings.founder_neel_email,
        password=settings.founder_neel_password,
    )
    summary["founders"]["sruthi"] = _upsert_founder(
        db,
        name="Sruthi",
        email=settings.founder_sruthi_email,
        password=settings.founder_sruthi_password,
    )
    summary["founders"]["admin"] = _upsert_founder(
        db,
        name="Admin",
        email=settings.founder_admin_email,
        password=settings.founder_admin_password,
    )

    # 2. Seed sample colleges/domains only in local development environments.
    if not settings.is_local_dev:
        print(
            f"APP_ENV={settings.app_env!r}: skipping demo colleges and default-password demo accounts."
        )
        db.commit()
        return summary

    snuc = _upsert_college(
        db,
        name="Shiv Nadar University Chennai",
        slug="snuc",
        domain="snuchennai.edu.in",
        city="Chennai",
        tz="Asia/Kolkata",
    )
    other = _upsert_college(
        db,
        name="Demo Institute of Technology",
        slug="demoit",
        domain="demoit.edu.in",
        city="Bengaluru",
        tz="Asia/Kolkata",
    )

    demo_pwd = hash_password("DemoPass#2026")
    summary["demo_users_seeded"] = True
    summary["demo_results"]["arjun"] = _seed_demo_student(
        db,
        college=snuc,
        email="arjun.iot@snuchennai.edu.in",
        name="Arjun Menon",
        password_hash=demo_pwd,
        reg_number="SNUC24IOT042",
        batch="2024-2028",
        grad_year=2028,
        stream="IoT",
        specialization="Embedded Systems",
        class_section="IOT-B",
    )
    summary["demo_results"]["kavya"] = _seed_demo_faculty(
        db,
        college=snuc,
        email="kavya.fac@snuchennai.edu.in",
        name="Kavya Raman",
        password_hash=demo_pwd,
        title="Dr.",
        employee_id="EMP-CSE-108",
        kind="faculty",
        department="Computer Science & Engineering",
        designation="Associate Professor",
        role="college_admin",
    )
    summary["demo_results"]["rohan"] = _seed_demo_student(
        db,
        college=other,
        email="rohan@demoit.edu.in",
        name="Rohan Iyer",
        password_hash=demo_pwd,
        reg_number="DIT23CSE019",
        batch="2023-2027",
        grad_year=2027,
        stream="CSE",
        class_section="CSE-A",
    )

    db.commit()
    return summary


def run_seed() -> None:
    settings = get_settings()
    engine = create_engine(settings.database_migration_url, future=True)
    SessionLocal = sessionmaker(bind=engine, future=True)
    with SessionLocal() as db:
        seed_database(db, settings)
        print("Seed completed successfully.")


if __name__ == "__main__":
    run_seed()
