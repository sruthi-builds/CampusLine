"""Comprehensive, modular, idempotent development-only demo seed system for CampusLine.

Usage:
    python -m app.demo_seed all
    python -m app.demo_seed accounts
    python -m app.demo_seed clubs
    python -m app.demo_seed forums
    python -m app.demo_seed events
    python -m app.demo_seed registrations
    python -m app.demo_seed attendance
    python -m app.demo_seed fests
    python -m app.demo_seed social
    python -m app.demo_seed founder

Safety guarantees:
- Refuses to execute unless APP_ENV is local development/dev/local/test.
- Refuses to execute against a database named `lifelens`.
- Never prints passwords, tokens, or secrets.
- Never overwrites existing real users, founders, clubs, or events.
- 100% idempotent: running any command multiple times creates zero duplicates.
- All synthetic payment confirmations compute & verify genuine HMAC-SHA256 test signatures.
"""

from __future__ import annotations

import argparse
import os
from datetime import UTC, datetime, timedelta

from sqlalchemy import create_engine
from sqlalchemy import engine as sa_engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings, get_settings
from app.core.database import set_rls_context
from app.core.security import hash_password
from app.models.stage1 import (
    AuditLog,
    College,
    CollegeDomain,
    FacultyProfile,
    Notification,
    Report,
    StudentProfile,
    User,
)
from app.models.stage2 import Club, ClubApplication, ClubFollow, ClubHandover, ClubRole, ClubVisit
from app.models.stage3 import (
    AttendanceRecord,
    AttendanceSession,
    Event,
    EventBookmark,
    EventRegistration,
    EventTeam,
    EventTeamMember,
    PaymentOrder,
    QrTicket,
    RegistrationSheetVersion,
    WaitlistOffer,
)
from app.models.stage4 import (
    ChatMessage,
    DmThread,
    ExtendedProfile,
    Fest,
    FestPass,
    FestPassPurchase,
    FestSubEvent,
    Forum,
    ForumInvite,
    ForumMember,
    TeammatePost,
    TeammateRequest,
    UserBlock,
)
from app.services.qr_signing import sign_ticket_payload
from app.services.razorpay_service import compute_payment_signature, verify_payment_signature


def _assert_safe_dev_target(settings: Settings, db_url: str) -> None:
    if not settings.is_local_dev:
        raise RuntimeError(
            f"Refusing to run demo_seed when APP_ENV={settings.app_env!r}. Development/test only."
        )
    parsed = sa_engine.make_url(db_url)
    db_name = (parsed.database or "").strip().lower()
    if db_name == "lifelens":
        raise RuntimeError("SAFETY ABORT: refusing to connect demo_seed to 'lifelens'.")


def _bump(stats: dict[str, dict[str, int]], bucket: str, created: bool) -> None:
    entry = stats.setdefault(bucket, {"created": 0, "existing": 0})
    entry["created" if created else "existing"] += 1


def _get_or_create_college(
    db: Session,
    stats: dict[str, dict[str, int]],
    *,
    name: str,
    slug: str,
    domain: str,
    city: str,
    tz: str = "Asia/Kolkata",
) -> College:
    college = db.query(College).filter(College.slug == slug).first()
    if college is None:
        college = College(name=name, slug=slug, city=city, timezone=tz, is_active=True)
        db.add(college)
        db.flush()
        _bump(stats, "colleges", True)
    else:
        _bump(stats, "colleges", False)

    dom_norm = domain.strip().lower()
    dom = db.query(CollegeDomain).filter(CollegeDomain.domain == dom_norm).first()
    if dom is None:
        db.add(CollegeDomain(college_id=college.id, domain=dom_norm, is_active=True))
        db.flush()
        _bump(stats, "college_domains", True)
    else:
        _bump(stats, "college_domains", False)
    return college


def _get_or_create_student(
    db: Session,
    stats: dict[str, dict[str, int]],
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
) -> User:
    email_norm = email.strip().lower()
    u = db.query(User).filter(User.email == email_norm).first()
    if u is not None:
        _bump(stats, "accounts", False)
        return u

    if (
        db.query(StudentProfile)
        .filter(StudentProfile.college_id == college.id, StudentProfile.reg_number == reg_number)
        .first()
        is not None
    ):
        reg_number = f"{reg_number}-D"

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
    db.flush()
    _bump(stats, "accounts", True)
    return u


def _get_or_create_faculty(
    db: Session,
    stats: dict[str, dict[str, int]],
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
) -> User:
    email_norm = email.strip().lower()
    f = db.query(User).filter(User.email == email_norm).first()
    if f is not None:
        _bump(stats, "accounts", False)
        return f

    if (
        db.query(FacultyProfile)
        .filter(FacultyProfile.college_id == college.id, FacultyProfile.employee_id == employee_id)
        .first()
        is not None
    ):
        employee_id = f"{employee_id}-D"

    f = User(
        college_id=college.id,
        email=email_norm,
        password_hash=password_hash,
        role="faculty_mgmt",
        status="active",
        name=name,
        email_verified_at=datetime.now(UTC),
    )
    db.add(f)
    db.flush()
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
    db.flush()
    _bump(stats, "accounts", True)
    return f


def _ensure_club_role(
    db: Session,
    stats: dict[str, dict[str, int]],
    *,
    club: Club,
    user: User,
    role: str,
    appointer: User,
    custom_title: str | None = None,
) -> ClubRole:
    existing = (
        db.query(ClubRole)
        .filter(
            ClubRole.club_id == club.id,
            ClubRole.user_id == user.id,
            ClubRole.role == role,
            ClubRole.removed_at.is_(None),
        )
        .first()
    )
    if existing is not None:
        _bump(stats, "club_roles", False)
        return existing
    row = ClubRole(
        college_id=club.college_id,
        club_id=club.id,
        user_id=user.id,
        role=role,
        custom_title=custom_title,
        permissions_json={},
        appointed_by_user_id=appointer.id,
    )
    db.add(row)
    db.flush()
    _bump(stats, "club_roles", True)
    return row


def seed_accounts(db: Session, stats: dict[str, dict[str, int]]) -> dict:
    set_rls_context(db, is_system=True)
    snuc = _get_or_create_college(
        db,
        stats,
        name="Shiv Nadar University Chennai",
        slug="snuc",
        domain="snuchennai.edu.in",
        city="Chennai",
    )
    demoit = _get_or_create_college(
        db,
        stats,
        name="Demo Institute of Technology",
        slug="demoit",
        domain="demoit.edu.in",
        city="Bengaluru",
    )

    # Password comes strictly from env or local dev default; NEVER printed.
    demo_pwd = hash_password(os.environ.get("DEMO_ACCOUNT_PASSWORD", "DemoPass#2026"))

    users: dict[str, User] = {}
    users["fac_coord"] = _get_or_create_faculty(
        db, stats, college=snuc, email="kavya.fac@snuchennai.edu.in", name="Kavya Raman",
        password_hash=demo_pwd, title="Dr.", employee_id="EMP-CSE-108", kind="faculty",
        department="Computer Science & Engineering", designation="Associate Professor",
    )
    users["fac_advisor"] = _get_or_create_faculty(
        db, stats, college=snuc, email="demo.advisor@snuchennai.edu.in", name="[DEMO] Dr. Vikram Nair",
        password_hash=demo_pwd, title="Dr.", employee_id="EMP-DEMO-ADV1", kind="faculty",
        department="Electronics & Communication", designation="Assistant Professor",
    )
    users["mgmt"] = _get_or_create_faculty(
        db, stats, college=snuc, email="demo.mgmt@snuchennai.edu.in", name="[DEMO] Meera Krishnan",
        password_hash=demo_pwd, title="Ms.", employee_id="EMP-DEMO-MGT1", kind="management",
        department="Student Affairs", designation="Student Affairs",
    )
    users["stu_main"] = _get_or_create_student(
        db, stats, college=snuc, email="arjun.iot@snuchennai.edu.in", name="Arjun Menon",
        password_hash=demo_pwd, reg_number="SNUC24IOT042", batch="2024-2028", grad_year=2028,
        stream="IoT", specialization="Embedded Systems", class_section="IOT-B",
    )
    users["stu_coord"] = _get_or_create_student(
        db, stats, college=snuc, email="demo.coord@snuchennai.edu.in", name="[DEMO] Diya Sharma",
        password_hash=demo_pwd, reg_number="DEMO24CSE101", batch="2024-2028", grad_year=2028,
        stream="CSE", specialization="AI & ML", class_section="CSE-A",
    )
    users["stu_2"] = _get_or_create_student(
        db, stats, college=snuc, email="demo.priya@snuchennai.edu.in", name="[DEMO] Priya Subramanian",
        password_hash=demo_pwd, reg_number="DEMO24AIDS102", batch="2024-2028", grad_year=2028,
        stream="AI & DS", specialization="Data Science", class_section="AIDS-A",
    )
    users["stu_3"] = _get_or_create_student(
        db, stats, college=snuc, email="demo.karthik@snuchennai.edu.in", name="[DEMO] Karthik Raja",
        password_hash=demo_pwd, reg_number="DEMO23ECE103", batch="2023-2027", grad_year=2027,
        stream="ECE", specialization="Robotics", class_section="ECE-B",
    )
    users["stu_4"] = _get_or_create_student(
        db, stats, college=snuc, email="demo.ananya@snuchennai.edu.in", name="[DEMO] Ananya Rao",
        password_hash=demo_pwd, reg_number="DEMO25CSE104", batch="2025-2029", grad_year=2029,
        stream="CSE", specialization="Systems", class_section="CSE-C",
    )
    users["other_stu"] = _get_or_create_student(
        db, stats, college=demoit, email="rohan@demoit.edu.in", name="Rohan Iyer",
        password_hash=demo_pwd, reg_number="DIT23CSE019", batch="2023-2027", grad_year=2027,
        stream="CSE", class_section="CSE-A",
    )
    db.flush()
    return {"snuc": snuc, "demoit": demoit, "users": users}


def seed_clubs(db: Session, ctx: dict, stats: dict[str, dict[str, int]]) -> dict[str, Club]:
    snuc: College = ctx["snuc"]
    u: dict[str, User] = ctx["users"]

    club_specs = [
        (
            "demo-robotics-ai",
            "[DEMO] Robotics & AI Guild",
            "Build autonomous bots, vision pipelines & agentic systems.",
            "Autonomous systems, edge AI, ROS2 builds, and national robotics sprints.",
            "Tech",
            "#5B3E96",
            "application",
            [
                {"key": "why_join", "label": "Why do you want to join?", "type": "textarea", "required": True},
                {"key": "track", "label": "Preferred Track", "type": "select", "required": True, "options": ["Hardware", "AI/ML", "Embedded"]},
                {"key": "has_laptop", "label": "Can bring a laptop to labs?", "type": "boolean", "required": False},
            ],
        ),
        (
            "demo-coding-club",
            "[DEMO] Coding Club",
            "Algorithms, open source & weekly build nights.",
            "Open community for competitive programming, web/mobile dev, and open-source sprints.",
            "Tech",
            "#1E5B8A",
            "open",
            [],
        ),
        (
            "demo-cultural-society",
            "[DEMO] Cultural Society",
            "Dance, theatre, fashion & campus stage nights.",
            "Curates annual cultural fests, open mics, stage productions, and inter-college showcases.",
            "Cultural",
            "#A83B5E",
            "application",
            [
                {"key": "art_form", "label": "Your primary art form", "type": "text", "required": True},
                {"key": "availability", "label": "Evening rehearsal availability", "type": "boolean", "required": True},
            ],
        ),
        (
            "demo-photography-club",
            "[DEMO] Photography Club",
            "Analog walks, studio lights & campus visual stories.",
            "Documents university life through photo walks, exhibitions, and darkroom workshops.",
            "Arts",
            "#7B4F2C",
            "open",
            [],
        ),
        (
            "demo-ecell",
            "[DEMO] Entrepreneurship Cell",
            "From dorm-room sketches to pitch day.",
            "Hosts founder fireside chats, startup weekends, and mentor office hours.",
            "Business",
            "#2A6B52",
            "application",
            [
                {"key": "idea_pitch", "label": "One problem you'd solve", "type": "textarea", "required": True},
            ],
        ),
        (
            "demo-music-club",
            "[DEMO] Music & Performing Arts",
            "Acoustic jams, synth labs & sunset recitals.",
            "Live jam sessions, audio production, and headline college concert acts.",
            "Music",
            "#8A5A1E",
            "open",
            [],
        ),
    ]

    clubs: dict[str, Club] = {}
    for slug, name, tagline, desc, cat, color, mode, form_json in club_specs:
        c = db.query(Club).filter(Club.college_id == snuc.id, Club.slug == slug).first()
        if c is None:
            c = Club(
                college_id=snuc.id,
                name=name,
                slug=slug,
                short_tagline=tagline,
                description=desc,
                category=cat,
                ticket_color=color,
                joining_mode=mode,
                application_form_json=form_json,
                is_active=True,
                created_by_user_id=u["fac_coord"].id,
            )
            db.add(c)
            db.flush()
            _bump(stats, "clubs", True)
        else:
            _bump(stats, "clubs", False)
        clubs[slug] = c

        # Faculty coordinator, advisor, student coordinator & demo members
        _ensure_club_role(db, stats, club=c, user=u["fac_coord"], role="faculty_coordinator", appointer=u["fac_coord"])
        _ensure_club_role(db, stats, club=c, user=u["fac_advisor"], role="advisor", appointer=u["fac_coord"])
        if slug in ("demo-robotics-ai", "demo-coding-club", "demo-cultural-society"):
            _ensure_club_role(
                db, stats, club=c, user=u["stu_coord"], role="student_coordinator",
                appointer=u["fac_coord"], custom_title="Student Lead",
            )

    # Memberships & follows for demo students
    member_pairs = [
        ("demo-robotics-ai", "stu_main"),
        ("demo-coding-club", "stu_main"),
        ("demo-music-club", "stu_main"),
        ("demo-coding-club", "stu_2"),
        ("demo-cultural-society", "stu_2"),
        ("demo-robotics-ai", "stu_3"),
        ("demo-photography-club", "stu_3"),
        ("demo-ecell", "stu_4"),
    ]
    for slug, ukey in member_pairs:
        _ensure_club_role(db, stats, club=clubs[slug], user=u[ukey], role="member", appointer=u["fac_coord"])

    for slug, ukey in [("demo-ecell", "stu_main"), ("demo-photography-club", "stu_main"), ("demo-music-club", "stu_2")]:
        c = clubs[slug]
        usr = u[ukey]
        if db.query(ClubFollow).filter(ClubFollow.club_id == c.id, ClubFollow.user_id == usr.id).first() is None:
            db.add(ClubFollow(college_id=snuc.id, club_id=c.id, user_id=usr.id))
            _bump(stats, "club_follows", True)
        else:
            _bump(stats, "club_follows", False)

    # Recent visits for ticket-counter ordering
    now = datetime.now(UTC)
    for idx, slug in enumerate(("demo-robotics-ai", "demo-coding-club", "demo-cultural-society")):
        c = clubs[slug]
        if db.query(ClubVisit).filter(ClubVisit.club_id == c.id, ClubVisit.user_id == u["stu_main"].id).first() is None:
            db.add(ClubVisit(college_id=snuc.id, club_id=c.id, user_id=u["stu_main"].id, last_visited_at=now - timedelta(minutes=idx * 25)))
            _bump(stats, "club_visits", True)

    # Club applications: pending, approved, rejected
    app_specs = [
        ("demo-cultural-society", "stu_4", "pending", {"art_form": "Contemporary Dance", "availability": True}, None),
        ("demo-ecell", "stu_2", "approved", {"idea_pitch": "Peer textbook swap marketplace"}, "Strong idea — welcome!"),
        ("demo-robotics-ai", "stu_4", "rejected", {"why_join": "Interested in hardware", "track": "Hardware", "has_laptop": False}, "Apply next cycle after Intro Lab."),
    ]
    for slug, ukey, st, answers, note in app_specs:
        c = clubs[slug]
        usr = u[ukey]
        exists = db.query(ClubApplication).filter(
            ClubApplication.club_id == c.id, ClubApplication.user_id == usr.id, ClubApplication.status == st
        ).first()
        if exists is None:
            db.add(
                ClubApplication(
                    college_id=snuc.id, club_id=c.id, user_id=usr.id,
                    answers_json=answers, status=st,
                    reviewed_by_user_id=None if st == "pending" else u["fac_coord"].id,
                    review_note=note,
                    reviewed_at=None if st == "pending" else now - timedelta(days=1),
                )
            )
            _bump(stats, "club_applications", True)
        else:
            _bump(stats, "club_applications", False)

    # Pending handover example for management user
    rc = clubs["demo-music-club"]
    if db.query(ClubHandover).filter(ClubHandover.club_id == rc.id, ClubHandover.from_user_id == u["fac_coord"].id, ClubHandover.status == "pending").first() is None:
        db.add(
            ClubHandover(
                college_id=snuc.id, club_id=rc.id, from_user_id=u["fac_coord"].id,
                to_user_id=u["mgmt"].id, status="pending",
                note="[DEMO] Transitioning Music Club coordination for next semester.",
            )
        )
        _bump(stats, "club_handovers", True)

    db.flush()
    return clubs


def seed_forums(db: Session, ctx: dict, clubs: dict[str, Club], stats: dict[str, dict[str, int]]) -> dict:
    snuc: College = ctx["snuc"]
    u: dict[str, User] = ctx["users"]
    now = datetime.now(UTC)

    forum_specs = [
        ("demo-robotics-ai", "General Robotics Desk", "Open club discussions & build logs", "public", "everyone"),
        ("demo-robotics-ai", "Core Team War Room", "Invite-only sprint planning", "private_visible", "everyone"),
        ("demo-robotics-ai", "Faculty & Lead Briefings", "Hidden leadership channel", "private_hidden", "admins_only"),
        ("demo-coding-club", "CP & Weekly Contests", "Problem sets & editorial notes", "public", "everyone"),
        ("demo-cultural-society", "Backstage Announcements", "Admin-only stage schedules", "public", "admins_only"),
    ]
    forums: dict[str, Forum] = {}
    for slug, name, desc, vis, policy in forum_specs:
        c = clubs[slug]
        f = db.query(Forum).filter(Forum.college_id == snuc.id, Forum.club_id == c.id, Forum.name == name).first()
        if f is None:
            f = Forum(
                college_id=snuc.id, club_id=c.id, name=name, description=desc,
                visibility=vis, posting_policy=policy, created_by_user_id=u["fac_coord"].id,
            )
            db.add(f)
            db.flush()
            _bump(stats, "forums", True)
        else:
            _bump(stats, "forums", False)
        forums[name] = f

        for member_user, frole in [(u["fac_coord"], "admin"), (u["stu_coord"], "admin")]:
            if db.query(ForumMember).filter(ForumMember.forum_id == f.id, ForumMember.user_id == member_user.id).first() is None:
                db.add(ForumMember(college_id=snuc.id, forum_id=f.id, user_id=member_user.id, role=frole))
                _bump(stats, "forum_members", True)

    # Add Arjun to public + private_visible, NOT private_hidden
    for fname in ("General Robotics Desk", "Core Team War Room", "CP & Weekly Contests"):
        f = forums[fname]
        if db.query(ForumMember).filter(ForumMember.forum_id == f.id, ForumMember.user_id == u["stu_main"].id).first() is None:
            db.add(ForumMember(college_id=snuc.id, forum_id=f.id, user_id=u["stu_main"].id, role="member"))
            _bump(stats, "forum_members", True)

    # Invites: active, expired, revoked
    inv_specs = [
        ("Core Team War Room", "DEMO-ACTIVE-INV1", now + timedelta(days=7), False),
        ("Core Team War Room", "DEMO-EXPIRED-INV", now - timedelta(days=2), False),
        ("Faculty & Lead Briefings", "DEMO-REVOKED-INV", now + timedelta(days=7), True),
    ]
    for fname, code, exp, rev in inv_specs:
        if db.query(ForumInvite).filter(ForumInvite.code == code).first() is None:
            db.add(
                ForumInvite(
                    college_id=snuc.id, forum_id=forums[fname].id, code=code,
                    expires_at=exp, is_revoked=rev, created_by_user_id=u["fac_coord"].id,
                )
            )
            _bump(stats, "forum_invites", True)

    # Forum chat messages
    msg_specs = [
        ("General Robotics Desk", "fac_coord", "demo-msg-r1", "Welcome to the Robotics & AI Guild dispatch! Lab opens Friday at 5 PM."),
        ("General Robotics Desk", "stu_main", "demo-msg-r2", "Bringing the Jetson Nano kit and LiDAR mount for testing."),
        ("General Robotics Desk", "stu_3", "demo-msg-r3", "Count me in for the ROS2 navigation tune-up."),
        ("CP & Weekly Contests", "stu_coord", "demo-msg-c1", "[DEMO] Weekly Graph Theory contest kicks off Saturday 8 PM IST."),
    ]
    reported_msg: ChatMessage | None = None
    for fname, ukey, cid, body in msg_specs:
        existing = db.query(ChatMessage).filter(ChatMessage.sender_user_id == u[ukey].id, ChatMessage.client_msg_id == cid).first()
        if existing is None:
            m = ChatMessage(
                college_id=snuc.id, forum_id=forums[fname].id, sender_user_id=u[ukey].id,
                client_msg_id=cid, body=body,
            )
            db.add(m)
            db.flush()
            existing = m
            _bump(stats, "chat_messages", True)
        if cid == "demo-msg-r3":
            reported_msg = existing

    # DM Thread (Arjun <-> Diya)
    low, high = sorted([u["stu_main"].id, u["stu_coord"].id])
    thread = db.query(DmThread).filter(DmThread.college_id == snuc.id, DmThread.user_low_id == low, DmThread.user_high_id == high).first()
    if thread is None:
        thread = DmThread(college_id=snuc.id, user_low_id=low, user_high_id=high)
        db.add(thread)
        db.flush()
        _bump(stats, "dm_threads", True)
    for ukey, cid, body in [
        ("stu_coord", "demo-dm-1", "Hey Arjun! Are you joining the AI Sprint team this weekend?"),
        ("stu_main", "demo-dm-2", "Yes! Happy to handle embedded sensors and live demo integration."),
    ]:
        if db.query(ChatMessage).filter(ChatMessage.sender_user_id == u[ukey].id, ChatMessage.client_msg_id == cid).first() is None:
            db.add(ChatMessage(college_id=snuc.id, dm_thread_id=thread.id, sender_user_id=u[ukey].id, client_msg_id=cid, body=body))
            _bump(stats, "chat_messages", True)

    # Blocked user example (Priya blocked Ananya — separate from Arjun so Arjun sees everything)
    if db.query(UserBlock).filter(UserBlock.blocker_user_id == u["stu_2"].id, UserBlock.blocked_user_id == u["stu_4"].id).first() is None:
        db.add(UserBlock(college_id=snuc.id, blocker_user_id=u["stu_2"].id, blocked_user_id=u["stu_4"].id))
        _bump(stats, "user_blocks", True)

    db.flush()
    return {"forums": forums, "reported_msg": reported_msg}


def seed_events(db: Session, ctx: dict, clubs: dict[str, Club], stats: dict[str, dict[str, int]]) -> dict[str, Event]:
    snuc: College = ctx["snuc"]
    u: dict[str, User] = ctx["users"]
    now = datetime.now(UTC)

    specs = [
        ("demo-free-hack", "demo-robotics-ai", "[DEMO] Autonomous Rover Buildathon", "24-hour hardware & AI sprint.", "Hackathon", "Innovation Lab", now + timedelta(days=3), now + timedelta(days=4), 60, 0, True, 2, 4, True, True, True, False, "#5B3E96"),
        ("demo-paid-gala", "demo-cultural-society", "[DEMO] Starlight Cultural Gala", "Evening showcase with live bands & drama.", "Cultural", "Open Air Theatre", now + timedelta(days=5), now + timedelta(days=5, hours=4), 120, 19900, False, 1, 1, True, False, True, False, "#A83B5E"),
        ("demo-tomorrow-rem", "demo-coding-club", "[DEMO] Systems Design Crash Workshop", "Hands-on scalability session (24h reminder ready).", "Workshop", "CS Block Hall 2", now + timedelta(hours=18), now + timedelta(hours=20), 40, 0, False, 1, 1, True, True, True, False, "#1E5B8A"),
        ("demo-full-wl", "demo-coding-club", "[DEMO] Competitive Programming Finals", "Seat-limited finale with active waitlist.", "Hackathon", "Auditorium A", now + timedelta(days=6), now + timedelta(days=6, hours=3), 2, 0, False, 1, 1, True, True, True, False, "#2A6B52"),
        ("demo-paid-refund", "demo-music-club", "[DEMO] Studio Mixing Masterclass", "Learn DAW workflows & live mastering.", "Workshop", "Media Studio", now + timedelta(days=8), now + timedelta(days=8, hours=3), 30, 14900, False, 1, 1, True, False, True, False, "#8A5A1E"),
        ("demo-cancelled", "demo-photography-club", "[DEMO] Rainy Day Photo Walk (Cancelled)", "Cancelled due to campus weather advisory.", "Arts", "South Gate", now + timedelta(days=9), now + timedelta(days=9, hours=2), 25, 0, False, 1, 1, False, False, True, True, "#7B4F2C"),
        ("demo-completed", "demo-ecell", "[DEMO] Founder Fireside Recap", "Completed alumni startup Q&A session.", "Seminar", "Main Seminar Hall", now - timedelta(days=4), now - timedelta(days=4) + timedelta(hours=2), 80, 0, False, 1, 1, False, True, True, False, "#2A6B52"),
        ("demo-sports", "demo-cultural-society", "[DEMO] Inter-Club Futsal Cup", "5-a-side knockout evening tournament.", "Sports", "Sports Arena", now + timedelta(days=11), now + timedelta(days=11, hours=5), 50, 9900, True, 3, 5, True, True, True, False, "#C2410C"),
        ("demo-draft", "demo-robotics-ai", "[DEMO] Secret Drone Lab Draft", "Unpublished faculty draft event.", "Workshop", "Hangar B", now + timedelta(days=14), now + timedelta(days=14, hours=3), 20, 0, False, 1, 1, True, True, False, False, "#475569"),
    ]

    events: dict[str, Event] = {}
    for key, club_slug, title, desc, cat, venue, start_at, end_at, cap, price, is_team, tmin, tmax, wl, od, pub, canc, color in specs:
        ev = db.query(Event).filter(Event.college_id == snuc.id, Event.title == title).first()
        if ev is None:
            ev = Event(
                college_id=snuc.id, club_id=clubs[club_slug].id, title=title, description=desc,
                category=cat, venue=venue, start_at=start_at, end_at=end_at, capacity=cap,
                price_paise=price, currency="INR", is_team_event=is_team,
                team_min_size=tmin, team_max_size=tmax, waitlist_enabled=wl,
                od_eligible=od, refund_allowed=True, refund_cutoff_hours=24,
                is_published=pub, is_cancelled=canc, accent_color=color,
                created_by_user_id=u["fac_coord"].id,
            )
            db.add(ev)
            db.flush()
            _bump(stats, "events", True)
        else:
            _bump(stats, "events", False)
        events[key] = ev

    db.flush()
    return events


def _ensure_reg_with_ticket(
    db: Session,
    stats: dict[str, dict[str, int]],
    *,
    event: Event,
    user: User,
    status: str,
    amount_paise: int,
    team_id=None,
    od_marked: bool = False,
    revoked_qr: bool = False,
    create_payment_status: str | None = None,
    notes: str | None = None,
) -> EventRegistration:
    reg = (
        db.query(EventRegistration)
        .filter(EventRegistration.event_id == event.id, EventRegistration.user_id == user.id)
        .first()
    )
    now = datetime.now(UTC)
    if reg is None:
        reg = EventRegistration(
            college_id=event.college_id,
            event_id=event.id,
            user_id=user.id,
            team_id=team_id,
            status=status,
            answers_json={"source": "demo_seed"},
            sheet_notes=notes,
            reservation_expires_at=(now + timedelta(minutes=25)) if status in ("pending_payment", "waitlist_offered") else None,
            amount_paise=amount_paise,
            od_marked=od_marked,
            cancelled_at=now if status in ("cancelled", "refunded") else None,
        )
        db.add(reg)
        db.flush()
        _bump(stats, "event_registrations", True)
    else:
        _bump(stats, "event_registrations", False)

    if status in ("confirmed", "cancelled", "refunded") and db.query(QrTicket).filter(QrTicket.registration_id == reg.id).first() is None:
        db.add(
            QrTicket(
                college_id=event.college_id,
                event_id=event.id,
                registration_id=reg.id,
                user_id=user.id,
                qr_payload=sign_ticket_payload(reg.id, event.id, user.id),
                is_revoked=revoked_qr or status in ("cancelled", "refunded"),
            )
        )
        _bump(stats, "qr_tickets", True)

    if create_payment_status and db.query(PaymentOrder).filter(PaymentOrder.registration_id == reg.id).first() is None:
        order_id = f"order_demo_{reg.id.hex[:14]}"
        payment_id = f"pay_demo_{reg.id.hex[:14]}" if create_payment_status in ("paid", "refunded") else None
        if payment_id:
            sig = compute_payment_signature(order_id, payment_id)
            if not verify_payment_signature(order_id, payment_id, sig):
                raise RuntimeError("HMAC payment signature self-check failed.")
        db.add(
            PaymentOrder(
                college_id=event.college_id,
                registration_id=reg.id,
                user_id=user.id,
                provider="razorpay_test",
                provider_order_id=order_id,
                provider_payment_id=payment_id,
                amount_paise=amount_paise,
                currency=event.currency,
                status=create_payment_status,
                paid_at=now if create_payment_status in ("paid", "refunded") else None,
                refund_id=f"rfnd_demo_{reg.id.hex[:10]}" if create_payment_status == "refunded" else None,
                refunded_at=now if create_payment_status == "refunded" else None,
            )
        )
        _bump(stats, "payment_orders", True)

    return reg


def seed_registrations(db: Session, ctx: dict, events: dict[str, Event], stats: dict[str, dict[str, int]]) -> dict:
    snuc: College = ctx["snuc"]
    u: dict[str, User] = ctx["users"]
    now = datetime.now(UTC)

    # Teams for hackathon (open slot & full team)
    hack = events["demo-free-hack"]
    team_open = db.query(EventTeam).filter(EventTeam.event_id == hack.id, EventTeam.name == "[DEMO] Circuit Breakers").first()
    if team_open is None:
        team_open = EventTeam(
            college_id=snuc.id, event_id=hack.id, name="[DEMO] Circuit Breakers",
            leader_user_id=u["stu_main"].id, invite_code="DEMOCIRC",
        )
        db.add(team_open)
        db.flush()
        db.add(EventTeamMember(college_id=snuc.id, team_id=team_open.id, event_id=hack.id, user_id=u["stu_main"].id))
        db.add(EventTeamMember(college_id=snuc.id, team_id=team_open.id, event_id=hack.id, user_id=u["stu_3"].id))
        _bump(stats, "event_teams", True)

    # 1. Free confirmed
    r_hack = _ensure_reg_with_ticket(db, stats, event=hack, user=u["stu_main"], status="confirmed", amount_paise=0, team_id=team_open.id, notes="Hardware kit reserved")
    # 2. Paid confirmed (genuine HMAC verified)
    r_gala = _ensure_reg_with_ticket(db, stats, event=events["demo-paid-gala"], user=u["stu_main"], status="confirmed", amount_paise=19900, create_payment_status="paid", notes="VIP balcony")
    # 3. Completed (for 'used' wallet QR ticket state)
    r_done = _ensure_reg_with_ticket(db, stats, event=events["demo-completed"], user=u["stu_main"], status="confirmed", amount_paise=0, od_marked=True, notes="Checked in at gate")
    # 4. Refunded paid ticket (for 'refunded' wallet state)
    _ensure_reg_with_ticket(db, stats, event=events["demo-paid-refund"], user=u["stu_main"], status="refunded", amount_paise=14900, revoked_qr=True, create_payment_status="refunded", notes="Refunded within cutoff")
    # 5. Cancelled free ticket (for 'cancelled' wallet state)
    _ensure_reg_with_ticket(db, stats, event=events["demo-cancelled"], user=u["stu_main"], status="cancelled", amount_paise=0, revoked_qr=True)
    # 6. Pending payment & failed payment examples
    _ensure_reg_with_ticket(db, stats, event=events["demo-sports"], user=u["stu_2"], status="pending_payment", amount_paise=9900, create_payment_status="created")
    _ensure_reg_with_ticket(db, stats, event=events["demo-paid-gala"], user=u["stu_4"], status="expired", amount_paise=19900, create_payment_status="failed")
    # 7. Tomorrow reminder target
    _ensure_reg_with_ticket(db, stats, event=events["demo-tomorrow-rem"], user=u["stu_main"], status="confirmed", amount_paise=0)
    # 8. Full event with waitlist + active offer
    wl_ev = events["demo-full-wl"]
    _ensure_reg_with_ticket(db, stats, event=wl_ev, user=u["stu_coord"], status="confirmed", amount_paise=0)
    _ensure_reg_with_ticket(db, stats, event=wl_ev, user=u["stu_2"], status="confirmed", amount_paise=0)
    r_wl = _ensure_reg_with_ticket(db, stats, event=wl_ev, user=u["stu_main"], status="waitlisted", amount_paise=0)
    r_offer = _ensure_reg_with_ticket(db, stats, event=wl_ev, user=u["stu_3"], status="waitlist_offered", amount_paise=0)
    if db.query(WaitlistOffer).filter(WaitlistOffer.registration_id == r_offer.id, WaitlistOffer.status == "offered").first() is None:
        db.add(WaitlistOffer(college_id=snuc.id, event_id=wl_ev.id, registration_id=r_offer.id, status="offered", expires_at=now + timedelta(minutes=25)))
        _bump(stats, "waitlist_offers", True)

    db.flush()
    return {"r_hack": r_hack, "r_gala": r_gala, "r_done": r_done, "r_wl": r_wl}


def seed_attendance(db: Session, ctx: dict, events: dict[str, Event], regs: dict, stats: dict[str, dict[str, int]]) -> None:
    snuc: College = ctx["snuc"]
    u: dict[str, User] = ctx["users"]

    ev_done = events["demo-completed"]
    sess = db.query(AttendanceSession).filter(AttendanceSession.event_id == ev_done.id, AttendanceSession.name == "[DEMO] Main Hall Gate").first()
    if sess is None:
        sess = AttendanceSession(
            college_id=snuc.id, event_id=ev_done.id, name="[DEMO] Main Hall Gate",
            is_open=False, created_by_user_id=u["fac_coord"].id, closed_at=datetime.now(UTC) - timedelta(days=4),
        )
        db.add(sess)
        db.flush()
        _bump(stats, "attendance_sessions", True)

    r_done: EventRegistration = regs["r_done"]
    if db.query(AttendanceRecord).filter(AttendanceRecord.session_id == sess.id, AttendanceRecord.registration_id == r_done.id).first() is None:
        db.add(
            AttendanceRecord(
                college_id=snuc.id, session_id=sess.id, registration_id=r_done.id,
                scanned_by_user_id=u["fac_coord"].id, method="qr",
            )
        )
        _bump(stats, "attendance_records", True)

    # Sheet snapshot version for hackathon
    hack = events["demo-free-hack"]
    if db.query(RegistrationSheetVersion).filter(RegistrationSheetVersion.event_id == hack.id, RegistrationSheetVersion.version_number == 1).first() is None:
        rows = db.query(EventRegistration).filter(EventRegistration.event_id == hack.id).all()
        db.add(
            RegistrationSheetVersion(
                college_id=snuc.id, event_id=hack.id, version_number=1,
                snapshot_json=[{"registration_id": str(r.id), "sheet_notes": r.sheet_notes, "od_marked": r.od_marked} for r in rows],
                note="[DEMO] Initial pre-event check-in snapshot",
                created_by_user_id=u["fac_coord"].id,
            )
        )
        _bump(stats, "sheet_versions", True)
    db.flush()


def seed_fests(db: Session, ctx: dict, events: dict[str, Event], stats: dict[str, dict[str, int]]) -> None:
    snuc: College = ctx["snuc"]
    u: dict[str, User] = ctx["users"]
    now = datetime.now(UTC)

    fest_specs = [
        ("[DEMO] Zenith Tech & Cultural Fest", "Flagship 3-day inter-club festival across tech, music & stage.", now + timedelta(days=15), now + timedelta(days=18), True),
        ("[DEMO] Campus Indie Arts Week", "Intimate workshops, acoustic nights & photo exhibitions.", now + timedelta(days=25), now + timedelta(days=28), False),
    ]
    for name, desc, start_at, end_at, od_day in fest_specs:
        f = db.query(Fest).filter(Fest.college_id == snuc.id, Fest.name == name).first()
        if f is None:
            f = Fest(college_id=snuc.id, name=name, description=desc, start_at=start_at, end_at=end_at, od_per_day=od_day, created_by_user_id=u["fac_coord"].id)
            db.add(f)
            db.flush()
            _bump(stats, "fests", True)
        else:
            _bump(stats, "fests", False)

        # Link sub-events
        sub_keys = ("demo-free-hack", "demo-paid-gala", "demo-full-wl") if "Zenith" in name else ("demo-paid-refund", "demo-sports")
        for sk in sub_keys:
            ev = events[sk]
            if db.query(FestSubEvent).filter(FestSubEvent.fest_id == f.id, FestSubEvent.event_id == ev.id).first() is None:
                db.add(FestSubEvent(college_id=snuc.id, fest_id=f.id, event_id=ev.id, tier="gold" if ev.price_paise > 0 else "standard"))
                _bump(stats, "fest_sub_events", True)

        # Passes: common, tier, choose_n
        pass_specs = [
            ("All-Access Common Pass", "common", None, None, 29900, 200),
            ("Gold Stage Pass", "tier", "gold", None, 49900, 80),
            ("Pick Any 2 Pass", "choose_n", None, 2, 19900, 150),
        ]
        for pname, ptype, tier, max_c, price, cap in pass_specs:
            p = db.query(FestPass).filter(FestPass.fest_id == f.id, FestPass.name == pname).first()
            if p is None:
                p = FestPass(college_id=snuc.id, fest_id=f.id, name=pname, pass_type=ptype, tier=tier, max_choices=max_c, price_paise=price, capacity=cap)
                db.add(p)
                db.flush()
                _bump(stats, "fest_passes", True)
            if (
                ptype == "common"
                and "Zenith" in name
                and db.query(FestPassPurchase)
                .filter(FestPassPurchase.pass_id == p.id, FestPassPurchase.user_id == u["stu_main"].id)
                .first()
                is None
            ):
                db.add(FestPassPurchase(college_id=snuc.id, pass_id=p.id, user_id=u["stu_main"].id, selected_event_ids_json=[]))
                _bump(stats, "fest_pass_purchases", True)
    db.flush()


def seed_social(db: Session, ctx: dict, events: dict[str, Event], stats: dict[str, dict[str, int]]) -> None:
    snuc: College = ctx["snuc"]
    u: dict[str, User] = ctx["users"]

    # Extended student profiles
    profiles = [
        ("stu_main", "IoT Builder · Embedded & Mobile", "Building connected hardware demos and React Native apps.", ["Python", "ESP32", "React Native", "ROS2"], ["AWS Cloud Practitioner"], ["Robotics Guild Member 2025"]),
        ("stu_coord", "CSE Lead · Full-Stack & AI", "Organizing weekly coding nights and AI sprints.", ["TypeScript", "FastAPI", "PostgreSQL", "PyTorch"], ["TensorFlow Developer"], ["Student Coordinator — Coding Club"]),
        ("stu_2", "AI & DS · UI/UX Designer", "Designing clean interfaces for hackathon products.", ["Figma", "Python", "SQL"], ["Google UX Design"], ["Cultural Society Design Volunteer"]),
        ("stu_3", "ECE Senior · Hardware & PCB", "Loves autonomous rovers and CAD prototyping.", ["KiCad", "C++", "ROS2"], [], ["National Rover Challenge Finalist"]),
    ]
    for ukey, headline, bio, skills, certs, exp in profiles:
        usr = u[ukey]
        if db.query(ExtendedProfile).filter(ExtendedProfile.user_id == usr.id).first() is None:
            db.add(
                ExtendedProfile(
                    user_id=usr.id, college_id=snuc.id, headline=headline, bio=bio,
                    skills_json=skills, certifications_json=certs, experience_json=exp,
                )
            )
            _bump(stats, "extended_profiles", True)

    # Event bookmarks
    for ek in ("demo-free-hack", "demo-paid-gala", "demo-sports"):
        ev = events[ek]
        if db.query(EventBookmark).filter(EventBookmark.event_id == ev.id, EventBookmark.user_id == u["stu_main"].id).first() is None:
            db.add(EventBookmark(college_id=snuc.id, event_id=ev.id, user_id=u["stu_main"].id))
            _bump(stats, "event_bookmarks", True)

    # Teammate posts & requests
    p1 = db.query(TeammatePost).filter(TeammatePost.college_id == snuc.id, TeammatePost.title == "[DEMO] Need 1 ML Engineer for Rover Buildathon").first()
    if p1 is None:
        p1 = TeammatePost(
            college_id=snuc.id, user_id=u["stu_main"].id, event_id=events["demo-free-hack"].id,
            title="[DEMO] Need 1 ML Engineer for Rover Buildathon",
            looking_for="Someone comfortable with OpenCV / YOLO for object detection.",
            skills_json=["Python", "OpenCV", "PyTorch"], is_open=True,
        )
        db.add(p1)
        db.flush()
        _bump(stats, "teammate_posts", True)

    p2 = db.query(TeammatePost).filter(TeammatePost.college_id == snuc.id, TeammatePost.title == "[DEMO] Futsal Cup Striker + Goalkeeper").first()
    if p2 is None:
        p2 = TeammatePost(
            college_id=snuc.id, user_id=u["stu_3"].id, event_id=events["demo-sports"].id,
            title="[DEMO] Futsal Cup Striker + Goalkeeper",
            looking_for="2 energetic players for evening practice runs.",
            skills_json=["Futsal", "Teamwork"], is_open=True,
        )
        db.add(p2)
        db.flush()
        _bump(stats, "teammate_posts", True)

    if db.query(TeammateRequest).filter(TeammateRequest.post_id == p1.id, TeammateRequest.requester_user_id == u["stu_2"].id).first() is None:
        db.add(TeammateRequest(college_id=snuc.id, post_id=p1.id, requester_user_id=u["stu_2"].id, note="Happy to help with vision models & UI!", status="pending"))
        _bump(stats, "teammate_requests", True)
    if db.query(TeammateRequest).filter(TeammateRequest.post_id == p2.id, TeammateRequest.requester_user_id == u["stu_main"].id).first() is None:
        db.add(TeammateRequest(college_id=snuc.id, post_id=p2.id, requester_user_id=u["stu_main"].id, note="Can play goalkeeper!", status="accepted"))
        _bump(stats, "teammate_requests", True)

    # Rich notifications across categories
    note_specs = [
        ("stu_main", "event_booking", "[DEMO] Booking Confirmed: Autonomous Rover Buildathon", "Your signed QR pass is waiting in Wallet."),
        ("stu_main", "payment_update", "[DEMO] Payment Verified: Starlight Cultural Gala", "Razorpay test signature verified; seat confirmed."),
        ("stu_main", "event_waitlist", "[DEMO] Waitlist Position Updated", "You are next in line for Competitive Programming Finals."),
        ("stu_main", "club_decision", "[DEMO] Welcome to Coding Club", "Your open-join membership is now active."),
        ("stu_main", "announcement", "[DEMO] Campus Fest Passes Now Live", "Zenith Tech & Cultural Fest early-bird passes opened."),
        ("stu_main", "event_cancelled", "[DEMO] Photo Walk Cancelled", "Rainy Day Photo Walk cancelled due to weather advisory."),
    ]
    for ukey, cat, title, body in note_specs:
        usr = u[ukey]
        if db.query(Notification).filter(Notification.user_id == usr.id, Notification.title == title).first() is None:
            db.add(Notification(college_id=snuc.id, user_id=usr.id, category=cat, title=title, body=body, data_json={"demo": True}))
            _bump(stats, "notifications", True)
    db.flush()


def seed_founder(db: Session, ctx: dict, forum_ctx: dict, stats: dict[str, dict[str, int]]) -> None:
    snuc: College = ctx["snuc"]
    u: dict[str, User] = ctx["users"]
    reported_msg: ChatMessage | None = forum_ctx.get("reported_msg")

    # Sample open account report
    if db.query(Report).filter(Report.college_id == snuc.id, Report.reason == "[DEMO] Suspected duplicate account").first() is None:
        db.add(
            Report(
                college_id=snuc.id, reporter_user_id=u["stu_2"].id, target_type="user",
                target_id=u["stu_4"].id, reason="[DEMO] Suspected duplicate account",
                details="Synthetic demo report for founder review workflow testing.", status="open",
            )
        )
        _bump(stats, "reports", True)

    # Sample reported message WITH snapshot (demonstrates founder privacy boundary!)
    if reported_msg is not None and db.query(Report).filter(Report.target_id == reported_msg.id, Report.target_type == "forum_message").first() is None:
        db.add(
            Report(
                college_id=snuc.id, reporter_user_id=u["stu_2"].id, target_type="forum_message",
                target_id=reported_msg.id, reason="[DEMO] Off-topic forum message check",
                details="Synthetic demo fixture showing snapshot-only founder access.",
                reported_message_snapshot={
                    "message_id": str(reported_msg.id),
                    "sender_user_id": str(reported_msg.sender_user_id),
                    "sender_name": u["stu_3"].name,
                    "body": reported_msg.body,
                    "forum_id": str(reported_msg.forum_id),
                    "created_at": reported_msg.created_at.isoformat(),
                },
                status="reviewed",
                resolution_note="[DEMO] Reviewed — harmless technical chat.",
                resolved_at=datetime.now(UTC),
            )
        )
        _bump(stats, "reports", True)

    if db.query(AuditLog).filter(AuditLog.action == "demo.seed_completed").first() is None:
        db.add(
            AuditLog(
                college_id=snuc.id, actor_user_id=u["fac_coord"].id,
                action="demo.seed_completed", entity_type="system",
                metadata_json={"synthetic": True, "label": "DEMO"},
            )
        )
        _bump(stats, "audit_logs", True)
    db.flush()


def run_demo_seed(db: Session, scope: str = "all") -> dict[str, dict[str, int]]:
    stats: dict[str, dict[str, int]] = {}
    ctx = seed_accounts(db, stats)
    if scope in ("all", "clubs", "forums", "events", "registrations", "attendance", "fests", "social", "founder"):
        clubs = seed_clubs(db, ctx, stats)
    else:
        clubs = {}
    forum_ctx = seed_forums(db, ctx, clubs, stats) if scope in ("all", "forums", "founder") else {}
    events = seed_events(db, ctx, clubs, stats) if scope in ("all", "events", "registrations", "attendance", "fests", "social") else {}
    regs = seed_registrations(db, ctx, events, stats) if scope in ("all", "registrations", "attendance") else {}
    if scope in ("all", "attendance"):
        seed_attendance(db, ctx, events, regs, stats)
    if scope in ("all", "fests"):
        seed_fests(db, ctx, events, stats)
    if scope in ("all", "social"):
        seed_social(db, ctx, events, stats)
    if scope in ("all", "founder"):
        seed_founder(db, ctx, forum_ctx, stats)
    db.commit()
    return stats


def main() -> None:
    parser = argparse.ArgumentParser(description="CampusLine development-only idempotent demo seeder")
    parser.add_argument(
        "scope",
        nargs="?",
        default="all",
        choices=["all", "accounts", "clubs", "forums", "events", "registrations", "attendance", "fests", "social", "founder"],
    )
    args = parser.parse_args()

    settings = get_settings()
    _assert_safe_dev_target(settings, settings.database_migration_url)
    eng = create_engine(settings.database_migration_url, future=True)
    Local = sessionmaker(bind=eng, future=True)
    with Local() as db:
        stats = run_demo_seed(db, args.scope)
    print(f"DEMO_SEED scope={args.scope} OK")
    for bucket, counts in sorted(stats.items()):
        print(f"  {bucket}: created={counts['created']} existing={counts['existing']}")


if __name__ == "__main__":
    main()
