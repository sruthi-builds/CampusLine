"""PR #6 tests: exhaustive student_coordinator permission boundaries & RLS verification."""

from __future__ import annotations

import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db, set_rls_context
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.stage1 import College, User, UserSession
from app.models.stage2 import Club, ClubApplication, ClubHandover, ClubRole

PG_MIG_URL = os.getenv("TEST_STAGE2B_MIGRATION_URL") or os.getenv("TEST_STUDENT_CLUBS_MIGRATION_URL")
PG_APP_URL = os.getenv("TEST_STAGE2B_APP_URL") or os.getenv("TEST_STUDENT_CLUBS_APP_URL")


def _auth(db, user: User) -> dict[str, str]:
    sess = UserSession(
        user_id=user.id,
        refresh_token_hash=uuid.uuid4().hex + uuid.uuid4().hex,
        expires_at=datetime.now(UTC) + timedelta(days=7),
    )
    db.add(sess)
    db.flush()
    token, _ = create_access_token(
        user_id=user.id,
        session_id=sess.id,
        role=user.role,
        college_id=user.college_id,
        status=user.status,
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture()
def sc_env():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)

    def override_get_db():
        db = SessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db

    with SessionLocal() as db:
        c1 = College(name="Alpha U", slug="alpha-u", timezone="Asia/Kolkata")
        c2 = College(name="Beta U", slug="beta-u", timezone="Asia/Kolkata")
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

        fac1 = mk(c1.id, "fac1@alpha.edu", "faculty_mgmt")
        fac1_b = mk(c1.id, "fac1b@alpha.edu", "faculty_mgmt")
        fac2 = mk(c2.id, "fac2@beta.edu", "faculty_mgmt")
        sc = mk(c1.id, "sc@alpha.edu", "student")
        plain_mem = mk(c1.id, "mem@alpha.edu", "student")
        applicant = mk(c1.id, "app@alpha.edu", "student")
        other_stu = mk(c1.id, "other@alpha.edu", "student")

        club1 = Club(
            college_id=c1.id,
            name="Design Guild",
            slug="design-guild",
            category="Arts",
            created_by_user_id=fac1.id,
        )
        club2 = Club(
            college_id=c2.id,
            name="Beta Guild",
            slug="beta-guild",
            category="Arts",
            created_by_user_id=fac2.id,
        )
        db.add_all([club1, club2])
        db.flush()

        fac_role = ClubRole(college_id=c1.id, club_id=club1.id, user_id=fac1.id, role="faculty_coordinator")
        sc_role = ClubRole(college_id=c1.id, club_id=club1.id, user_id=sc.id, role="student_coordinator")
        # Plain member with deceptive custom_title MUST NOT gain coordinator rights.
        mem_role = ClubRole(
            college_id=c1.id,
            club_id=club1.id,
            user_id=plain_mem.id,
            role="member",
            custom_title="Student Coordinator",
        )
        pending_app = ClubApplication(
            college_id=c1.id,
            club_id=club1.id,
            user_id=applicant.id,
            answers_json={},
            status="pending",
        )
        handover = ClubHandover(
            college_id=c1.id,
            club_id=club1.id,
            from_user_id=fac1.id,
            to_user_id=fac1_b.id,
            status="pending",
        )
        db.add_all([fac_role, sc_role, mem_role, pending_app, handover])

        headers = {
            "sc": _auth(db, sc),
            "plain_mem": _auth(db, plain_mem),
            "fac1": _auth(db, fac1),
        }
        db.commit()
        ids = {
            "club1": club1.id,
            "club2": club2.id,
            "fac_role": fac_role.id,
            "mem_role": mem_role.id,
            "pending_app": pending_app.id,
            "handover": handover.id,
            "other_stu": other_stu.id,
            "fac1_b": fac1_b.id,
        }

    with TestClient(app) as client:
        yield client, headers, ids

    app.dependency_overrides.pop(get_db, None)
    engine.dispose()


def test_student_coordinator_allowed_and_forbidden_matrix(sc_env):
    client, headers, ids = sc_env
    c1, c2 = ids["club1"], ids["club2"]

    # ALLOWED for student_coordinator:
    assert client.get(f"/api/v1/manage/clubs/{c1}/members", headers=headers["sc"]).status_code == 200
    assert client.get(f"/api/v1/manage/clubs/{c1}/applications", headers=headers["sc"]).status_code == 200
    assert (
        client.put(
            f"/api/v1/manage/clubs/{c1}/application-form",
            headers=headers["sc"],
            json={
                "application_form_json": [
                    {"id": "portfolio", "label": "Portfolio URL", "type": "text", "required": True},
                    {"id": "track", "label": "Track", "type": "select", "required": True, "options": ["UI", "3D"]},
                ]
            },
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/v1/manage/clubs/{c1}/applications/{ids['pending_app']}/decision",
            headers=headers["sc"],
            json={"decision": "rejected", "review_note": "Try next cycle"},
        ).status_code
        == 200
    )

    # FORBIDDEN (403) faculty-only endpoints for student_coordinator:
    forbidden_calls = [
        ("PATCH", f"/api/v1/manage/clubs/{c1}", {"name": "Renamed"}),
        ("PATCH", f"/api/v1/manage/clubs/{c1}", {"joining_mode": "open"}),
        ("PATCH", f"/api/v1/manage/clubs/{c1}/payments", {"payments_disabled": True}),
        ("POST", f"/api/v1/manage/clubs/{c1}/roles", {"user_id": str(ids["other_stu"]), "role": "student_coordinator"}),
        ("PATCH", f"/api/v1/manage/clubs/{c1}/roles/{ids['mem_role']}", {"custom_title": "VP"}),
        ("DELETE", f"/api/v1/manage/clubs/{c1}/roles/{ids['fac_role']}", None),
        ("DELETE", f"/api/v1/manage/clubs/{c1}/roles/{ids['mem_role']}", None),
        ("GET", "/api/v1/manage/clubs/handovers/incoming", None),
        ("POST", f"/api/v1/manage/clubs/{c1}/handovers", {"to_user_id": str(ids["fac1_b"])}),
        ("POST", f"/api/v1/manage/clubs/{c1}/handovers/{ids['handover']}/respond", {"decision": "accepted"}),
        ("POST", f"/api/v1/manage/clubs/{c1}/handovers/{ids['handover']}/cancel", {}),
        ("POST", f"/api/v1/founder/clubs/{c1}/reassign-coordinator", {"new_faculty_user_id": str(ids["fac1_b"]), "reason": "No access"}),
    ]
    for method, path, payload in forbidden_calls:
        resp = client.request(method, path, headers=headers["sc"], json=payload)
        assert resp.status_code == 403, f"Expected 403 on {method} {path}, got {resp.status_code}"

    # Plain member with deceptive custom_title="Student Coordinator" blocked on ALL management endpoints.
    assert client.get(f"/api/v1/manage/clubs/{c1}/applications", headers=headers["plain_mem"]).status_code == 403
    assert (
        client.put(
            f"/api/v1/manage/clubs/{c1}/application-form",
            headers=headers["plain_mem"],
            json={"application_form_json": []},
        ).status_code
        == 403
    )

    # Cross-college club returns 404.
    assert client.get(f"/api/v1/manage/clubs/{c2}/applications", headers=headers["sc"]).status_code == 404
    assert (
        client.put(
            f"/api/v1/manage/clubs/{c2}/application-form",
            headers=headers["sc"],
            json={"application_form_json": []},
        ).status_code
        == 404
    )


@pytest.mark.skipif(
    not (PG_MIG_URL and PG_APP_URL),
    reason="Set TEST_STAGE2B_MIGRATION_URL and TEST_STAGE2B_APP_URL for isolated PG tests.",
)
def test_student_coordinator_form_and_review_under_postgres_rls():
    admin_eng = create_engine(PG_MIG_URL, future=True)
    app_eng = create_engine(PG_APP_URL, future=True)
    AdminSession = sessionmaker(bind=admin_eng, future=True)
    AppSession = sessionmaker(bind=app_eng, future=True)

    def override_get_db():
        db = AppSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    tag = uuid.uuid4().hex[:8]

    try:
        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            c1 = College(name=f"SCA {tag}", slug=f"scpg-{tag}", timezone="Asia/Kolkata")
            db.add(c1)
            db.flush()
            pw = hash_password("TestPass#123")
            now = datetime.now(UTC)
            fac = User(college_id=c1.id, email=f"f.{tag}@sc.edu", password_hash=pw, role="faculty_mgmt", status="active", name="Fac", email_verified_at=now)
            sc = User(college_id=c1.id, email=f"sc.{tag}@sc.edu", password_hash=pw, role="student", status="active", name="SC", email_verified_at=now)
            app_u = User(college_id=c1.id, email=f"a.{tag}@sc.edu", password_hash=pw, role="student", status="active", name="AppU", email_verified_at=now)
            db.add_all([fac, sc, app_u])
            db.flush()
            club = Club(college_id=c1.id, name=f"SCClub {tag}", slug=f"scclub-{tag}", category="Tech", created_by_user_id=fac.id)
            db.add(club)
            db.flush()
            db.add(ClubRole(college_id=c1.id, club_id=club.id, user_id=fac.id, role="faculty_coordinator"))
            db.add(ClubRole(college_id=c1.id, club_id=club.id, user_id=sc.id, role="student_coordinator"))
            pa = ClubApplication(college_id=c1.id, club_id=club.id, user_id=app_u.id, answers_json={})
            db.add(pa)
            db.flush()
            h_sc = _auth(db, sc)
            db.commit()
            club_id, pa_id = club.id, pa.id

        with TestClient(app) as client:
            r_form = client.put(
                f"/api/v1/manage/clubs/{club_id}/application-form",
                headers=h_sc,
                json={"application_form_json": [{"id": "why", "label": "Why?", "type": "text", "required": True}]},
            )
            assert r_form.status_code == 200
            r_dec = client.post(
                f"/api/v1/manage/clubs/{club_id}/applications/{pa_id}/decision",
                headers=h_sc,
                json={"decision": "approved"},
            )
            assert r_dec.status_code == 200 and r_dec.json()["status"] == "approved"
            assert client.patch(f"/api/v1/manage/clubs/{club_id}", headers=h_sc, json={"joining_mode": "open"}).status_code == 403

        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            assert db.execute(text("SELECT rolbypassrls FROM pg_roles WHERE rolname = 'campusline_app'")).scalar() is False
    finally:
        app.dependency_overrides.pop(get_db, None)
        admin_eng.dispose()
        app_eng.dispose()
