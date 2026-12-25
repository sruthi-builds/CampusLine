"""Idempotent seed script for founders (from env vars), demo colleges, and sample users.

Run with:
    python -m app.seed
"""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.config import get_settings
from app.core.database import set_rls_context
from app.core.security import hash_password
from app.models.stage1 import College, CollegeDomain, FacultyProfile, StudentProfile, User


def _upsert_founder(db, *, name: str, email: str, password: str) -> None:
    if not password or password.startswith("CHANGE_ME"):
        print(f"Skipping founder {name} ({email}): password not configured in env.")
        return
    email_norm = email.strip().lower()
    existing = db.query(User).filter(User.email == email_norm).first()
    if existing:
        existing.password_hash = hash_password(password)
        existing.status = "active"
        print(f"Updated founder: {name} <{email_norm}>")
        return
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


def _upsert_college(db, *, name: str, slug: str, domain: str, city: str, tz: str) -> College:
    college = db.query(College).filter(College.slug == slug).first()
    if not college:
        college = College(name=name, slug=slug, city=city, timezone=tz, is_active=True)
        db.add(college)
        db.flush()
    dom = db.query(CollegeDomain).filter(CollegeDomain.domain == domain).first()
    if not dom:
        db.add(CollegeDomain(college_id=college.id, domain=domain, is_active=True))
    return college


def run_seed() -> None:
    settings = get_settings()
    engine = create_engine(settings.database_migration_url, future=True)
    Session = sessionmaker(bind=engine, future=True)

    with Session() as db:
        set_rls_context(db, is_system=True)

        # 1. Seed Founders strictly from environment variables (never registerable via API)
        _upsert_founder(
            db,
            name="Neel",
            email=settings.founder_neel_email,
            password=settings.founder_neel_password,
        )
        _upsert_founder(
            db,
            name="Sruthi",
            email=settings.founder_sruthi_email,
            password=settings.founder_sruthi_password,
        )
        _upsert_founder(
            db,
            name="Admin",
            email=settings.founder_admin_email,
            password=settings.founder_admin_password,
        )

        # 2. Seed two sample colleges so multi-college isolation can be demonstrated immediately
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

        now = datetime.now(UTC)
        demo_pwd = hash_password("DemoPass#2026")

        # 3. Sample users (DEMO DATA ONLY)
        if not db.query(User).filter(User.email == "arjun.iot@snuchennai.edu.in").first():
            u = User(
                college_id=snuc.id,
                email="arjun.iot@snuchennai.edu.in",
                password_hash=demo_pwd,
                role="student",
                status="active",
                name="Arjun Menon",
                email_verified_at=now,
            )
            db.add(u)
            db.flush()
            db.add(
                StudentProfile(
                    user_id=u.id,
                    college_id=snuc.id,
                    reg_number="SNUC24IOT042",
                    batch="2024-2028",
                    grad_year=2028,
                    stream="IoT",
                    specialization="Embedded Systems",
                    class_section="IOT-B",
                )
            )

        if not db.query(User).filter(User.email == "kavya.fac@snuchennai.edu.in").first():
            f = User(
                college_id=snuc.id,
                email="kavya.fac@snuchennai.edu.in",
                password_hash=demo_pwd,
                role="faculty_mgmt",
                status="active",
                name="Kavya Raman",
                email_verified_at=now,
            )
            db.add(f)
            db.flush()
            db.add(
                FacultyProfile(
                    user_id=f.id,
                    college_id=snuc.id,
                    title="Dr.",
                    employee_id="EMP-CSE-108",
                    kind="faculty",
                    department="Computer Science & Engineering",
                    designation="Associate Professor",
                )
            )

        if not db.query(User).filter(User.email == "rohan@demoit.edu.in").first():
            u2 = User(
                college_id=other.id,
                email="rohan@demoit.edu.in",
                password_hash=demo_pwd,
                role="student",
                status="active",
                name="Rohan Iyer",
                email_verified_at=now,
            )
            db.add(u2)
            db.flush()
            db.add(
                StudentProfile(
                    user_id=u2.id,
                    college_id=other.id,
                    reg_number="DIT23CSE019",
                    batch="2023-2027",
                    grad_year=2027,
                    stream="CSE",
                    class_section="CSE-A",
                )
            )

        db.commit()
        print("Seed completed successfully.")


if __name__ == "__main__":
    run_seed()
