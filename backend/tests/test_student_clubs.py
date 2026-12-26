"""Workstream A tests: all 9 student club endpoints, RBAC, isolation, form validation, and PG concurrency."""

from __future__ import annotations

import os
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db, set_rls_context
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.stage1 import AuditLog, College, User, UserSession
from app.models.stage2 import Club, ClubApplication, ClubFollow, ClubRole, ClubVisit

PG_MIG_URL = os.getenv("TEST_STUDENT_CLUBS_MIGRATION_URL")
PG_APP_URL = os.getenv("TEST_STUDENT_CLUBS_APP_URL")


def _make_auth_headers(db, user: User) -> dict[str, str]:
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
def clubs_env():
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
        fac1 = mk_user(c1.id, "fac1@alpha.edu", "faculty_mgmt")
        stu1 = mk_user(c1.id, "stu1@alpha.edu", "student")
        stu1_b = mk_user(c1.id, "stu1b@alpha.edu", "student")
        pending_stu = mk_user(c1.id, "pend@alpha.edu", "student", status="id_review")
        stu2 = mk_user(c2.id, "stu2@beta.edu", "student")
        fac2 = mk_user(c2.id, "fac2@beta.edu", "faculty_mgmt")

        robotics_form = [
            {"id": "why", "label": "Why join?", "type": "textarea", "required": True, "max_length": 200},
            {"id": "hours", "label": "Weekly hours", "type": "number", "required": True},
            {"id": "track", "label": "Preferred track", "type": "select", "required": True, "options": ["AI", "Hardware"]},
            {"id": "skills", "label": "Skills", "type": "multi_select", "required": False, "options": ["Python", "CAD", "ROS"]},
            {"id": "agree", "label": "Agree to rules", "type": "boolean", "required": True},
        ]

        club_robotics = Club(
            college_id=c1.id,
            name="Robotics Guild",
            slug="robotics-guild",
            short_tagline="Build autonomous bots",
            description="Weekly hardware labs",
            category="Tech",
            ticket_color="#1A2B3C",
            application_form_json=robotics_form,
            created_by_user_id=fac1.id,
        )
        club_music = Club(
            college_id=c1.id,
            name="Music Collective",
            slug="music-collective",
            short_tagline="Live jams & 100% fun",
            description="Open mic nights",
            category="Cultural",
            ticket_color="#D9772B",
            application_form_json=[],
            created_by_user_id=fac1.id,
        )
        club_inactive = Club(
            college_id=c1.id,
            name="Archived Club",
            slug="archived-club",
            short_tagline="Closed for season",
            category="Tech",
            is_active=False,
            application_form_json=[],
            created_by_user_id=fac1.id,
        )
        club_beta = Club(
            college_id=c2.id,
            name="Beta Secret Club",
            slug="beta-secret",
            short_tagline="Other college only",
            category="Tech",
            created_by_user_id=fac2.id,
        )
        db.add_all([club_robotics, club_music, club_inactive, club_beta])
        db.flush()

        db.add_all(
            [
                ClubRole(college_id=c1.id, club_id=club_robotics.id, user_id=fac1.id, role="faculty_coordinator", custom_title="Head"),
                # Soft-removed role for stu1 MUST NOT grant active membership.
                ClubRole(college_id=c1.id, club_id=club_music.id, user_id=stu1.id, role="member", removed_at=now),
                # Active member role for stu1_b in club_music.
                ClubRole(college_id=c1.id, club_id=club_music.id, user_id=stu1_b.id, role="member", custom_title="Vocalist"),
                # Mismatched faculty role erroneously on stu1 MUST NOT appear in memberships.
                ClubRole(college_id=c1.id, club_id=club_music.id, user_id=stu1.id, role="advisor"),
                # Active membership in inactive club for stu1_b so member_only still reveals it.
                ClubRole(college_id=c1.id, club_id=club_inactive.id, user_id=stu1_b.id, role="member"),
            ]
        )

        headers = {
            "founder": _make_auth_headers(db, founder),
            "fac1": _make_auth_headers(db, fac1),
            "stu1": _make_auth_headers(db, stu1),
            "stu1_b": _make_auth_headers(db, stu1_b),
            "pending_stu": _make_auth_headers(db, pending_stu),
            "stu2": _make_auth_headers(db, stu2),
            "fac2": _make_auth_headers(db, fac2),
        }
        db.commit()

        ids = {
            "c1": c1.id,
            "c2": c2.id,
            "fac1": fac1.id,
            "stu1": stu1.id,
            "stu1_b": stu1_b.id,
            "stu2": stu2.id,
            "club_robotics": club_robotics.id,
            "club_music": club_music.id,
            "club_inactive": club_inactive.id,
            "club_beta": club_beta.id,
        }

    with TestClient(app) as client:
        yield client, SessionLocal, headers, ids

    app.dependency_overrides.pop(get_db, None)
    engine.dispose()


def test_discovery_search_filters_and_recent_visit_order(clubs_env):
    client, _, headers, ids = clubs_env

    # Default discovery returns only active clubs in caller's own college.
    r = client.get("/api/v1/clubs", headers=headers["stu1"])
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 2
    assert [item["name"] for item in body["items"]] == ["Music Collective", "Robotics Guild"]

    # Inactive club visit: non-member (including soft-removed/mismatched role) blocked (409);
    # active member can still record a visit (200).
    v_inact_non_member = client.post(f"/api/v1/clubs/{ids['club_inactive']}/visit", headers=headers["stu1"])
    assert v_inact_non_member.status_code == 409
    v_inact_member = client.post(f"/api/v1/clubs/{ids['club_inactive']}/visit", headers=headers["stu1_b"])
    assert v_inact_member.status_code == 200

    # Visit Robotics -> moves to the front of ticket counter!
    v = client.post(f"/api/v1/clubs/{ids['club_robotics']}/visit", headers=headers["stu1"])
    assert v.status_code == 200
    assert v.json()["club_id"] == str(ids["club_robotics"])

    time.sleep(0.02)
    v2 = client.post(f"/api/v1/clubs/{ids['club_music']}/visit", headers=headers["stu1"])
    assert v2.status_code == 200

    r = client.get("/api/v1/clubs", headers=headers["stu1"])
    assert [item["name"] for item in r.json()["items"]] == ["Music Collective", "Robotics Guild"]

    # Re-visit Robotics -> moves back to #1.
    time.sleep(0.02)
    client.post(f"/api/v1/clubs/{ids['club_robotics']}/visit", headers=headers["stu1"])
    r = client.get("/api/v1/clubs", headers=headers["stu1"])
    assert [item["name"] for item in r.json()["items"]] == ["Robotics Guild", "Music Collective"]

    # LIKE wildcard escaping: literal `%` matches "100% fun", not everything.
    r_pct = client.get("/api/v1/clubs?q=100%25", headers=headers["stu1"])
    assert r_pct.status_code == 200
    assert [i["name"] for i in r_pct.json()["items"]] == ["Music Collective"]

    # Category filter is case-insensitive.
    r_cat = client.get("/api/v1/clubs?category=cultural", headers=headers["stu1"])
    assert [i["name"] for i in r_cat.json()["items"]] == ["Music Collective"]

    # member_only includes caller's own inactive club for stu1_b.
    r_mem = client.get("/api/v1/clubs?member_only=true", headers=headers["stu1_b"])
    assert {i["id"] for i in r_mem.json()["items"]} == {
        str(ids["club_music"]),
        str(ids["club_inactive"]),
    }

    # Pagination works accurately.
    r_page = client.get("/api/v1/clubs?limit=1&offset=1", headers=headers["stu1"])
    assert r_page.json()["total"] == 2
    assert len(r_page.json()["items"]) == 1


def test_follow_unfollow_idempotent_and_separate_from_membership(clubs_env):
    client, SessionLocal, headers, ids = clubs_env

    # Double follow is idempotent and increments follower_count only once.
    f1 = client.post(f"/api/v1/clubs/{ids['club_robotics']}/follow", headers=headers["stu1"])
    f2 = client.post(f"/api/v1/clubs/{ids['club_robotics']}/follow", headers=headers["stu1"])
    assert f1.status_code == 200 and f1.json() == {"club_id": str(ids["club_robotics"]), "is_following": True}
    assert f2.status_code == 200 and f2.json()["is_following"] is True

    detail = client.get(f"/api/v1/clubs/{ids['club_robotics']}", headers=headers["stu1"])
    assert detail.status_code == 200
    d = detail.json()
    assert d["is_following"] is True
    assert d["follower_count"] == 1
    assert d["my_roles"] == []  # Following NEVER grants membership!

    # Memberships list remains empty.
    mem = client.get("/api/v1/clubs/my/memberships", headers=headers["stu1"])
    assert mem.status_code == 200 and mem.json() == []

    # following_only filter returns only followed clubs.
    r_fol = client.get("/api/v1/clubs?following_only=true", headers=headers["stu1"])
    assert [i["id"] for i in r_fol.json()["items"]] == [str(ids["club_robotics"])]

    # Inactive club cannot be newly followed (409).
    r_inact = client.post(f"/api/v1/clubs/{ids['club_inactive']}/follow", headers=headers["stu1"])
    assert r_inact.status_code == 409

    # Double unfollow is idempotent.
    u1 = client.delete(f"/api/v1/clubs/{ids['club_robotics']}/follow", headers=headers["stu1"])
    u2 = client.delete(f"/api/v1/clubs/{ids['club_robotics']}/follow", headers=headers["stu1"])
    assert u1.status_code == 200 and u1.json()["is_following"] is False
    assert u2.status_code == 200 and u2.json()["is_following"] is False

    # Audit log recorded follow & unfollow once each.
    with SessionLocal() as db:
        actions = [
            row.action
            for row in db.query(AuditLog).filter(AuditLog.actor_user_id == ids["stu1"]).all()
        ]
        assert actions.count("club.followed") == 1
        assert actions.count("club.unfollowed") == 1


def test_application_validation_duplicates_and_withdrawal(clubs_env):
    client, SessionLocal, headers, ids = clubs_env
    rob_id = ids["club_robotics"]

    valid_answers = {
        "why": "  I love building robots!  ",
        "hours": 6,
        "track": "AI",
        "skills": ["Python", "ROS", "Python"],
        "agree": True,
    }

    # Invalid/outdated forms rejected with 422.
    bad_payloads = [
        {**valid_answers, "old_removed_field": "stale"},  # outdated key
        {**valid_answers, "why": "   "},  # empty required text
        {**valid_answers, "hours": True},  # bool is NOT a valid number
        {**valid_answers, "track": "Web"},  # invalid select option
        {**valid_answers, "skills": ["Java"]},  # invalid multi-select option
        {**valid_answers, "agree": False},  # unchecked required checkbox
    ]
    for bad in bad_payloads:
        resp = client.post(
            f"/api/v1/clubs/{rob_id}/applications",
            headers=headers["stu1"],
            json={"answers_json": bad},
        )
        assert resp.status_code == 422, f"Expected 422 for {bad}, got {resp.status_code}: {resp.text}"

    # Non-finite JSON floats (NaN, Infinity, -Infinity) must be rejected with 422.
    for non_finite in ("NaN", "Infinity", "-Infinity"):
        raw_body = (
            '{"answers_json":{"why":"Excited!","hours":'
            + non_finite
            + ',"track":"AI","agree":true}}'
        )
        resp = client.post(
            f"/api/v1/clubs/{rob_id}/applications",
            headers={**headers["stu1"], "Content-Type": "application/json"},
            content=raw_body,
        )
        assert resp.status_code == 422, f"Expected 422 for {non_finite}, got {resp.status_code}: {resp.text}"

    # Inactive club rejects applications (409).
    r_closed = client.post(
        f"/api/v1/clubs/{ids['club_inactive']}/applications",
        headers=headers["stu1"],
        json={"answers_json": {}},
    )
    assert r_closed.status_code == 409

    # Already active member cannot apply (409).
    r_member = client.post(
        f"/api/v1/clubs/{ids['club_music']}/applications",
        headers=headers["stu1_b"],
        json={"answers_json": {}},
    )
    assert r_member.status_code == 409

    # Valid submission succeeds (201) and sanitizes text/deduplicates multi_select.
    created = client.post(
        f"/api/v1/clubs/{rob_id}/applications",
        headers=headers["stu1"],
        json={"answers_json": valid_answers},
    )
    assert created.status_code == 201
    app_data = created.json()
    app_id = app_data["id"]
    assert app_data["status"] == "pending"
    assert app_data["answers_json"]["why"] == "I love building robots!"
    assert app_data["answers_json"]["skills"] == ["Python", "ROS"]

    # Club detail reflects caller's pending application ID.
    detail = client.get(f"/api/v1/clubs/{rob_id}", headers=headers["stu1"])
    assert detail.json()["my_pending_application_id"] == app_id

    # Duplicate pending application blocked (409).
    dup = client.post(
        f"/api/v1/clubs/{rob_id}/applications",
        headers=headers["stu1"],
        json={"answers_json": valid_answers},
    )
    assert dup.status_code == 409

    # Another student in same college cannot see or withdraw stu1's application.
    other_apps = client.get("/api/v1/clubs/my/applications", headers=headers["stu1_b"])
    assert other_apps.json()["total"] == 0
    unauth_withdraw = client.delete(
        f"/api/v1/clubs/{rob_id}/applications/{app_id}",
        headers=headers["stu1_b"],
    )
    assert unauth_withdraw.status_code == 404

    # Wrong club_id cannot withdraw application (404).
    wrong_club_withdraw = client.delete(
        f"/api/v1/clubs/{ids['club_music']}/applications/{app_id}",
        headers=headers["stu1"],
    )
    assert wrong_club_withdraw.status_code == 404

    # Owner withdraws successfully; double withdraw returns 409.
    wd = client.delete(f"/api/v1/clubs/{rob_id}/applications/{app_id}", headers=headers["stu1"])
    assert wd.status_code == 200 and wd.json()["status"] == "withdrawn"
    wd_again = client.delete(f"/api/v1/clubs/{rob_id}/applications/{app_id}", headers=headers["stu1"])
    assert wd_again.status_code == 409

    # Re-applying after withdrawal succeeds (201), and approved/rejected cannot be withdrawn (409).
    reapp = client.post(
        f"/api/v1/clubs/{rob_id}/applications",
        headers=headers["stu1"],
        json={"answers_json": valid_answers},
    )
    assert reapp.status_code == 201
    reapp_id = reapp.json()["id"]

    with SessionLocal() as db:
        row = db.query(ClubApplication).filter(ClubApplication.id == uuid.UUID(reapp_id)).one()
        row.status = "approved"
        db.commit()

    wd_approved = client.delete(
        f"/api/v1/clubs/{rob_id}/applications/{reapp_id}",
        headers=headers["stu1"],
    )
    assert wd_approved.status_code == 409

    # Student can see both historical applications with status filtering.
    all_mine = client.get("/api/v1/clubs/my/applications", headers=headers["stu1"])
    assert all_mine.json()["total"] == 2
    only_wd = client.get("/api/v1/clubs/my/applications?status_filter=withdrawn", headers=headers["stu1"])
    assert only_wd.json()["total"] == 1


def test_rbac_cross_college_isolation_and_membership_visibility(clubs_env):
    client, _, headers, ids = clubs_env

    # Unauthenticated -> 401.
    assert client.get("/api/v1/clubs").status_code == 401

    # Inactive (id_review) user -> 403.
    assert client.get("/api/v1/clubs", headers=headers["pending_stu"]).status_code == 403

    # Founder -> 403 on ALL 9 student club endpoints.
    for method, path in (
        ("GET", "/api/v1/clubs"),
        ("GET", f"/api/v1/clubs/{ids['club_robotics']}"),
        ("POST", f"/api/v1/clubs/{ids['club_robotics']}/visit"),
        ("POST", f"/api/v1/clubs/{ids['club_robotics']}/follow"),
        ("DELETE", f"/api/v1/clubs/{ids['club_robotics']}/follow"),
        ("POST", f"/api/v1/clubs/{ids['club_robotics']}/applications"),
        ("GET", "/api/v1/clubs/my/applications"),
        ("DELETE", f"/api/v1/clubs/{ids['club_robotics']}/applications/{uuid.uuid4()}"),
        ("GET", "/api/v1/clubs/my/memberships"),
    ):
        resp = client.request(
            method,
            path,
            headers=headers["founder"],
            json={"answers_json": {}} if method == "POST" and path.endswith("/applications") else None,
        )
        assert resp.status_code == 403, f"Founder was not blocked on {method} {path}: {resp.status_code}"

    # Faculty allowed to browse/follow/visit/view own memberships, rejected on student application endpoints.
    assert client.get("/api/v1/clubs", headers=headers["fac1"]).status_code == 200
    assert client.get(f"/api/v1/clubs/{ids['club_robotics']}", headers=headers["fac1"]).status_code == 200
    assert client.post(f"/api/v1/clubs/{ids['club_robotics']}/follow", headers=headers["fac1"]).status_code == 200
    fac_mem = client.get("/api/v1/clubs/my/memberships", headers=headers["fac1"])
    assert fac_mem.status_code == 200
    assert [m["role"] for m in fac_mem.json()] == ["faculty_coordinator"]

    assert (
        client.post(
            f"/api/v1/clubs/{ids['club_music']}/applications",
            headers=headers["fac1"],
            json={"answers_json": {}},
        ).status_code
        == 403
    )
    assert client.get("/api/v1/clubs/my/applications", headers=headers["fac1"]).status_code == 403
    assert (
        client.delete(
            f"/api/v1/clubs/{ids['club_music']}/applications/{uuid.uuid4()}",
            headers=headers["fac1"],
        ).status_code
        == 403
    )

    # Cross-college isolation: Beta student gets 404 on Alpha clubs and never sees them in list.
    beta_list = client.get("/api/v1/clubs", headers=headers["stu2"])
    assert [i["id"] for i in beta_list.json()["items"]] == [str(ids["club_beta"])]
    for method, path in (
        ("GET", f"/api/v1/clubs/{ids['club_robotics']}"),
        ("POST", f"/api/v1/clubs/{ids['club_robotics']}/visit"),
        ("POST", f"/api/v1/clubs/{ids['club_robotics']}/follow"),
        ("DELETE", f"/api/v1/clubs/{ids['club_robotics']}/follow"),
        ("POST", f"/api/v1/clubs/{ids['club_robotics']}/applications"),
        ("DELETE", f"/api/v1/clubs/{ids['club_robotics']}/applications/{uuid.uuid4()}"),
    ):
        resp = client.request(
            method,
            path,
            headers=headers["stu2"],
            json={"answers_json": {}} if method == "POST" and path.endswith("/applications") else None,
        )
        assert resp.status_code == 404, f"Expected 404 cross-college on {method} {path}, got {resp.status_code}"

    # No private fields (other users' applications/emails/roles) exposed on club detail.
    detail_keys = set(client.get(f"/api/v1/clubs/{ids['club_music']}", headers=headers["stu1"]).json().keys())
    assert "members" not in detail_keys
    assert "applications" not in detail_keys
    assert "handovers" not in detail_keys

    # stu1_b memberships include only active compatible roles (2 active memberships).
    m_b = client.get("/api/v1/clubs/my/memberships", headers=headers["stu1_b"])
    assert m_b.status_code == 200
    assert {m["club_id"] for m in m_b.json()} == {str(ids["club_music"]), str(ids["club_inactive"])}


@pytest.mark.skipif(
    not (PG_MIG_URL and PG_APP_URL),
    reason="Set TEST_STUDENT_CLUBS_MIGRATION_URL and TEST_STUDENT_CLUBS_APP_URL for isolated PG tests.",
)
def test_student_clubs_postgres_rls_and_concurrent_duplicates():
    admin_eng = create_engine(PG_MIG_URL, future=True)
    app_eng = create_engine(PG_APP_URL, future=True, pool_size=6, max_overflow=4)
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
            c1 = College(name=f"SCA {tag}", slug=f"sca-{tag}", timezone="Asia/Kolkata")
            c2 = College(name=f"SCB {tag}", slug=f"scb-{tag}", timezone="Asia/Kolkata")
            db.add_all([c1, c2])
            db.flush()
            pw = hash_password("TestPass#123")
            now = datetime.now(UTC)
            fac1 = User(college_id=c1.id, email=f"f1.{tag}@sca.edu", password_hash=pw, role="faculty_mgmt", status="active", name="Fac1", email_verified_at=now)
            stu1 = User(college_id=c1.id, email=f"s1.{tag}@sca.edu", password_hash=pw, role="student", status="active", name="Stu1", email_verified_at=now)
            stu2 = User(college_id=c2.id, email=f"s2.{tag}@scb.edu", password_hash=pw, role="student", status="active", name="Stu2", email_verified_at=now)
            db.add_all([fac1, stu1, stu2])
            db.flush()
            club1 = Club(
                college_id=c1.id,
                name=f"PGClub {tag}",
                slug=f"pgclub-{tag}",
                category="Tech",
                application_form_json=[{"id": "why", "label": "Why?", "type": "text", "required": True}],
                created_by_user_id=fac1.id,
            )
            db.add(club1)
            db.flush()
            h_stu1 = _make_auth_headers(db, stu1)
            h_stu2 = _make_auth_headers(db, stu2)
            db.commit()
            club1_id, stu1_id = club1.id, stu1.id

        # 1. Cross-college student gets 404 under restricted campusline_app RLS role.
        with TestClient(app) as client:
            assert client.get(f"/api/v1/clubs/{club1_id}", headers=h_stu2).status_code == 404
            assert client.get("/api/v1/clubs", headers=h_stu1).status_code == 200

        # 2. Concurrent duplicate application submissions -> exactly one 201 and one 409.
        barrier_app = threading.Barrier(2)

        def submit_once(_):
            with TestClient(app) as local_client:
                barrier_app.wait()
                return local_client.post(
                    f"/api/v1/clubs/{club1_id}/applications",
                    headers=h_stu1,
                    json={"answers_json": {"why": "Excited to join!"}},
                ).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = sorted(pool.map(submit_once, range(2)))
        assert statuses == [201, 409], f"Expected [201, 409], got {statuses}"

        # 3. Concurrent duplicate follows -> both 200 and only 1 row.
        barrier_fol = threading.Barrier(2)

        def follow_once(_):
            with TestClient(app) as local_client:
                barrier_fol.wait()
                return local_client.post(f"/api/v1/clubs/{club1_id}/follow", headers=h_stu1).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            f_statuses = list(pool.map(follow_once, range(2)))
        assert f_statuses == [200, 200]

        # 4. Concurrent visits -> both 200 and only 1 row.
        barrier_vis = threading.Barrier(2)

        def visit_once(_):
            with TestClient(app) as local_client:
                barrier_vis.wait()
                return local_client.post(f"/api/v1/clubs/{club1_id}/visit", headers=h_stu1).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            v_statuses = list(pool.map(visit_once, range(2)))
        assert v_statuses == [200, 200]

        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            app_row = (
                db.query(ClubApplication)
                .filter(ClubApplication.club_id == club1_id, ClubApplication.user_id == stu1_id)
                .one()
            )
            created_app_id = app_row.id
            assert (
                db.query(ClubFollow)
                .filter(ClubFollow.club_id == club1_id, ClubFollow.user_id == stu1_id)
                .count()
                == 1
            )
            assert (
                db.query(ClubVisit)
                .filter(ClubVisit.club_id == club1_id, ClubVisit.user_id == stu1_id)
                .count()
                == 1
            )
            bypass = db.execute(
                text("SELECT rolbypassrls FROM pg_roles WHERE rolname = 'campusline_app'")
            ).scalar()
            assert bypass is False

        # 5. Withdraw under restricted campusline_app RLS (must not fail post-commit!).
        with TestClient(app) as client:
            wd = client.delete(
                f"/api/v1/clubs/{club1_id}/applications/{created_app_id}",
                headers=h_stu1,
            )
            assert wd.status_code == 200 and wd.json()["status"] == "withdrawn"
            assert client.get("/api/v1/clubs/my/applications", headers=h_stu1).json()["total"] == 1
            assert client.get("/api/v1/clubs/my/applications", headers=h_stu2).json()["total"] == 0
    finally:
        app.dependency_overrides.pop(get_db, None)
        admin_eng.dispose()
        app_eng.dispose()
