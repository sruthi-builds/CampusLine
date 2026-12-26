"""PR #4 tests: POST /clubs/{club_id}/join open-join flow, RBAC, isolation, and PG concurrency."""

from __future__ import annotations

import os
import threading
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
from app.models.stage2 import Club, ClubApplication, ClubRole

PG_MIG_URL = os.getenv("TEST_STUDENT_JOIN_MIGRATION_URL") or os.getenv("TEST_STUDENT_CLUBS_MIGRATION_URL")
PG_APP_URL = os.getenv("TEST_STUDENT_JOIN_APP_URL") or os.getenv("TEST_STUDENT_CLUBS_APP_URL")


def _auth_header(db, user: User) -> dict[str, str]:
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
def join_env():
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
        stu1_pending = mk_user(c1.id, "stu1p@alpha.edu", "student")
        inactive_stu = mk_user(c1.id, "pend@alpha.edu", "student", status="id_review")
        stu2 = mk_user(c2.id, "stu2@beta.edu", "student")

        open_club = Club(
            college_id=c1.id,
            name="Open Chess",
            slug="open-chess",
            category="Games",
            joining_mode="open",
            created_by_user_id=fac1.id,
        )
        app_club = Club(
            college_id=c1.id,
            name="Robotics Lab",
            slug="robotics-lab",
            category="Tech",
            joining_mode="application",
            created_by_user_id=fac1.id,
        )
        inactive_open = Club(
            college_id=c1.id,
            name="Closed Open Club",
            slug="closed-open",
            category="Games",
            joining_mode="open",
            is_active=False,
            created_by_user_id=fac1.id,
        )
        db.add_all([open_club, app_club, inactive_open])
        db.flush()

        # Simulate a legacy pending application submitted before club switched to open joining.
        legacy_app = ClubApplication(
            college_id=c1.id,
            club_id=open_club.id,
            user_id=stu1_pending.id,
            answers_json={},
            status="pending",
        )
        db.add(legacy_app)

        headers = {
            "founder": _auth_header(db, founder),
            "fac1": _auth_header(db, fac1),
            "stu1": _auth_header(db, stu1),
            "stu1_pending": _auth_header(db, stu1_pending),
            "inactive_stu": _auth_header(db, inactive_stu),
            "stu2": _auth_header(db, stu2),
        }
        db.commit()

        ids = {
            "open_club": open_club.id,
            "app_club": app_club.id,
            "inactive_open": inactive_open.id,
            "stu1": stu1.id,
            "stu1_pending": stu1_pending.id,
            "legacy_app": legacy_app.id,
        }

    with TestClient(app) as client:
        yield client, SessionLocal, headers, ids

    app.dependency_overrides.pop(get_db, None)
    engine.dispose()


def test_open_join_flow_modes_rbac_and_isolation(join_env):
    client, SessionLocal, headers, ids = join_env

    # List & detail expose joining_mode accurately.
    lst = client.get("/api/v1/clubs", headers=headers["stu1"])
    assert lst.status_code == 200
    modes = {item["slug"]: item["joining_mode"] for item in lst.json()["items"]}
    assert modes == {"open-chess": "open", "robotics-lab": "application"}

    # Auth & RBAC enforcement.
    assert client.post(f"/api/v1/clubs/{ids['open_club']}/join").status_code == 401
    assert client.post(f"/api/v1/clubs/{ids['open_club']}/join", headers=headers["inactive_stu"]).status_code == 403
    assert client.post(f"/api/v1/clubs/{ids['open_club']}/join", headers=headers["fac1"]).status_code == 403
    assert client.post(f"/api/v1/clubs/{ids['open_club']}/join", headers=headers["founder"]).status_code == 403

    # Cross-college isolation returns 404.
    assert client.post(f"/api/v1/clubs/{ids['open_club']}/join", headers=headers["stu2"]).status_code == 404

    # Inactive open club returns 409.
    assert client.post(f"/api/v1/clubs/{ids['inactive_open']}/join", headers=headers["stu1"]).status_code == 409

    # Mode mismatch guards:
    # - application-mode club rejects /join (409)
    # - open-mode club rejects /applications (409)
    assert client.post(f"/api/v1/clubs/{ids['app_club']}/join", headers=headers["stu1"]).status_code == 409
    assert (
        client.post(
            f"/api/v1/clubs/{ids['open_club']}/applications",
            headers=headers["stu1"],
            json={"answers_json": {}},
        ).status_code
        == 409
    )

    # Successful open join -> 201 active `member` role.
    r = client.post(f"/api/v1/clubs/{ids['open_club']}/join", headers=headers["stu1"])
    assert r.status_code == 201
    body = r.json()
    assert body["role"] == "member"
    assert body["club_id"] == str(ids["open_club"])
    assert body["permissions_json"] == {}

    # Duplicate join blocked (409).
    dup = client.post(f"/api/v1/clubs/{ids['open_club']}/join", headers=headers["stu1"])
    assert dup.status_code == 409

    # Membership appears in /my/memberships and club detail increments member_count.
    mems = client.get("/api/v1/clubs/my/memberships", headers=headers["stu1"]).json()
    assert [m["club_id"] for m in mems] == [str(ids["open_club"])]
    detail = client.get(f"/api/v1/clubs/{ids['open_club']}", headers=headers["stu1"]).json()
    assert detail["member_count"] == 1
    assert detail["my_roles"] == ["member"]
    assert detail["joining_mode"] == "open"

    # Legacy pending application is auto-withdrawn when student joins directly.
    r_leg = client.post(f"/api/v1/clubs/{ids['open_club']}/join", headers=headers["stu1_pending"])
    assert r_leg.status_code == 201

    with SessionLocal() as db:
        leg_row = db.query(ClubApplication).filter(ClubApplication.id == ids["legacy_app"]).one()
        assert leg_row.status == "withdrawn"
        actions = [
            row.action
            for row in db.query(AuditLog).filter(AuditLog.actor_user_id == ids["stu1"]).all()
        ]
        assert actions.count("club.joined_open") == 1


@pytest.mark.skipif(
    not (PG_MIG_URL and PG_APP_URL),
    reason="Set TEST_STUDENT_JOIN_MIGRATION_URL and TEST_STUDENT_JOIN_APP_URL for isolated PG tests.",
)
def test_open_join_postgres_rls_and_concurrent_duplicates():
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
            c1 = College(name=f"OJA {tag}", slug=f"oja-{tag}", timezone="Asia/Kolkata")
            c2 = College(name=f"OJB {tag}", slug=f"ojb-{tag}", timezone="Asia/Kolkata")
            db.add_all([c1, c2])
            db.flush()
            pw = hash_password("TestPass#123")
            now = datetime.now(UTC)
            fac1 = User(college_id=c1.id, email=f"f1.{tag}@oja.edu", password_hash=pw, role="faculty_mgmt", status="active", name="Fac1", email_verified_at=now)
            stu1 = User(college_id=c1.id, email=f"s1.{tag}@oja.edu", password_hash=pw, role="student", status="active", name="Stu1", email_verified_at=now)
            stu2 = User(college_id=c2.id, email=f"s2.{tag}@ojb.edu", password_hash=pw, role="student", status="active", name="Stu2", email_verified_at=now)
            db.add_all([fac1, stu1, stu2])
            db.flush()
            open_club = Club(
                college_id=c1.id,
                name=f"OpenPG {tag}",
                slug=f"openpg-{tag}",
                category="Games",
                joining_mode="open",
                created_by_user_id=fac1.id,
            )
            db.add(open_club)
            db.flush()
            h_stu1 = _auth_header(db, stu1)
            h_stu2 = _auth_header(db, stu2)
            db.commit()
            club_id, stu1_id = open_club.id, stu1.id

        # Cross-college student gets 404 under restricted campusline_app RLS role.
        with TestClient(app) as client:
            assert client.post(f"/api/v1/clubs/{club_id}/join", headers=h_stu2).status_code == 404

        # Concurrent duplicate joins -> exactly one 201 and one 409, single DB row.
        barrier = threading.Barrier(2)

        def join_once(_):
            with TestClient(app) as local_client:
                barrier.wait()
                return local_client.post(f"/api/v1/clubs/{club_id}/join", headers=h_stu1).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = sorted(pool.map(join_once, range(2)))
        assert statuses == [201, 409], f"Expected [201, 409], got {statuses}"

        with AdminSession() as db:
            set_rls_context(db, is_system=True)
            cnt = (
                db.query(ClubRole)
                .filter(
                    ClubRole.club_id == club_id,
                    ClubRole.user_id == stu1_id,
                    ClubRole.removed_at.is_(None),
                )
                .count()
            )
            assert cnt == 1
            bypass = db.execute(
                text("SELECT rolbypassrls FROM pg_roles WHERE rolname = 'campusline_app'")
            ).scalar()
            assert bypass is False
    finally:
        app.dependency_overrides.pop(get_db, None)
        admin_eng.dispose()
        app_eng.dispose()
