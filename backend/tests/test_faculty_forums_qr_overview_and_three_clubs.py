"""End-to-end PostgreSQL RLS tests for:
- Faculty Coordination Forum (1-club direct vs multi-club selector, includes FC/Advisor/Club Head, revocation)
- Strict default QR scanning ban (FC, Club Head, Vertical Member all 403 by default; explicit event assignment only)
- Faculty Club Activity Overview (appointment-scoped counts, zero amounts/PII, unrelated clubs excluded)
- Open Club Forums (3 clubs, student discover/join/leave/post, zero automatic club membership, staff blocked)
- Three-club idempotent plan with preserved real roles (Amrutha/Neel/Hareeni)
"""

from __future__ import annotations

import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from app.core.database import set_rls_context
from app.core.rate_limit import clear_rate_limits
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import College, User
from app.models.stage2 import Club, ClubRole, ClubTeam, ClubTeamMember
from app.models.stage3 import Event
from app.models.stage4 import Forum, ForumMember
from app.three_clubs_plan import (
    AMRUTHA_EMAIL,
    DEMO_ADVISOR_EMAIL,
    DEMO_COORD_EMAIL,
    DEMO_HEAD_EMAIL,
    HAREENI_EMAIL,
    NEEL_EMAIL,
    apply_three_clubs_plan,
)

pytestmark = pytest.mark.skipif(
    not os.environ.get("TEST_DATABASE_MIGRATION_URL"),
    reason="TEST_DATABASE_MIGRATION_URL not set",
)


def _login(client: TestClient, email: str, password: str) -> dict[str, str]:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, f"Login failed for {email}: {r.text}"
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_faculty_forum_default_qr_ban_activity_overview_open_forums_and_three_clubs():
    mig_url = os.environ["TEST_DATABASE_MIGRATION_URL"]
    eng = create_engine(mig_url, future=True)
    Session = sessionmaker(bind=eng, future=True)
    pw = "TestPass!2345"
    slug = f"snuc-tc-{uuid.uuid4().hex[:6]}"
    other_slug = f"other-tc-{uuid.uuid4().hex[:6]}"

    with Session() as db:
        set_rls_context(db, is_system=True)
        col = College(slug=slug, name="SNUC Test College", timezone="Asia/Kolkata", is_active=True)
        other_col = College(slug=other_slug, name="Other College", timezone="Asia/Kolkata", is_active=True)
        db.add_all([col, other_col])
        db.flush()

        def mk(email: str, name: str, role: str, c_id=col.id, is_adm: bool = False) -> User:
            u = User(
                college_id=c_id,
                email=email,
                name=name,
                password_hash=hash_password(pw),
                role=role,
                status="active",
                is_college_admin=is_adm,
                email_verified_at=datetime.now(UTC),
            )
            db.add(u)
            db.flush()
            return u

        admin = mk(f"admin-{slug}@test.edu", "Admin", "college_admin", is_adm=True)
        amrutha = mk(AMRUTHA_EMAIL if slug.startswith("unused") else f"amr-{slug}@test.edu", "Amrutha", "faculty")
        # Create canonical-email records only if absent in this shared temp DB
        def mk_canonical(email: str, name: str, role: str) -> User:
            ex = db.query(User).filter(User.email == email).first()
            if ex:
                return ex
            return mk(email, name, role)

        # Dedicated college matching THREE_CLUBS_SPEC if slug=='snuc' doesn't exist yet
        spec_col = db.query(College).filter(College.slug == "snuc").first()
        if spec_col is None:
            spec_col = College(slug="snuc", name="Shiv Nadar University Chennai", timezone="Asia/Kolkata", is_active=True)
            db.add(spec_col)
            db.flush()
            u_amr = mk(AMRUTHA_EMAIL, "N.Amrutha", "faculty", c_id=spec_col.id)
            u_neel = mk(NEEL_EMAIL, "Neel Krish Bala", "student", c_id=spec_col.id)
            u_har = mk(HAREENI_EMAIL, "Hareeni", "student", c_id=spec_col.id)
            u_ramesh = mk(DEMO_COORD_EMAIL, "Dr. Ramesh", "faculty", c_id=spec_col.id)
            u_meera = mk(DEMO_ADVISOR_EMAIL, "Dr. Meera", "faculty", c_id=spec_col.id)
            u_aarav = mk(DEMO_HEAD_EMAIL, "Aarav", "student", c_id=spec_col.id)
            # Existing Club 1 ("Coding & Development Club")
            c1 = Club(
                college_id=spec_col.id,
                name="Coding & Development Club",
                slug="demo-coding-dev",
                category="Technical",
                description="Existing club",
                is_active=True,
                created_by_user_id=u_ramesh.id,
            )
            db.add(c1)
            db.flush()
            db.add_all(
                [
                    ClubRole(college_id=spec_col.id, club_id=c1.id, user_id=u_ramesh.id, role="faculty_coordinator", permissions_json={}, appointed_by_user_id=u_ramesh.id),
                    ClubRole(college_id=spec_col.id, club_id=c1.id, user_id=u_meera.id, role="faculty_advisor", permissions_json={}, appointed_by_user_id=u_ramesh.id),
                    ClubRole(college_id=spec_col.id, club_id=c1.id, user_id=u_aarav.id, role="club_head", permissions_json={}, appointed_by_user_id=u_ramesh.id),
                ]
            )
            f1_open = Forum(college_id=spec_col.id, club_id=c1.id, name="Coding & Development Club Open Forum", forum_type="general", visibility="public", posting_policy="everyone", created_by_user_id=u_aarav.id)
            f1_fac = Forum(college_id=spec_col.id, club_id=c1.id, name="Club Faculty Coordination", forum_type="faculty_coordinators", visibility="private_hidden", posting_policy="everyone", created_by_user_id=u_ramesh.id)
            db.add_all([f1_open, f1_fac])
            db.flush()
            db.add_all(
                [
                    ForumMember(college_id=spec_col.id, forum_id=f1_fac.id, user_id=u_ramesh.id, role="admin"),
                    ForumMember(college_id=spec_col.id, forum_id=f1_fac.id, user_id=u_meera.id, role="member"),
                    ForumMember(college_id=spec_col.id, forum_id=f1_fac.id, user_id=u_aarav.id, role="member"),
                ]
            )
        else:
            u_amr = mk_canonical(AMRUTHA_EMAIL, "N.Amrutha", "faculty")
            u_neel = mk_canonical(NEEL_EMAIL, "Neel Krish Bala", "student")
            u_har = mk_canonical(HAREENI_EMAIL, "Hareeni", "student")
            u_ramesh = mk_canonical(DEMO_COORD_EMAIL, "Dr. Ramesh", "faculty")
            u_meera = mk_canonical(DEMO_ADVISOR_EMAIL, "Dr. Meera", "faculty")
            u_aarav = mk_canonical(DEMO_HEAD_EMAIL, "Aarav", "student")

        # Outsider student (NOT a member of any club)
        outsider_email = f"outsider-{slug}@test.edu"
        outsider = mk(outsider_email, "Ordinary Student", "student", c_id=spec_col.id)
        snuc_admin_email = f"snuc-adm-{slug}@test.edu"
        mk(snuc_admin_email, "SNUC Admin", "college_admin", c_id=spec_col.id, is_adm=True)
        other_stu = mk(f"other-stu-{slug}@test.edu", "Other Student", "student", c_id=other_col.id)
        db.commit()

        # Run three-club plan twice to verify idempotency and zero duplicates
        res1 = apply_three_clubs_plan(db, dry_run=False)
        res2 = apply_three_clubs_plan(db, dry_run=False)
        assert res2["clubs_created"] == []
        assert res2["roles_added"] == []
        assert res2["verticals_created"] == []
        assert res2["forums_created"] == []
        assert res2["forum_members_added"] == []

        # Primary account roles untouched
        assert db.query(User.role).filter(User.id == u_amr.id).scalar() == "faculty"
        assert db.query(User.role).filter(User.id == u_neel.id).scalar() == "student"
        assert db.query(User.role).filter(User.id == u_har.id).scalar() == "student"

        # Exactly 3 clubs in SNUC
        clubs = db.query(Club).filter(Club.college_id == spec_col.id).order_by(Club.name.asc()).all()
        assert len(clubs) == 3, res1
        c_rob = next(c for c in clubs if c.slug == "robotics-ai-society")
        c_des = next(c for c in clubs if c.slug == "design-media-guild")

        # Create one event in Robotics & AI Society and one in Design & Media Guild
        now = datetime.now(UTC)
        ev_rob = Event(
            college_id=spec_col.id,
            club_id=c_rob.id,
            title="RoboCup Trials",
            venue="Robotics Lab",
            start_at=now + timedelta(days=3),
            end_at=now + timedelta(days=3, hours=2),
            capacity=30,
            price_paise=10000,
            od_eligible=True,
            is_published=True,
            created_by_user_id=u_amr.id,
        )
        ev_des = Event(
            college_id=spec_col.id,
            club_id=c_des.id,
            title="Poster Critique",
            venue="Studio 2",
            start_at=now + timedelta(days=4),
            end_at=now + timedelta(days=4, hours=2),
            capacity=20,
            price_paise=0,
            od_eligible=True,
            is_published=True,
            created_by_user_id=u_ramesh.id,
        )
        db.add_all([ev_rob, ev_des])
        db.commit()

        ids = {
            "snuc_id": spec_col.id,
            "c_rob": c_rob.id,
            "c_des": c_des.id,
            "c_ids": [c.id for c in clubs],
            "ev_rob": ev_rob.id,
            "ev_des": ev_des.id,
            "u_amr": u_amr.id,
            "u_neel": u_neel.id,
            "u_har": u_har.id,
            "outsider": outsider.id,
            "other_stu": other_stu.id,
            "adm_unused": admin.id,
            "amrutha_unused": amrutha.id,
            "u_meera": u_meera.id,
        }

    client = TestClient(app)
    clear_rate_limits()
    amr_h = _login(client, AMRUTHA_EMAIL, pw)
    neel_h = _login(client, NEEL_EMAIL, pw)
    har_h = _login(client, HAREENI_EMAIL, pw)
    ram_h = _login(client, DEMO_COORD_EMAIL, pw)
    adm_h = _login(client, snuc_admin_email, pw)
    out_h = _login(client, outsider_email, pw)
    oth_h = _login(client, f"other-stu-{slug}@test.edu", pw)

    # A. Faculty Coordination Forum navigation & membership
    amr_fc = client.get("/api/v1/forums/my/faculty-coordination", headers=amr_h)
    assert amr_fc.status_code == 200
    assert len(amr_fc.json()) == 1  # Amrutha coordinates 1 club -> direct open
    rob_fac_fid = amr_fc.json()[0]["forum_id"]
    assert rob_fac_fid is not None

    ram_fc = client.get("/api/v1/forums/my/faculty-coordination", headers=ram_h)
    assert ram_fc.status_code == 200
    assert len(ram_fc.json()) == 2  # Ramesh coordinates 2 clubs -> selector shown

    # Neel (Club Head) IS in Robotics Faculty Coordination Forum and can post
    neel_fc = client.get("/api/v1/forums/my/faculty-coordination", headers=neel_h)
    assert neel_fc.status_code == 200
    assert any(x["forum_id"] == rob_fac_fid for x in neel_fc.json())
    msg = client.post(
        f"/api/v1/forums/{rob_fac_fid}/messages",
        headers=neel_h,
        json={"body": "Robotics kickoff agenda ready."},
    )
    assert msg.status_code == 201, msg.text
    amr_msgs = client.get(f"/api/v1/forums/{rob_fac_fid}/messages", headers=amr_h)
    assert amr_msgs.status_code == 200
    assert any("kickoff agenda" in m["body"] for m in amr_msgs.json())

    # Unrelated faculty (Ramesh) CANNOT read or post in Robotics Faculty Coordination Forum
    assert client.get(f"/api/v1/forums/{rob_fac_fid}/messages", headers=ram_h).status_code in (403, 404)
    assert client.post(f"/api/v1/forums/{rob_fac_fid}/messages", headers=ram_h, json={"body": "No"}).status_code in (403, 404)
    # Hareeni (Vertical Member) CANNOT read or post in Faculty Coordination Forum
    assert client.get(f"/api/v1/forums/{rob_fac_fid}/messages", headers=har_h).status_code in (403, 404)

    # B. Default QR Scanning Ban: FC, Club Head, Vertical Member, College Admin ALL 403 by default!
    for label, hdr in (
        ("college_admin", adm_h),
        ("faculty_coordinator", amr_h),
        ("club_head", neel_h),
        ("vertical_member", har_h),
    ):
        r = client.post(
            f"/api/v1/events/{ids['ev_rob']}/attendance/sessions",
            headers=hdr,
            json={"name": f"Blocked {label}"},
        )
        assert r.status_code == 403, f"Expected 403 for {label}, got {r.status_code}: {r.text}"
        assert client.get("/api/v1/events/my-scannable", headers=hdr).json() == []

    # C. Explicit scanner assignment to Vertical Member (Hareeni) by Club Head (Neel)
    assign = client.post(
        f"/api/v1/events/{ids['ev_rob']}/scanners",
        headers=neel_h,
        json={"user_id": str(ids["u_har"])},
    )
    assert assign.status_code == 201, assign.text
    scanner_id = assign.json()["id"]

    # Hareeni sees ONLY ev_rob (NOT ev_des)
    har_scan_list = client.get("/api/v1/events/my-scannable", headers=har_h).json()
    assert [e["id"] for e in har_scan_list] == [str(ids["ev_rob"])]
    assert client.post(f"/api/v1/events/{ids['ev_des']}/attendance/sessions", headers=har_h, json={"name": "Nope"}).status_code == 403

    # D. Student Registration (free event) + QR Ticket + Check-In + OD + Duplicate Rejection
    reg_resp = client.post(f"/api/v1/events/{ids['ev_des']}/register", headers=out_h, json={})
    assert reg_resp.status_code == 201, reg_resp.text
    # Duplicate registration blocked
    assert client.post(f"/api/v1/events/{ids['ev_des']}/register", headers=out_h, json={}).status_code == 409
    tickets = client.get("/api/v1/wallet/tickets?include_inactive=true", headers=out_h).json()
    assert len(tickets) == 1
    assert tickets[0]["ticket_state"] == "valid"

    # Assign Hareeni to ev_des as well, scan once (OD marked!), duplicate scan 409, revoke -> 403
    assign_des = client.post(f"/api/v1/events/{ids['ev_des']}/scanners", headers=ram_h, json={"user_id": str(ids["u_har"])})
    assert assign_des.status_code == 201, assign_des.text
    sess = client.post(f"/api/v1/events/{ids['ev_des']}/attendance/sessions", headers=har_h, json={"name": "Main Door"})
    assert sess.status_code == 201, sess.text
    sess_id = sess.json()["id"]
    scan1 = client.post(
        f"/api/v1/events/{ids['ev_des']}/attendance/scan",
        headers=har_h,
        json={"session_id": sess_id, "qr_payload": tickets[0]["qr_payload"]},
    )
    assert scan1.status_code == 201, scan1.text
    # Duplicate rejected
    assert (
        client.post(
            f"/api/v1/events/{ids['ev_des']}/attendance/scan",
            headers=har_h,
            json={"session_id": sess_id, "qr_payload": tickets[0]["qr_payload"]},
        ).status_code
        == 409
    )
    # Ticket now reflects attended + OD marked
    tickets_after = client.get("/api/v1/wallet/tickets?include_inactive=true", headers=out_h).json()
    assert tickets_after[0]["attended"] is True
    assert tickets_after[0]["od_marked"] is True
    assert tickets_after[0]["ticket_state"] == "used"

    # Revoke Hareeni's ev_rob assignment -> immediate 403
    assert client.delete(f"/api/v1/events/{ids['ev_rob']}/scanners/{scanner_id}", headers=neel_h).status_code == 200
    assert client.post(f"/api/v1/events/{ids['ev_rob']}/attendance/sessions", headers=har_h, json={"name": "After Revoke"}).status_code == 403

    # E. Faculty Club Activity Overview (scoped, zero payment amounts/PII, wallet blocked for faculty)
    assert client.get("/api/v1/wallet/tickets", headers=amr_h).status_code == 403
    assert client.get("/api/v1/wallet/transactions", headers=amr_h).status_code == 403
    ov_amr = client.get("/api/v1/events/faculty/activity-overview", headers=amr_h)
    assert ov_amr.status_code == 200, ov_amr.text
    ov_data = ov_amr.json()
    assert [c["id"] for c in ov_data["coordinated_clubs"]] == [str(ids["c_rob"])]
    assert [e["id"] for e in ov_data["events"]] == [str(ids["ev_rob"])]
    # No unrelated club event, no payment amounts/keys exposed
    assert all("price_paise" not in e and "amount_paise" not in e for e in ov_data["events"])
    assert all(e["id"] != str(ids["ev_des"]) for e in ov_data["events"])

    ov_ram = client.get("/api/v1/events/faculty/activity-overview", headers=ram_h).json()
    assert len(ov_ram["coordinated_clubs"]) == 2
    assert any(e["id"] == str(ids["ev_des"]) and e["confirmed_registrations"] == 1 and e["attended_count"] == 1 for e in ov_ram["events"])

    # F. Open Club Forums: outsider discovers, joins, posts, leaves ALL 3 with zero club membership!
    for cid in ids["c_ids"]:
        fs_stu = client.get(f"/api/v1/forums?club_id={cid}", headers=out_h).json()
        open_fs = [f for f in fs_stu if f["forum_type"] == "general" and f["visibility"] == "public"]
        assert len(open_fs) == 1
        fid = open_fs[0]["id"]
        # Faculty & College Admin CANNOT discover/join/read/post Open Club Forum
        fs_fac = client.get(f"/api/v1/forums?club_id={cid}", headers=amr_h).json()
        assert not any(f["id"] == fid for f in fs_fac)
        assert client.post(f"/api/v1/forums/{fid}/join", headers=amr_h).status_code in (403, 404)
        assert client.post(f"/api/v1/forums/{fid}/join", headers=adm_h).status_code in (403, 404)
        assert client.get(f"/api/v1/forums/{fid}/messages", headers=adm_h).status_code in (403, 404)
        # Cross-college student blocked
        assert client.post(f"/api/v1/forums/{fid}/join", headers=oth_h).status_code in (403, 404)
        # Ordinary student joins, posts, leaves
        assert client.post(f"/api/v1/forums/{fid}/join", headers=out_h).status_code == 200
        assert client.post(f"/api/v1/forums/{fid}/messages", headers=out_h, json={"body": "Hello!"}).status_code == 201
        assert client.post(f"/api/v1/forums/{fid}/leave", headers=out_h).status_code == 200
        assert client.get(f"/api/v1/forums/{fid}/messages", headers=out_h).status_code == 403

    # Joining all 3 Open Club Forums granted ZERO club memberships or vertical memberships!
    assert client.get("/api/v1/clubs/my/memberships", headers=out_h).json() == []
    with Session() as db:
        set_rls_context(db, is_system=True)
        assert (
            db.query(ClubTeamMember).filter(ClubTeamMember.user_id == ids["outsider"]).count()
            == 0
        )
        # Confirm Hareeni still belongs to Perception & Events vertical only
        tm_rows = (
            db.query(ClubTeam.name)
            .join(ClubTeamMember, ClubTeamMember.team_id == ClubTeam.id)
            .filter(ClubTeamMember.user_id == ids["u_har"], ClubTeamMember.status == "accepted")
            .all()
        )
        assert [r[0] for r in tm_rows] == ["Perception & Events"]
        # Cleanup test-created DB state? Wait — run_isolated_pytest drops the whole temp DB!
        assert db.execute(text("SELECT 1")).scalar() == 1
    clear_rate_limits()
    eng.dispose()
