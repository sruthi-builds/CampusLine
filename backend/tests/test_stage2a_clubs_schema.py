"""Isolated PostgreSQL tests for Stage 2A schema, composite FKs, constraints, RLS, and graduation.

Requires an isolated database migrated to `0002_stage2_clubs`:
  TEST_STAGE2A_MIGRATION_URL
  TEST_STAGE2A_APP_URL (restricted non-superuser `campusline_app` role)

NEVER run against production; skips explicitly if env vars are unset.
"""

from __future__ import annotations

import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

from app.core.database import set_rls_context
from app.core.security import hash_password
from app.models.stage1 import AuditLog, College, EncryptedFile, StudentProfile, User, UserSession
from app.models.stage2 import (
    Club,
    ClubApplication,
    ClubFollow,
    ClubHandover,
    ClubRole,
    ClubVisit,
)
from app.worker import run_graduation_sweep

MIG_URL = os.getenv("TEST_STAGE2A_MIGRATION_URL")
APP_URL = os.getenv("TEST_STAGE2A_APP_URL")

STAGE2_TABLES = (
    "clubs",
    "club_roles",
    "club_follows",
    "club_applications",
    "club_handovers",
    "club_visits",
)

pytestmark = pytest.mark.skipif(
    not (MIG_URL and APP_URL),
    reason="Set TEST_STAGE2A_MIGRATION_URL and TEST_STAGE2A_APP_URL for isolated Stage 2A PG tests.",
)


@pytest.fixture()
def stage2_sessions():
    admin_eng = create_engine(MIG_URL, future=True)
    app_eng = create_engine(APP_URL, future=True)
    AdminSession = sessionmaker(bind=admin_eng, future=True)
    AppSession = sessionmaker(bind=app_eng, future=True)
    yield AdminSession, AppSession
    admin_eng.dispose()
    app_eng.dispose()


@pytest.fixture()
def seed_two_colleges(stage2_sessions):
    AdminSession, _ = stage2_sessions
    tag = uuid.uuid4().hex[:8]
    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        c1 = College(name=f"C1 {tag}", slug=f"c1-{tag}", timezone="Asia/Kolkata")
        c2 = College(name=f"C2 {tag}", slug=f"c2-{tag}", timezone="Asia/Kolkata")
        db.add_all([c1, c2])
        db.flush()

        fac1 = User(
            college_id=c1.id,
            email=f"fac1.{tag}@c1.edu",
            password_hash=hash_password("TestPass#123"),
            role="faculty",
            status="active",
            name="Faculty One",
            email_verified_at=datetime.now(UTC),
        )
        stu1 = User(
            college_id=c1.id,
            email=f"stu1.{tag}@c1.edu",
            password_hash=hash_password("TestPass#123"),
            role="student",
            status="active",
            name="Student One",
            email_verified_at=datetime.now(UTC),
        )
        stu2 = User(
            college_id=c2.id,
            email=f"stu2.{tag}@c2.edu",
            password_hash=hash_password("TestPass#123"),
            role="student",
            status="active",
            name="Student Two",
            email_verified_at=datetime.now(UTC),
        )
        fac2 = User(
            college_id=c2.id,
            email=f"fac2.{tag}@c2.edu",
            password_hash=hash_password("TestPass#123"),
            role="faculty",
            status="active",
            name="Faculty Two",
            email_verified_at=datetime.now(UTC),
        )
        db.add_all([fac1, stu1, stu2, fac2])
        db.flush()

        club1 = Club(
            college_id=c1.id,
            name=f"Robotics {tag}",
            slug=f"robotics-{tag}",
            category="Tech",
            created_by_user_id=fac1.id,
        )
        club2 = Club(
            college_id=c1.id,
            name=f"Music {tag}",
            slug=f"music-{tag}",
            category="Cultural",
            created_by_user_id=fac1.id,
        )
        club_b = Club(
            college_id=c2.id,
            name=f"BetaClub {tag}",
            slug=f"betaclub-{tag}",
            category="Tech",
            created_by_user_id=fac2.id,
        )
        db.add_all([club1, club2, club_b])
        db.commit()
        ids = {
            "tag": tag,
            "c1": c1.id,
            "c2": c2.id,
            "fac1": fac1.id,
            "stu1": stu1.id,
            "stu2": stu2.id,
            "fac2": fac2.id,
            "club1": club1.id,
            "club2": club2.id,
            "club_b": club_b.id,
        }
    yield ids


def test_all_six_tables_have_force_rls_and_policies(stage2_sessions):
    AdminSession, _ = stage2_sessions
    with AdminSession() as db:
        for table in STAGE2_TABLES:
            row = db.execute(
                text(
                    "SELECT relrowsecurity, relforcerowsecurity FROM pg_class "
                    "WHERE relname = :t AND relkind = 'r'"
                ),
                {"t": table},
            ).one()
            assert row.relrowsecurity is True, f"{table} missing ENABLE RLS"
            assert row.relforcerowsecurity is True, f"{table} missing FORCE RLS"
            pol = db.execute(
                text(
                    "SELECT COUNT(*) FROM pg_policies "
                    "WHERE schemaname = 'public' AND tablename = :t AND policyname = :p"
                ),
                {"t": table, "p": f"{table}_college_isolation"},
            ).scalar()
            assert pol == 1, f"{table} missing college isolation policy"


def test_composite_fks_block_cross_college_associations(stage2_sessions, seed_two_colleges):
    AdminSession, _ = stage2_sessions
    ids = seed_two_colleges

    bad_records = [
        Club(
            college_id=ids["c1"],
            name="CrossCreator",
            slug=f"x-{ids['tag']}",
            created_by_user_id=ids["fac2"],  # wrong college!
        ),
        ClubRole(
            college_id=ids["c1"],
            club_id=ids["club1"],
            user_id=ids["stu2"],  # wrong college!
            role="member",
        ),
        ClubFollow(
            college_id=ids["c1"],
            club_id=ids["club1"],
            user_id=ids["stu2"],  # wrong college!
        ),
        ClubApplication(
            college_id=ids["c1"],
            club_id=ids["club1"],
            user_id=ids["stu2"],  # wrong college!
        ),
        ClubHandover(
            college_id=ids["c1"],
            club_id=ids["club1"],
            from_user_id=ids["fac1"],
            to_user_id=ids["fac2"],  # wrong college!
        ),
        ClubVisit(
            college_id=ids["c1"],
            club_id=ids["club1"],
            user_id=ids["stu2"],  # wrong college!
        ),
    ]

    for rec in bad_records:
        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            db.add(rec)
            with pytest.raises(IntegrityError):
                db.commit()
            db.rollback()


def test_role_escalation_and_partial_unique_constraints(stage2_sessions, seed_two_colleges):
    AdminSession, _ = stage2_sessions
    ids = seed_two_colleges

    # Phase 2 (`0012`): DB enforces `ck_club_roles_perms_obj` (must be a JSONB object, never array/string/number).
    # Capability allowlists are enforced strictly at the service/API layer via `validate_delegated_permissions()`.
    for role_name, bad_perms in (
        ("club_head", ["appoint_faculty"]),
        ("member", "can_edit_club"),
        ("faculty_advisor", 123),
    ):
        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            db.add(
                ClubRole(
                    college_id=ids["c1"],
                    club_id=ids["club1"],
                    user_id=ids["stu1"],
                    role=role_name,
                    custom_title="President",
                    permissions_json=bad_perms,
                )
            )
            with pytest.raises(IntegrityError):
                db.commit()
            db.rollback()

    # Non-empty valid delegated JSON object succeeds at DB level after 0012 dropped empty_allowlist.
    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        r_del = ClubRole(
            college_id=ids["c1"],
            club_id=ids["club1"],
            user_id=ids["stu1"],
            role="senior_core",
            custom_title="Events Lead",
            permissions_json={"create_activity": True},
        )
        db.add(r_del)
        db.commit()
        db.delete(r_del)
        db.commit()

    # Descriptive custom_title with empty permissions_json is allowed; duplicate active role blocked.
    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        r1 = ClubRole(
            college_id=ids["c1"],
            club_id=ids["club1"],
            user_id=ids["stu1"],
            role="member",
            custom_title="President",
            permissions_json={},
        )
        db.add(r1)
        db.commit()
        r1_id = r1.id

    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        db.add(ClubRole(college_id=ids["c1"], club_id=ids["club1"], user_id=ids["stu1"], role="member"))
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()

    # Soft-removing preserves history and allows re-adding later without losing old record.
    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        old = db.query(ClubRole).filter(ClubRole.id == r1_id).one()
        old.removed_at = datetime.now(UTC)
        db.commit()

        db.add(ClubRole(college_id=ids["c1"], club_id=ids["club1"], user_id=ids["stu1"], role="member"))
        db.commit()
        total = (
            db.query(ClubRole)
            .filter(ClubRole.club_id == ids["club1"], ClubRole.user_id == ids["stu1"], ClubRole.role == "member")
            .count()
        )
        assert total == 2

    # Duplicate pending application blocked; new pending allowed after rejection.
    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        app1 = ClubApplication(college_id=ids["c1"], club_id=ids["club2"], user_id=ids["stu1"], status="pending")
        db.add(app1)
        db.commit()
        app1_id = app1.id

    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        db.add(ClubApplication(college_id=ids["c1"], club_id=ids["club2"], user_id=ids["stu1"], status="pending"))
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()

    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        row = db.query(ClubApplication).filter(ClubApplication.id == app1_id).one()
        row.status = "rejected"
        row.reviewed_at = datetime.now(UTC)
        db.commit()
        db.add(ClubApplication(college_id=ids["c1"], club_id=ids["club2"], user_id=ids["stu1"], status="pending"))
        db.commit()
        assert (
            db.query(ClubApplication)
            .filter(ClubApplication.club_id == ids["club2"], ClubApplication.user_id == ids["stu1"])
            .count()
            == 2
        )

    # Self-handover blocked.
    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        db.add(
            ClubHandover(
                college_id=ids["c1"],
                club_id=ids["club1"],
                from_user_id=ids["fac1"],
                to_user_id=ids["fac1"],
            )
        )
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()


def test_follows_separate_from_membership_and_rls_enforced(stage2_sessions, seed_two_colleges):
    AdminSession, AppSession = stage2_sessions
    ids = seed_two_colleges

    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        db.add_all(
            [
                ClubFollow(college_id=ids["c1"], club_id=ids["club1"], user_id=ids["stu1"]),
                ClubFollow(college_id=ids["c1"], club_id=ids["club2"], user_id=ids["stu1"]),
                ClubVisit(college_id=ids["c1"], club_id=ids["club1"], user_id=ids["stu1"]),
                ClubRole(college_id=ids["c2"], club_id=ids["club_b"], user_id=ids["stu2"], role="member"),
                ClubFollow(college_id=ids["c2"], club_id=ids["club_b"], user_id=ids["stu2"]),
                ClubApplication(college_id=ids["c2"], club_id=ids["club_b"], user_id=ids["stu2"]),
                ClubVisit(college_id=ids["c2"], club_id=ids["club_b"], user_id=ids["stu2"]),
            ]
        )
        db.commit()

        # Following 2 clubs grants ZERO club_roles.
        assert db.query(ClubFollow).filter(ClubFollow.user_id == ids["stu1"]).count() == 2
        assert db.query(ClubRole).filter(ClubRole.user_id == ids["stu1"]).count() == 0

    # Under restricted campusline_app bound to College 1, College 2 rows are invisible across ALL tables.
    with AppSession() as app_db:
        bypass = app_db.execute(text("SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user")).scalar()
        assert bypass is False
        set_rls_context(app_db, college_id=ids["c1"], is_founder=False, current_user_id=ids["stu1"])
        assert app_db.query(Club).filter(Club.id == ids["club_b"]).count() == 0
        assert app_db.query(Club).filter(Club.id.in_([ids["club1"], ids["club2"]])).count() == 2
        assert app_db.query(ClubRole).filter(ClubRole.college_id == ids["c2"]).count() == 0
        assert app_db.query(ClubFollow).filter(ClubFollow.college_id == ids["c2"]).count() == 0
        assert app_db.query(ClubApplication).filter(ClubApplication.college_id == ids["c2"]).count() == 0
        assert app_db.query(ClubVisit).filter(ClubVisit.college_id == ids["c2"]).count() == 0


def test_graduation_worker_revokes_active_club_roles_preserving_history(stage2_sessions, seed_two_colleges):
    AdminSession, _ = stage2_sessions
    ids = seed_two_colleges

    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        grad = User(
            college_id=ids["c1"],
            email=f"grad.{ids['tag']}@c1.edu",
            password_hash=hash_password("TestPass#123"),
            role="student",
            status="active",
            name="Grad Student",
            email_verified_at=datetime.now(UTC),
        )
        db.add(grad)
        db.flush()
        db.add(
            StudentProfile(
                user_id=grad.id,
                college_id=ids["c1"],
                reg_number=f"G-{ids['tag']}",
                batch="2020-2024",
                grad_year=2024,
                stream="CSE",
            )
        )
        db.add(
            UserSession(
                user_id=grad.id,
                refresh_token_hash=uuid.uuid4().hex + uuid.uuid4().hex,
                expires_at=datetime.now(UTC) + timedelta(days=5),
            )
        )
        db.add_all(
            [
                ClubRole(college_id=ids["c1"], club_id=ids["club1"], user_id=grad.id, role="member"),
                ClubRole(
                    college_id=ids["c1"],
                    club_id=ids["club1"],
                    user_id=grad.id,
                    role="club_head",
                    custom_title="Secretary",
                ),
                # Defensive test: faculty_coordinator & advisor roles MUST NOT be revoked by student sweep.
                ClubRole(
                    college_id=ids["c1"],
                    club_id=ids["club2"],
                    user_id=grad.id,
                    role="faculty_advisor",
                ),
                ClubRole(
                    college_id=ids["c1"],
                    club_id=ids["club2"],
                    user_id=grad.id,
                    role="faculty_coordinator",
                ),
                # Already-removed role should keep its historical timestamp untouched.
                ClubRole(
                    college_id=ids["c1"],
                    club_id=ids["club2"],
                    user_id=grad.id,
                    role="member",
                    removed_at=datetime(2025, 1, 1, tzinfo=UTC),
                    removal_reason="Left voluntarily",
                ),
            ]
        )
        db.commit()
        gid = grad.id

    with AdminSession() as db:
        disabled = run_graduation_sweep(db, as_of=datetime(2026, 12, 26, tzinfo=UTC))
        assert disabled == 1

    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        roles = db.query(ClubRole).filter(ClubRole.user_id == gid).all()
        assert len(roles) == 5  # ALL historical records preserved!
        revoked_student_roles = [
            r for r in roles if r.role in ("member", "club_head") and r.removed_at is not None
        ]
        assert len(revoked_student_roles) == 3  # 2 newly revoked + 1 previously removed
        faculty_roles_active = [
            r for r in roles if r.role in ("faculty_advisor", "faculty_coordinator") and r.removed_at is None
        ]
        assert len(faculty_roles_active) == 2
        old_vol = [r for r in roles if r.removal_reason == "Left voluntarily"]
        assert len(old_vol) == 1
        aud = (
            db.query(AuditLog)
            .filter(AuditLog.action == "worker.student_graduated_disabled", AuditLog.entity_id == str(gid))
            .one()
        )
        assert aud.metadata_json["club_roles_revoked"] == 2


def test_founder_actor_references_and_cross_college_logo_fk(stage2_sessions, seed_two_colleges):
    AdminSession, _ = stage2_sessions
    ids = seed_two_colleges

    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        founder = User(
            college_id=None,
            email=f"founder.{ids['tag']}@campusline.app",
            password_hash=hash_password("TestPass#123"),
            role="founder",
            status="active",
            name="Test Founder",
            email_verified_at=datetime.now(UTC),
        )
        db.add(founder)
        db.flush()

        logo_c1 = EncryptedFile(
            college_id=ids["c1"],
            owner_user_id=ids["fac1"],
            purpose="poster",
            storage_key=f"poster_{uuid.uuid4().hex}.enc",
            nonce_b64="AAAAAAAAAAAAAAAA",
            content_type="image/png",
            byte_size=100,
            sha256_ciphertext="0" * 64,
            is_private=False,
        )
        logo_c2 = EncryptedFile(
            college_id=ids["c2"],
            owner_user_id=ids["fac2"],
            purpose="poster",
            storage_key=f"poster_{uuid.uuid4().hex}.enc",
            nonce_b64="AAAAAAAAAAAAAAAA",
            content_type="image/png",
            byte_size=100,
            sha256_ciphertext="1" * 64,
            is_private=False,
        )
        db.add_all([logo_c1, logo_c2])
        db.commit()
        fid, l1_id, l2_id = founder.id, logo_c1.id, logo_c2.id

    # 1. Founder override actor reference works and preserves exact founder identity.
    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        role = ClubRole(
            college_id=ids["c1"],
            club_id=ids["club1"],
            user_id=ids["fac1"],
            role="faculty_coordinator",
            appointed_by_founder_id=fid,
            removed_by_founder_id=fid,
            removed_at=datetime.now(UTC),
            removal_reason="Founder override reassignment test",
        )
        db.add(role)
        db.commit()
        assert role.appointed_by_founder_id == fid
        assert role.appointed_by_user_id is None
        assert role.removed_by_founder_id == fid
        assert role.removed_by_user_id is None

    # 2. Founder cannot be referenced as normal member or normal college actor.
    for bad_role in (
        ClubRole(college_id=ids["c1"], club_id=ids["club1"], user_id=fid, role="member"),
        ClubRole(
            college_id=ids["c1"],
            club_id=ids["club1"],
            user_id=ids["stu1"],
            role="member",
            appointed_by_user_id=fid,
        ),
        ClubRole(
            college_id=ids["c1"],
            club_id=ids["club1"],
            user_id=ids["stu1"],
            role="member",
            appointed_by_user_id=ids["fac2"],  # cross-college ordinary actor!
        ),
        ClubRole(
            college_id=ids["c1"],
            club_id=ids["club1"],
            user_id=ids["stu1"],
            role="member",
            appointed_by_user_id=ids["fac1"],
            appointed_by_founder_id=fid,  # mutually exclusive!
        ),
        ClubRole(
            college_id=ids["c1"],
            club_id=ids["club1"],
            user_id=ids["stu1"],
            role="member",
            removed_by_user_id=ids["fac1"],
            removed_by_founder_id=fid,  # mutually exclusive!
        ),
    ):
        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            db.add(bad_role)
            with pytest.raises(IntegrityError):
                db.commit()
            db.rollback()

    # 3. Same-college club logo succeeds; cross-college club logo is rejected by DB FK.
    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        c1_club = db.query(Club).filter(Club.id == ids["club1"]).one()
        c1_club.logo_file_id = l1_id
        db.commit()

    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        c1_club = db.query(Club).filter(Club.id == ids["club1"]).one()
        c1_club.logo_file_id = l2_id
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()


def test_founder_actor_trigger_rejects_non_founders_and_preserves_rls_context(
    stage2_sessions, seed_two_colleges
):
    AdminSession, AppSession = stage2_sessions
    ids = seed_two_colleges

    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        founder = User(
            college_id=None,
            email=f"trgfounder.{ids['tag']}@campusline.app",
            password_hash=hash_password("TestPass#123"),
            role="founder",
            status="active",
            name="Trigger Founder",
            email_verified_at=datetime.now(UTC),
        )
        db.add(founder)
        db.commit()
        fid = founder.id

    # Non-founders (student and faculty_mgmt) MUST be rejected on INSERT for both founder columns.
    for bad_actor_id, col in (
        (ids["stu1"], "appointed_by_founder_id"),
        (ids["fac1"], "appointed_by_founder_id"),
        (ids["stu1"], "removed_by_founder_id"),
        (ids["fac1"], "removed_by_founder_id"),
    ):
        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            kwargs = {col: bad_actor_id}
            db.add(
                ClubRole(
                    college_id=ids["c1"],
                    club_id=ids["club1"],
                    user_id=ids["stu1"],
                    role="member",
                    **kwargs,
                )
            )
            with pytest.raises(IntegrityError, match="must reference a founder user"):
                db.commit()
            db.rollback()

    # Under Stage 2B migration 0004, broad `is_founder=true` INSERT of a non-recovery
    # `member` row MUST be blocked by RLS. Valid scoped recovery INSERT of `faculty_coordinator`
    # succeeds AND restores `app.is_system` to 'false' within the same transaction.
    with AppSession() as app_db:
        set_rls_context(app_db, is_founder=True, current_user_id=fid)
        app_db.add(
            ClubRole(
                college_id=ids["c1"],
                club_id=ids["club1"],
                user_id=ids["stu1"],
                role="member",
                appointed_by_founder_id=fid,
            )
        )
        with pytest.raises(Exception, match="row-level security policy"):
            app_db.flush()
        app_db.rollback()

    with AppSession() as app_db:
        set_rls_context(
            app_db,
            is_founder=True,
            current_user_id=fid,
            recovery_club_id=ids["club1"],
        )
        r = ClubRole(
            college_id=ids["c1"],
            club_id=ids["club1"],
            user_id=ids["fac1"],
            role="faculty_coordinator",
            appointed_by_founder_id=fid,
        )
        app_db.add(r)
        app_db.flush()
        rid = r.id
        is_sys = app_db.execute(text("SELECT current_setting('app.is_system', true)")).scalar()
        assert is_sys == "false"
        app_db.commit()

    # UPDATE switching removed_by_founder_id to a student or faculty MUST also be rejected.
    for bad_actor_id in (ids["stu1"], ids["fac1"]):
        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            row = db.query(ClubRole).filter(ClubRole.id == rid).one()
            row.removed_by_founder_id = bad_actor_id
            with pytest.raises(IntegrityError, match="must reference a founder user"):
                db.commit()
            db.rollback()

    # Valid founder UPDATE succeeds.
    with AdminSession() as db:
        set_rls_context(db, is_system=True)
        row = db.query(ClubRole).filter(ClubRole.id == rid).one()
        row.removed_by_founder_id = fid
        row.removed_at = datetime.now(UTC)
        db.commit()
        assert row.removed_by_founder_id == fid
