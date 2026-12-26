"""PR #3 tests: Stage 2B joining_mode, MANAGE_APPLICATION_FORMS, scoped founder recovery RLS, and PG concurrency helpers."""

from __future__ import annotations

import os
import uuid
from datetime import UTC, datetime

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import sessionmaker

from app.core.database import (
    handle_pg_concurrency_error,
    set_rls_context,
    temporary_founder_recovery_rls_context,
)
from app.core.security import hash_password
from app.models.stage1 import College, User
from app.models.stage2 import (
    Club,
    ClubApplication,
    ClubFollow,
    ClubHandover,
    ClubRole,
    ClubVisit,
)
from app.schemas.stage2 import (
    ClubApplicationFormUpdateRequest,
    ClubCreateRequest,
    ClubUpdateRequest,
)
from app.services.club_authz import (
    FACULTY_ONLY_CAPABILITIES,
    ROLE_CAPABILITIES,
    ClubCapability,
)

PG_MIG_URL = os.getenv("TEST_STAGE2B_MIGRATION_URL") or os.getenv("TEST_STAGE2A_MIGRATION_URL")
PG_APP_URL = os.getenv("TEST_STAGE2B_APP_URL") or os.getenv("TEST_STAGE2A_APP_URL")


def test_student_coordinator_has_manage_application_forms_but_not_edit_club():
    student_caps = ROLE_CAPABILITIES["student_coordinator"]
    faculty_caps = ROLE_CAPABILITIES["faculty_coordinator"]
    advisor_caps = ROLE_CAPABILITIES["advisor"]
    member_caps = ROLE_CAPABILITIES["member"]

    assert ClubCapability.MANAGE_APPLICATION_FORMS in student_caps
    assert ClubCapability.MANAGE_APPLICATION_FORMS in faculty_caps
    assert ClubCapability.MANAGE_APPLICATION_FORMS not in advisor_caps
    assert ClubCapability.MANAGE_APPLICATION_FORMS not in member_caps

    assert ClubCapability.EDIT_CLUB in FACULTY_ONLY_CAPABILITIES
    assert ClubCapability.EDIT_CLUB not in student_caps
    assert ClubCapability.MANAGE_APPLICATION_FORMS not in FACULTY_ONLY_CAPABILITIES


def test_joining_mode_and_application_form_schemas():
    created_default = ClubCreateRequest(name="Chess Club", slug="chess-club")
    assert created_default.joining_mode == "application"

    created_open = ClubCreateRequest(name="Open Club", slug="open-club", joining_mode="open")
    assert created_open.joining_mode == "open"

    with pytest.raises(ValidationError):
        ClubCreateRequest(name="Bad Club", slug="bad-club", joining_mode="instant")  # type: ignore[arg-type]

    assert ClubUpdateRequest(joining_mode="open").joining_mode == "open"
    assert ClubApplicationFormUpdateRequest(
        application_form_json=[{"id": "why", "label": "Why?", "type": "text", "required": True}]
    ).application_form_json

    with pytest.raises(ValidationError):
        ClubApplicationFormUpdateRequest(
            application_form_json=[{"id": f"q{i}"} for i in range(31)]
        )


def test_handle_pg_concurrency_error_rolls_back_and_maps_codes():
    class _FakeOrig:
        def __init__(self, sqlstate: str):
            self.sqlstate = sqlstate

    class _FakeDB:
        def __init__(self):
            self.rolled_back = False

        def rollback(self):
            self.rolled_back = True

    for code in ("55P03", "40P01"):
        fake_db = _FakeDB()
        exc = OperationalError("stmt", {}, _FakeOrig(code))
        with pytest.raises(HTTPException) as http_exc:
            handle_pg_concurrency_error(fake_db, exc)  # type: ignore[arg-type]
        assert fake_db.rolled_back is True
        assert http_exc.value.status_code == 409

    # Non-concurrency OperationalError rolls back and re-raises unchanged.
    fake_db = _FakeDB()
    other_exc = OperationalError("stmt", {}, _FakeOrig("08006"))
    with pytest.raises(OperationalError):
        handle_pg_concurrency_error(fake_db, other_exc)  # type: ignore[arg-type]
    assert fake_db.rolled_back is True


@pytest.mark.skipif(
    not (PG_MIG_URL and PG_APP_URL),
    reason="Set TEST_STAGE2B_MIGRATION_URL and TEST_STAGE2B_APP_URL for isolated PG tests.",
)
def test_stage2b_joining_mode_and_scoped_founder_recovery_rls():
    admin_eng = create_engine(PG_MIG_URL, future=True)
    app_eng = create_engine(PG_APP_URL, future=True)
    AdminSession = sessionmaker(bind=admin_eng, future=True)
    AppSession = sessionmaker(bind=app_eng, future=True)
    tag = uuid.uuid4().hex[:8]

    try:
        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            c1 = College(name=f"S2BA {tag}", slug=f"s2ba-{tag}", timezone="Asia/Kolkata")
            c2 = College(name=f"S2BB {tag}", slug=f"s2bb-{tag}", timezone="Asia/Kolkata")
            db.add_all([c1, c2])
            db.flush()

            pw = hash_password("TestPass#123")
            now = datetime.now(UTC)

            def mk(college_id, email, role, status="active"):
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

            founder_active = mk(None, f"fa.{tag}@campusline.app", "founder", "active")
            founder_disabled = mk(None, f"fd.{tag}@campusline.app", "founder", "disabled")
            fac1 = mk(c1.id, f"f1.{tag}@s2ba.edu", "faculty_mgmt")
            fac1_new = mk(c1.id, f"f1n.{tag}@s2ba.edu", "faculty_mgmt")
            fac2 = mk(c2.id, f"f2.{tag}@s2bb.edu", "faculty_mgmt")
            stu1 = mk(c1.id, f"s1.{tag}@s2ba.edu", "student")

            club_a = Club(
                college_id=c1.id,
                name=f"ClubA {tag}",
                slug=f"cluba-{tag}",
                category="Tech",
                created_by_user_id=fac1.id,
            )
            club_b = Club(
                college_id=c2.id,
                name=f"ClubB {tag}",
                slug=f"clubb-{tag}",
                category="Tech",
                joining_mode="open",
                created_by_user_id=fac2.id,
            )
            db.add_all([club_a, club_b])
            db.flush()

            coord_a = ClubRole(
                college_id=c1.id,
                club_id=club_a.id,
                user_id=fac1.id,
                role="faculty_coordinator",
            )
            member_a = ClubRole(
                college_id=c1.id,
                club_id=club_a.id,
                user_id=stu1.id,
                role="member",
            )
            db.add_all(
                [
                    coord_a,
                    member_a,
                    ClubFollow(college_id=c1.id, club_id=club_a.id, user_id=stu1.id),
                    ClubVisit(college_id=c1.id, club_id=club_a.id, user_id=stu1.id),
                    ClubApplication(
                        college_id=c1.id,
                        club_id=club_a.id,
                        user_id=stu1.id,
                        answers_json={"why": "private"},
                    ),
                    ClubHandover(
                        college_id=c1.id,
                        club_id=club_a.id,
                        from_user_id=fac1.id,
                        to_user_id=fac1_new.id,
                    ),
                ]
            )
            db.commit()

            c1_id, club_a_id = c1.id, club_a.id
            coord_a_id = coord_a.id
            founder_active_id = founder_active.id
            founder_disabled_id = founder_disabled.id
            fac1_new_id = fac1_new.id
            stu1_id = stu1.id

            # Verify default joining_mode & DB CHECK constraint.
            assert club_a.joining_mode == "application"
            assert club_b.joining_mode == "open"
            with pytest.raises(IntegrityError), db.begin_nested():
                db.execute(
                    text("UPDATE clubs SET joining_mode = 'invalid' WHERE id = :id"),
                    {"id": str(club_a_id)},
                )

        # 1. Ordinary founder session (no recovery_club_id) sees 0 rows in ALL 6 Stage 2 tables.
        with AppSession() as app_db:
            assert (
                app_db.execute(text("SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user")).scalar()
                is False
            )
            set_rls_context(app_db, is_founder=True, current_user_id=founder_active_id)
            for table in (
                "clubs",
                "club_roles",
                "club_follows",
                "club_applications",
                "club_handovers",
                "club_visits",
            ):
                cnt = app_db.execute(text(f"SELECT COUNT(*) FROM {table}")).scalar()
                assert cnt == 0, f"Ordinary founder session leaked {cnt} rows from {table}"

        # 2. Inactive founder under recovery context sees 0 rows and returns false.
        with (
            AppSession() as app_db,
            temporary_founder_recovery_rls_context(
                app_db, founder_user_id=founder_disabled_id, club_id=club_a_id
            ),
        ):
            assert app_db.execute(text("SELECT COUNT(*) FROM clubs")).scalar() == 0
            assert app_db.execute(text("SELECT COUNT(*) FROM club_roles")).scalar() == 0
            assert (
                app_db.execute(
                    text("SELECT public.is_active_founder_recovery(:cid)"),
                    {"cid": str(club_a_id)},
                ).scalar()
                is False
            )

        # 3. Active founder recovery context for club_a ONLY:
        #    - Sees club_a (NOT club_b)
        #    - Sees faculty_coordinator role on club_a (NOT member role)
        #    - Sees 0 rows in private tables (applications, handovers, follows, visits)
        #    - Immutability trigger blocks changing user_id/role/club_id/college_id
        #    - Can INSERT new faculty_coordinator stamped with appointed_by_founder_id
        #    - Can soft-remove old faculty_coordinator stamped with removed_by_founder_id
        #    - Restores prior app.is_system and app.recovery_club_id on exit
        with AppSession() as app_db:
            set_rls_context(app_db, is_founder=True, current_user_id=founder_active_id)
            with temporary_founder_recovery_rls_context(
                app_db, founder_user_id=founder_active_id, club_id=club_a_id
            ):
                club_ids = [r[0] for r in app_db.query(Club.id).all()]
                assert club_ids == [club_a_id]

                role_rows = app_db.query(ClubRole).all()
                assert [r.id for r in role_rows] == [coord_a_id]

                for priv_table in ("club_applications", "club_handovers", "club_follows", "club_visits"):
                    assert app_db.execute(text(f"SELECT COUNT(*) FROM {priv_table}")).scalar() == 0

                # Immutability trigger blocks altering user_id / role / custom_title / club_id.
                for sql, params in (
                    (
                        "UPDATE club_roles SET user_id = :u, removed_at = now(), removed_by_founder_id = :f WHERE id = :id",
                        {"u": str(stu1_id), "f": str(founder_active_id), "id": str(coord_a_id)},
                    ),
                    (
                        "UPDATE club_roles SET role = 'member', removed_at = now(), removed_by_founder_id = :f WHERE id = :id",
                        {"f": str(founder_active_id), "id": str(coord_a_id)},
                    ),
                    (
                        "UPDATE club_roles SET custom_title = 'Hacked', removed_at = now(), removed_by_founder_id = :f WHERE id = :id",
                        {"f": str(founder_active_id), "id": str(coord_a_id)},
                    ),
                ):
                    with pytest.raises((IntegrityError, Exception)), app_db.begin_nested():
                        app_db.execute(text(sql), params)

                # Allowed: INSERT new faculty_coordinator stamped with appointed_by_founder_id.
                new_coord = ClubRole(
                    college_id=c1_id,
                    club_id=club_a_id,
                    user_id=fac1_new_id,
                    role="faculty_coordinator",
                    appointed_by_founder_id=founder_active_id,
                )
                app_db.add(new_coord)
                app_db.flush()

                # Allowed: soft-remove existing faculty_coordinator stamped with removed_by_founder_id.
                old_row = app_db.query(ClubRole).filter(ClubRole.id == coord_a_id).one()
                old_row.removed_at = datetime.now(UTC)
                old_row.removed_by_founder_id = founder_active_id
                old_row.removal_reason = "Recovered stuck coordinator"
                app_db.flush()

            assert app_db.execute(text("SELECT current_setting('app.is_system', true)")).scalar() == "false"
            assert app_db.execute(text("SELECT current_setting('app.recovery_club_id', true)")).scalar() == ""
            app_db.commit()
    finally:
        admin_eng.dispose()
        app_eng.dispose()
