"""Phase 0 shared foundation tests: role guards, club_authz, schemas, stubs, and isolated PG RLS."""

from __future__ import annotations

import os
import uuid
from datetime import UTC, datetime

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

from app.api.deps import (
    require_active_user,
    require_college_member,
    require_faculty_mgmt,
    require_student,
)
from app.core.database import Base, set_rls_context, temporary_system_rls_context
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import College, User
from app.models.stage2 import Club, ClubRole
from app.schemas.stage2 import (
    MAX_APPLICATION_ANSWERS,
    MAX_APPLICATION_FORM_FIELDS,
    ClubApplicationCreateRequest,
    ClubCreateRequest,
    ClubHandoverCancelRequest,
    ClubHandoverRespondRequest,
    ClubRoleAppointRequest,
    ClubUpdateRequest,
)
from app.services.club_authz import (
    FACULTY_ONLY_CAPABILITIES,
    ROLE_CAPABILITIES,
    ClubCapability,
    assert_empty_permissions_json,
    assert_not_sole_faculty_coordinator,
    get_active_roles,
    get_club_for_founder_recovery,
    get_club_in_college,
    require_club_capability,
    require_club_read_private,
    require_club_roles,
)

PG_MIG_URL = os.getenv("TEST_PHASE0_MIGRATION_URL")
PG_APP_URL = os.getenv("TEST_PHASE0_APP_URL")


@pytest.fixture()
def sqlite_ctx():
    """Fast isolated in-memory SQLite DB for pure authorization unit tests."""
    eng = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, future=True)
    with Session() as db:
        c1 = College(name="Alpha U", slug="alpha-u", timezone="Asia/Kolkata")
        c2 = College(name="Beta U", slug="beta-u", timezone="Asia/Kolkata")
        db.add_all([c1, c2])
        db.flush()

        pw = hash_password("TestPass#123")
        now = datetime.now(UTC)

        def mk_user(college_id, email, role, status="active"):
            u = User(
                college_id=college_id,
                email=email,
                password_hash=pw,
                role=role,
                status=status,
                name=email.split("@")[0],
                email_verified_at=now,
            )
            db.add(u)
            db.flush()
            return u

        founder = mk_user(None, "founder@campusline.app", "founder")
        founder_disabled = mk_user(None, "founder2@campusline.app", "founder", status="disabled")
        fac1 = mk_user(c1.id, "fac1@alpha.edu", "faculty")
        fac1_b = mk_user(c1.id, "fac1b@alpha.edu", "faculty")
        adv1 = mk_user(c1.id, "adv1@alpha.edu", "faculty")
        scoord1 = mk_user(c1.id, "scoord1@alpha.edu", "student")
        mem1 = mk_user(c1.id, "mem1@alpha.edu", "student")
        outsider1 = mk_user(c1.id, "out1@alpha.edu", "student")
        inactive_stu = mk_user(c1.id, "idrev@alpha.edu", "student", status="id_review")
        fac2 = mk_user(c2.id, "fac2@beta.edu", "faculty")
        stu2 = mk_user(c2.id, "stu2@beta.edu", "student")

        club1 = Club(
            college_id=c1.id,
            name="Robotics",
            slug="robotics",
            category="Tech",
            created_by_user_id=fac1.id,
        )
        club2 = Club(
            college_id=c2.id,
            name="Beta Club",
            slug="beta-club",
            category="Tech",
            created_by_user_id=fac2.id,
        )
        db.add_all([club1, club2])
        db.flush()

        db.add_all(
            [
                ClubRole(
                    college_id=c1.id,
                    club_id=club1.id,
                    user_id=fac1.id,
                    role="faculty_coordinator",
                    custom_title="Faculty Head",
                ),
                ClubRole(
                    college_id=c1.id,
                    club_id=club1.id,
                    user_id=adv1.id,
                    role="faculty_advisor",
                    custom_title="Senior Advisor",
                ),
                ClubRole(
                    college_id=c1.id,
                    club_id=club1.id,
                    user_id=scoord1.id,
                    role="club_head",
                    custom_title="Faculty Coordinator",  # deceptive title MUST NOT escalate!
                ),
                ClubRole(
                    college_id=c1.id,
                    club_id=club1.id,
                    user_id=mem1.id,
                    role="member",
                    custom_title="President",  # deceptive title MUST NOT escalate!
                ),
                # Soft-removed coordinator role MUST NOT grant access.
                ClubRole(
                    college_id=c1.id,
                    club_id=club1.id,
                    user_id=outsider1.id,
                    role="club_head",
                    removed_at=now,
                    removal_reason="Term ended",
                ),
            ]
        )
        db.commit()

        yield {
            "db": db,
            "c1": c1,
            "c2": c2,
            "club1": club1,
            "club2": club2,
            "founder": founder,
            "founder_disabled": founder_disabled,
            "fac1": fac1,
            "fac1_b": fac1_b,
            "adv1": adv1,
            "scoord1": scoord1,
            "mem1": mem1,
            "outsider1": outsider1,
            "inactive_stu": inactive_stu,
            "fac2": fac2,
            "stu2": stu2,
        }
    eng.dispose()


def test_role_guards_enforce_authoritative_roles(sqlite_ctx):
    ctx = sqlite_ctx

    assert require_student(ctx["scoord1"]) is ctx["scoord1"]
    assert require_faculty_mgmt(ctx["fac1"]) is ctx["fac1"]
    assert require_college_member(ctx["scoord1"]) is ctx["scoord1"]
    assert require_college_member(ctx["fac1"]) is ctx["fac1"]

    for denied in (ctx["fac1"], ctx["founder"]):
        with pytest.raises(HTTPException) as exc:
            require_student(denied)
        assert exc.value.status_code == 403

    for denied in (ctx["scoord1"], ctx["founder"]):
        with pytest.raises(HTTPException) as exc:
            require_faculty_mgmt(denied)
        assert exc.value.status_code == 403

    with pytest.raises(HTTPException) as exc:
        require_college_member(ctx["founder"])
    assert exc.value.status_code == 403

    for bad_status in ("pending_id", "id_review", "retake", "rejected", "disabled", "graduated"):
        fake = User(
            college_id=ctx["c1"].id,
            email=f"{bad_status}@alpha.edu",
            password_hash="x",
            role="student",
            status=bad_status,
            name="Bad",
        )
        with pytest.raises(HTTPException) as exc:
            require_active_user(fake)
        assert exc.value.status_code == 403


def test_capability_matrix_and_advisor_read_only(sqlite_ctx):
    db = sqlite_ctx["db"]
    club1 = sqlite_ctx["club1"]

    # Faculty coordinator holds every club capability EXCEPT manage_faculty_roles
    # and scan_qr (which requires explicit event scanner duty).
    for cap in ClubCapability:
        if cap in (ClubCapability.MANAGE_FACULTY_ROLES, ClubCapability.SCAN_QR):
            with pytest.raises(HTTPException) as exc:
                require_club_capability(db, club1.id, sqlite_ctx["fac1"], cap)
            assert exc.value.status_code == 403
            continue
        c, roles = require_club_capability(db, club1.id, sqlite_ctx["fac1"], cap)
        assert c.id == club1.id
        assert "faculty_coordinator" in roles

    # Club Head does NOT receive default scan_qr either.
    assert ClubCapability.SCAN_QR not in ROLE_CAPABILITIES["club_head"]

    # Advisor is strictly read-only: VIEW_PRIVATE allowed, every other capability 403.
    require_club_read_private(db, club1.id, sqlite_ctx["adv1"])
    for cap in ClubCapability:
        if cap == ClubCapability.VIEW_PRIVATE:
            continue
        with pytest.raises(HTTPException) as exc:
            require_club_capability(db, club1.id, sqlite_ctx["adv1"], cap)
        assert exc.value.status_code == 403

    # Student coordinator gets ONLY explicitly approved capabilities — NO faculty-only ones.
    approved = ROLE_CAPABILITIES["club_head"]
    assert approved.isdisjoint(FACULTY_ONLY_CAPABILITIES)
    for cap in approved:
        require_club_capability(db, club1.id, sqlite_ctx["scoord1"], cap)
    for cap in FACULTY_ONLY_CAPABILITIES:
        with pytest.raises(HTTPException) as exc:
            require_club_capability(db, club1.id, sqlite_ctx["scoord1"], cap)
        assert exc.value.status_code == 403


def test_custom_title_and_removed_roles_never_escalate(sqlite_ctx):
    db = sqlite_ctx["db"]
    club1 = sqlite_ctx["club1"]

    # Member with custom_title="President" has zero management capabilities.
    for cap in ClubCapability:
        with pytest.raises(HTTPException) as exc:
            require_club_capability(db, club1.id, sqlite_ctx["mem1"], cap)
        assert exc.value.status_code == 403

    # Student coordinator with deceptive custom_title="Faculty Coordinator" cannot bypass guard.
    with pytest.raises(HTTPException) as exc:
        require_club_roles(db, club1.id, sqlite_ctx["scoord1"], {"faculty_coordinator"})
    assert exc.value.status_code == 403

    # Soft-removed student coordinator retains zero access.
    with pytest.raises(HTTPException) as exc:
        require_club_read_private(db, club1.id, sqlite_ctx["outsider1"])
    assert exc.value.status_code == 403


def test_permissions_json_strict_empty_allowlist():
    assert assert_empty_permissions_json({}) == {}
    for bad in ({"appoint_faculty": True}, {"toggle_payments": True}, [], "{}", None):
        with pytest.raises(HTTPException) as exc:
            assert_empty_permissions_json(bad)
        assert exc.value.status_code == 403

    ok = ClubRoleAppointRequest(user_id=uuid.uuid4(), role="club_head", permissions_json={})
    assert ok.permissions_json == {}

    # Phase 2: student delegated allowlist accepts non-faculty capability flags and rejects faculty-only / unknown keys.
    allowed = ClubRoleAppointRequest(
        user_id=uuid.uuid4(),
        role="club_head",
        permissions_json={"create_activity": True},
    )
    assert allowed.permissions_json == {"create_activity": True}
    from app.services.club_authz import validate_delegated_permissions

    with pytest.raises(HTTPException) as exc2:
        validate_delegated_permissions("club_head", {"edit_club": True})
    assert exc2.value.status_code == 403


def test_founder_override_boundaries(sqlite_ctx):
    db = sqlite_ctx["db"]
    club1 = sqlite_ctx["club1"]
    founder = sqlite_ctx["founder"]

    # Founders MUST NOT gain general private club access.
    with pytest.raises(HTTPException) as exc:
        get_club_in_college(db, club1.id, founder)
    assert exc.value.status_code == 403

    with pytest.raises(HTTPException) as exc:
        require_club_read_private(db, club1.id, founder)
    assert exc.value.status_code == 403

    for cap in ClubCapability:
        with pytest.raises(HTTPException) as exc:
            require_club_capability(db, club1.id, founder, cap)
        assert exc.value.status_code == 403

    # Active founder succeeds ONLY on the dedicated recovery helper.
    recovered = get_club_for_founder_recovery(db, club1.id, founder)
    assert recovered.id == club1.id

    # Inactive founder and non-founders rejected on the recovery helper.
    for denied in (sqlite_ctx["founder_disabled"], sqlite_ctx["fac1"], sqlite_ctx["scoord1"]):
        with pytest.raises(HTTPException) as exc:
            get_club_for_founder_recovery(db, club1.id, denied)
        assert exc.value.status_code == 403


def test_cross_college_isolation_returns_404(sqlite_ctx):
    db = sqlite_ctx["db"]
    club1 = sqlite_ctx["club1"]
    club2 = sqlite_ctx["club2"]

    for other_user in (sqlite_ctx["fac2"], sqlite_ctx["stu2"]):
        with pytest.raises(HTTPException) as exc:
            get_club_in_college(db, club1.id, other_user)
        assert exc.value.status_code == 404

        with pytest.raises(HTTPException) as exc:
            require_club_read_private(db, club1.id, other_user)
        assert exc.value.status_code == 404

    with pytest.raises(HTTPException) as exc:
        get_club_in_college(db, club2.id, sqlite_ctx["fac1"])
    assert exc.value.status_code == 404


def test_sole_faculty_coordinator_protection(sqlite_ctx):
    db = sqlite_ctx["db"]
    club1 = sqlite_ctx["club1"]
    c1 = sqlite_ctx["c1"]
    fac1 = sqlite_ctx["fac1"]
    fac1_b = sqlite_ctx["fac1_b"]

    # Only 1 active faculty coordinator -> blocked with 409 (advisor / student coord do NOT count).
    with pytest.raises(HTTPException) as exc:
        assert_not_sole_faculty_coordinator(db, club1.id, c1.id, fac1.id)
    assert exc.value.status_code == 409

    # Adding a second active faculty coordinator allows either one to leave.
    db.add(ClubRole(college_id=c1.id, club_id=club1.id, user_id=fac1_b.id, role="faculty_coordinator"))
    db.flush()
    locked = assert_not_sole_faculty_coordinator(db, club1.id, c1.id, fac1.id)
    assert len(locked) == 2


def test_sole_faculty_coordinator_ignores_disabled_and_mismatched_users(sqlite_ctx):
    db = sqlite_ctx["db"]
    c1 = sqlite_ctx["c1"]
    club1 = sqlite_ctx["club1"]
    fac1 = sqlite_ctx["fac1"]
    fac1_b = sqlite_ctx["fac1_b"]
    mem1 = sqlite_ctx["mem1"]

    # Second faculty user is disabled -> MUST NOT satisfy sole coordinator requirement.
    fac1_b.status = "disabled"
    db.add(ClubRole(college_id=c1.id, club_id=club1.id, user_id=fac1_b.id, role="faculty_coordinator"))
    # Student erroneously holding faculty_coordinator -> MUST NOT satisfy sole coordinator requirement.
    db.add(ClubRole(college_id=c1.id, club_id=club1.id, user_id=mem1.id, role="faculty_coordinator"))
    db.flush()

    with pytest.raises(HTTPException) as exc:
        assert_not_sole_faculty_coordinator(db, club1.id, c1.id, fac1.id)
    assert exc.value.status_code == 409

    # Re-activating the second faculty user allows removal again.
    fac1_b.status = "active"
    db.flush()
    locked = assert_not_sole_faculty_coordinator(db, club1.id, c1.id, fac1.id)
    assert len(locked) >= 2


def test_mismatched_user_and_club_roles_never_grant_capabilities(sqlite_ctx):
    db = sqlite_ctx["db"]
    c1 = sqlite_ctx["c1"]
    club1 = sqlite_ctx["club1"]
    mem1 = sqlite_ctx["mem1"]
    fac1_b = sqlite_ctx["fac1_b"]

    # Student erroneously assigned faculty_coordinator & advisor rows MUST NOT gain capabilities.
    db.add_all(
        [
            ClubRole(college_id=c1.id, club_id=club1.id, user_id=mem1.id, role="faculty_coordinator"),
            ClubRole(college_id=c1.id, club_id=club1.id, user_id=mem1.id, role="faculty_advisor"),
            # Faculty erroneously assigned student_coordinator & member rows MUST NOT gain those roles.
            ClubRole(college_id=c1.id, club_id=club1.id, user_id=fac1_b.id, role="club_head"),
            ClubRole(college_id=c1.id, club_id=club1.id, user_id=fac1_b.id, role="member"),
        ]
    )
    db.flush()

    assert get_active_roles(db, club1.id, c1.id, mem1.id, user_role=mem1.role) == {"member"}
    assert get_active_roles(db, club1.id, c1.id, fac1_b.id, user_role=fac1_b.role) == set()

    for cap in ClubCapability:
        with pytest.raises(HTTPException) as exc:
            require_club_capability(db, club1.id, mem1, cap)
        assert exc.value.status_code == 403

    with pytest.raises(HTTPException) as exc:
        require_club_roles(db, club1.id, mem1, {"faculty_coordinator", "faculty_advisor"})
    assert exc.value.status_code == 403

    with pytest.raises(HTTPException) as exc:
        require_club_roles(db, club1.id, fac1_b, {"club_head", "member"})
    assert exc.value.status_code == 403

    # Disabled faculty user holding a valid faculty_coordinator row gets zero active roles.
    fac1_b.status = "disabled"
    db.add(ClubRole(college_id=c1.id, club_id=club1.id, user_id=fac1_b.id, role="faculty_coordinator"))
    db.flush()
    assert get_active_roles(db, club1.id, c1.id, fac1_b.id) == set()


def test_handover_schema_separates_target_respond_and_initiator_cancel():
    assert ClubHandoverRespondRequest(decision="accepted").decision == "accepted"
    assert ClubHandoverRespondRequest(decision="declined").decision == "declined"
    with pytest.raises(ValidationError):
        ClubHandoverRespondRequest(decision="cancelled")  # type: ignore[arg-type]

    cancel = ClubHandoverCancelRequest(note="Changed plans")
    assert cancel.note == "Changed plans"
    assert ClubHandoverCancelRequest().note is None


def test_stage2_schema_bounds_and_ticket_color_validation():
    ok = ClubCreateRequest(
        name="Robotics Club",
        slug="robotics-club",
        ticket_color="#1A2B3C",
        application_form_json=[{"id": "q1", "label": "Why join?"}],
    )
    assert ok.ticket_color == "#1A2B3C"
    assert ClubUpdateRequest(ticket_color="#abcdef").ticket_color == "#abcdef"

    for bad_color in ("red", "#123", "#GGGGGG", "123456", "#12345678"):
        with pytest.raises(ValidationError):
            ClubCreateRequest(name="Bad Color", slug="bad-color", ticket_color=bad_color)
        with pytest.raises(ValidationError):
            ClubUpdateRequest(ticket_color=bad_color)

    too_many_fields = [{"id": f"q{i}"} for i in range(MAX_APPLICATION_FORM_FIELDS + 1)]
    with pytest.raises(ValidationError):
        ClubCreateRequest(name="Too Many", slug="too-many", application_form_json=too_many_fields)
    with pytest.raises(ValidationError):
        ClubUpdateRequest(application_form_json=too_many_fields)

    too_large_form = [{"id": "q1", "label": "x" * 17_000}]
    with pytest.raises(ValidationError):
        ClubCreateRequest(name="Too Big", slug="too-big", application_form_json=too_large_form)

    deep_form = [{"a": {"b": {"c": {"d": {"e": 1}}}}}]
    with pytest.raises(ValidationError):
        ClubCreateRequest(name="Too Deep", slug="too-deep", application_form_json=deep_form)

    assert ClubApplicationCreateRequest(answers_json={"q1": "Yes"}).answers_json == {"q1": "Yes"}
    too_many_answers = {f"q{i}": "v" for i in range(MAX_APPLICATION_ANSWERS + 1)}
    with pytest.raises(ValidationError):
        ClubApplicationCreateRequest(answers_json=too_many_answers)
    with pytest.raises(ValidationError):
        ClubApplicationCreateRequest(answers_json={"q1": "x" * 17_000})
    with pytest.raises(ValidationError):
        ClubApplicationCreateRequest(answers_json={"a": {"b": {"c": {"d": {"e": 1}}}}})


def test_empty_stub_routers_have_no_premature_endpoints():
    # All Stage 2 club workstreams (/clubs, /manage/clubs, /founder/clubs) are now implemented.
    paths = set(app.openapi()["paths"].keys())
    assert "/api/v1/clubs" in paths
    assert "/api/v1/clubs/{club_id}/join" in paths
    assert "/api/v1/manage/clubs" in paths
    assert "/api/v1/manage/clubs/{club_id}/application-form" in paths
    assert "/api/v1/founder/clubs/{club_id}/reassign-coordinator" in paths


@pytest.mark.skipif(
    not (PG_MIG_URL and PG_APP_URL),
    reason="Set TEST_PHASE0_MIGRATION_URL and TEST_PHASE0_APP_URL for isolated PG tests.",
)
def test_phase0_authz_under_restricted_postgres_rls():
    admin_eng = create_engine(PG_MIG_URL, future=True)
    app_eng = create_engine(PG_APP_URL, future=True)
    AdminSession = sessionmaker(bind=admin_eng, future=True)
    AppSession = sessionmaker(bind=app_eng, future=True)
    tag = uuid.uuid4().hex[:8]

    try:
        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            c1 = College(name=f"P0A {tag}", slug=f"p0a-{tag}", timezone="Asia/Kolkata")
            c2 = College(name=f"P0B {tag}", slug=f"p0b-{tag}", timezone="Asia/Kolkata")
            db.add_all([c1, c2])
            db.flush()
            pw = hash_password("TestPass#123")
            now = datetime.now(UTC)
            founder = User(
                college_id=None,
                email=f"f.{tag}@campusline.app",
                password_hash=pw,
                role="founder",
                status="active",
                name="Founder",
                email_verified_at=now,
            )
            fac1 = User(
                college_id=c1.id,
                email=f"f1.{tag}@p0a.edu",
                password_hash=pw,
                role="faculty",
                status="active",
                name="Fac1",
                email_verified_at=now,
            )
            fac2 = User(
                college_id=c2.id,
                email=f"f2.{tag}@p0b.edu",
                password_hash=pw,
                role="faculty",
                status="active",
                name="Fac2",
                email_verified_at=now,
            )
            fac1_b = User(
                college_id=c1.id,
                email=f"f1b.{tag}@p0a.edu",
                password_hash=pw,
                role="faculty",
                status="active",
                name="Fac1B",
                email_verified_at=now,
            )
            db.add_all([founder, fac1, fac2, fac1_b])
            db.flush()
            club1 = Club(
                college_id=c1.id,
                name=f"Club {tag}",
                slug=f"club-{tag}",
                category="Tech",
                created_by_user_id=fac1.id,
            )
            db.add(club1)
            db.flush()
            db.add(
                ClubRole(
                    college_id=c1.id,
                    club_id=club1.id,
                    user_id=fac1.id,
                    role="faculty_coordinator",
                )
            )
            db.commit()
            c1_id, c2_id, club1_id = c1.id, c2.id, club1.id
            founder_id, fac1_id, fac2_id, fac1_b_id = founder.id, fac1.id, fac2.id, fac1_b.id

        # 1. Cross-college lookup blocked by both authz AND RLS under restricted campusline_app.
        with AppSession() as app_db:
            assert (
                app_db.execute(text("SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user")).scalar()
                is False
            )
            set_rls_context(app_db, college_id=c2_id, is_founder=False, current_user_id=fac2_id)
            fac2_row = app_db.query(User).filter(User.id == fac2_id).one()
            with pytest.raises(HTTPException) as exc:
                get_club_in_college(app_db, club1_id, fac2_row)
            assert exc.value.status_code == 404

        # 2. Founder recovery helper finds club and restores app.is_system == 'false' in-transaction.
        with AppSession() as app_db:
            set_rls_context(app_db, is_founder=True, current_user_id=founder_id)
            founder_row = app_db.query(User).filter(User.id == founder_id).one()
            recovered = get_club_for_founder_recovery(app_db, club1_id, founder_row)
            assert recovered.id == club1_id
            is_sys = app_db.execute(text("SELECT current_setting('app.is_system', true)")).scalar()
            assert is_sys == "false"
            with pytest.raises(HTTPException) as exc:
                require_club_read_private(app_db, club1_id, founder_row)
            assert exc.value.status_code == 403

        # 3. Sole coordinator FOR UPDATE check under restricted role blocks removal (409),
        #    locks club_roles ONLY (never users), and ignores disabled second coordinators.
        with AppSession() as app_db, AppSession() as other_db:
            set_rls_context(app_db, college_id=c1_id, is_founder=False, current_user_id=fac1_id)
            with pytest.raises(HTTPException) as exc:
                assert_not_sole_faculty_coordinator(app_db, club1_id, c1_id, fac1_id)
            assert exc.value.status_code == 409

            # Concurrent session: club_roles row MUST be locked, while users row MUST remain unlocked.
            set_rls_context(other_db, college_id=c1_id, is_founder=False, current_user_id=fac1_id)
            with pytest.raises(OperationalError):
                other_db.execute(
                    text("SELECT id FROM club_roles WHERE club_id = :cid FOR UPDATE NOWAIT"),
                    {"cid": club1_id},
                ).all()
            other_db.rollback()

            set_rls_context(other_db, college_id=c1_id, is_founder=False, current_user_id=fac1_id)
            unlocked_user = other_db.execute(
                text("SELECT id FROM users WHERE id = :uid FOR UPDATE NOWAIT"),
                {"uid": fac1_id},
            ).scalar()
            assert unlocked_user == fac1_id
            other_db.rollback()

            # Disabled second coordinator MUST NOT satisfy sole coordinator requirement.
            with AdminSession() as adm:
                set_rls_context(adm, is_system=True)
                adm.execute(
                    text("UPDATE users SET status = 'disabled' WHERE id = :uid"),
                    {"uid": fac1_b_id},
                )
                adm.add(
                    ClubRole(
                        college_id=c1_id,
                        club_id=club1_id,
                        user_id=fac1_b_id,
                        role="faculty_coordinator",
                    )
                )
                adm.commit()

            try:
                with pytest.raises(HTTPException) as exc:
                    assert_not_sole_faculty_coordinator(app_db, club1_id, c1_id, fac1_id)
                assert exc.value.status_code == 409

                with AdminSession() as adm:
                    set_rls_context(adm, is_system=True)
                    adm.execute(
                        text("UPDATE users SET status = 'active' WHERE id = :uid"),
                        {"uid": fac1_b_id},
                    )
                    adm.commit()

                locked = assert_not_sole_faculty_coordinator(app_db, club1_id, c1_id, fac1_id)
                assert len(locked) == 2
            finally:
                app_db.rollback()

        # 4. temporary_system_rls_context restores all 4 GUCs even on a caught non-DB exception.
        with AppSession() as app_db:
            set_rls_context(app_db, college_id=c1_id, is_founder=False, current_user_id=fac1_id)
            with pytest.raises(ValueError, match="non-db boom"), temporary_system_rls_context(app_db):
                cur_sys = app_db.execute(text("SELECT current_setting('app.is_system', true)")).scalar()
                assert cur_sys == "true"
                raise ValueError("non-db boom")

            gucs = app_db.execute(
                text(
                    """
                    SELECT
                        current_setting('app.current_college_id', true),
                        current_setting('app.is_founder', true),
                        current_setting('app.current_user_id', true),
                        current_setting('app.is_system', true)
                    """
                )
            ).one()
            assert tuple(gucs) == (str(c1_id), "false", str(fac1_id), "false")
            app_db.rollback()
    finally:
        admin_eng.dispose()
        app_eng.dispose()
