"""PostgreSQL integration & Row-Level Security (RLS) tests.

These tests require a live PostgreSQL database with migrations applied and `campusline_app`
bootstrapped (`NOBYPASSRLS`). Configure via environment variables:
  TEST_DATABASE_URL (campusline_app non-superuser URL)
  TEST_DATABASE_MIGRATION_URL (admin URL for schema/fixture cleanup)

If unset, tests skip explicitly rather than faking green results.
"""

from __future__ import annotations

import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from app.core.database import set_rls_context
from app.core.security import hash_password
from app.models.stage1 import College, CollegeDomain, StudentProfile, User, UserSession
from app.worker import run_graduation_sweep

TEST_APP_URL = os.getenv("TEST_DATABASE_URL")
TEST_ADMIN_URL = os.getenv("TEST_DATABASE_MIGRATION_URL")

pytestmark = pytest.mark.skipif(
    not (TEST_APP_URL and TEST_ADMIN_URL),
    reason="Set TEST_DATABASE_URL and TEST_DATABASE_MIGRATION_URL to run live PostgreSQL + RLS tests.",
)


@pytest.fixture()
def pg_sessions():
    admin_engine = create_engine(TEST_ADMIN_URL, future=True)
    app_engine = create_engine(TEST_APP_URL, future=True)
    AdminSession = sessionmaker(bind=admin_engine, future=True)
    AppSession = sessionmaker(bind=app_engine, future=True)
    yield AdminSession, AppSession
    admin_engine.dispose()
    app_engine.dispose()


def test_rls_blocks_cross_college_reads_under_non_superuser(pg_sessions):
    AdminSession, AppSession = pg_sessions
    tag = uuid.uuid4().hex[:8]

    with AdminSession() as admin_db:
        set_rls_context(admin_db, is_system=True)
        c1 = College(name=f"Alpha {tag}", slug=f"alpha-{tag}", timezone="Asia/Kolkata")
        c2 = College(name=f"Beta {tag}", slug=f"beta-{tag}", timezone="Asia/Kolkata")
        admin_db.add_all([c1, c2])
        admin_db.flush()

        u1 = User(
            college_id=c1.id,
            email=f"alice.{tag}@alpha.edu",
            password_hash=hash_password("TestPass123!"),
            role="student",
            status="active",
            name="Alice Alpha",
            email_verified_at=datetime.now(UTC),
        )
        u2 = User(
            college_id=c2.id,
            email=f"bob.{tag}@beta.edu",
            password_hash=hash_password("TestPass123!"),
            role="student",
            status="active",
            name="Bob Beta",
            email_verified_at=datetime.now(UTC),
        )
        admin_db.add_all([u1, u2])
        admin_db.commit()
        c1_id, u1_id, u2_id = c1.id, u1.id, u2.id

    try:
        # Query under restricted `campusline_app` role bound ONLY to College Alpha.
        with AppSession() as app_db:
            set_rls_context(app_db, college_id=c1_id, is_founder=False, current_user_id=u1_id)
            visible_ids = {row.id for row in app_db.query(User).filter(User.id.in_([u1_id, u2_id])).all()}
            assert u1_id in visible_ids
            assert u2_id not in visible_ids, "RLS FAILED: College Alpha user saw College Beta user!"

        # Founder context CAN see both colleges.
        with AppSession() as app_db:
            set_rls_context(app_db, is_founder=True)
            visible_ids = {row.id for row in app_db.query(User).filter(User.id.in_([u1_id, u2_id])).all()}
            assert visible_ids == {u1_id, u2_id}

        # Confirm campusline_app does NOT have BYPASSRLS.
        with AppSession() as app_db:
            bypass = app_db.execute(
                text("SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user")
            ).scalar()
            assert bypass is False
    finally:
        with AdminSession() as admin_db:
            set_rls_context(admin_db, is_system=True)
            admin_db.query(User).filter(User.id.in_([u1_id, u2_id])).delete(synchronize_session=False)
            admin_db.query(College).filter(College.id.in_([c1_id, c2.id])).delete(synchronize_session=False)
            admin_db.commit()


def test_graduation_worker_disables_graduated_student_and_revokes_sessions(pg_sessions):
    AdminSession, _ = pg_sessions
    tag = uuid.uuid4().hex[:8]

    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        college = College(name=f"GradU {tag}", slug=f"gradu-{tag}", timezone="Asia/Kolkata")
        db.add(college)
        db.flush()
        db.add(CollegeDomain(college_id=college.id, domain=f"gradu-{tag}.edu", is_active=True))

        grad_student = User(
            college_id=college.id,
            email=f"old.{tag}@gradu-{tag}.edu",
            password_hash=hash_password("TestPass123!"),
            role="student",
            status="active",
            name="Graduated Student",
            email_verified_at=datetime.now(UTC),
        )
        db.add(grad_student)
        db.flush()
        db.add(
            StudentProfile(
                user_id=grad_student.id,
                college_id=college.id,
                reg_number=f"REG-{tag}",
                batch="2020-2024",
                grad_year=2024,
                stream="CSE",
            )
        )
        sess = UserSession(
            user_id=grad_student.id,
            refresh_token_hash=uuid.uuid4().hex + uuid.uuid4().hex,
            expires_at=datetime.now(UTC) + timedelta(days=10),
        )
        db.add(sess)
        db.commit()
        gid, sid, cid = grad_student.id, sess.id, college.id

    try:
        with AdminSession() as db:
            disabled = run_graduation_sweep(db, as_of=datetime(2026, 12, 25, tzinfo=UTC))
            assert disabled >= 1

        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            u = db.query(User).filter(User.id == gid).first()
            s = db.query(UserSession).filter(UserSession.id == sid).first()
            assert u.status == "graduated"
            assert s.revoked_at is not None
    finally:
        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            db.query(UserSession).filter(UserSession.id == sid).delete(synchronize_session=False)
            db.query(StudentProfile).filter(StudentProfile.user_id == gid).delete(synchronize_session=False)
            db.query(User).filter(User.id == gid).delete(synchronize_session=False)
            db.query(CollegeDomain).filter(CollegeDomain.college_id == cid).delete(synchronize_session=False)
            db.query(College).filter(College.id == cid).delete(synchronize_session=False)
            db.commit()
