"""Idempotent Three-Club Demonstration Setup Plan (DRY-RUN by default).

SAFETY:
- NEVER accesses `lifelens`.
- NEVER modifies primary roles, passwords, email verification status, or account status.
- NEVER creates or modifies any `college_admin`.
- NEVER deletes, truncates, resets, or cleans up existing records.
- Defaults to `--dry-run`; requires `--apply --confirm-live` for any writes.
"""

from __future__ import annotations

import argparse
import sys
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.core.database import set_rls_context
from app.models.stage1 import College, User
from app.models.stage2 import Club, ClubRole, ClubTeam, ClubTeamMember
from app.models.stage4 import Forum, ForumMember

COLLEGE_SLUG = "snuc"

# Existing real accounts for Club 2 ("Robotics & AI Society") — roles/credentials NEVER modified.
AMRUTHA_EMAIL = "amrutha25110431@snuchennai.edu.in"  # stays faculty -> faculty_coordinator
NEEL_EMAIL = "neel25110424@snuchennai.edu.in"        # stays student -> club_head
HAREENI_EMAIL = "hareeni25110227@snuchennai.edu.in"  # stays student -> vertical_member

# Existing demo accounts for Club 3 ("Design & Media Guild") — enables multi-club selector demo.
DEMO_COORD_EMAIL = "demo.prof.ramesh@snuchennai.edu.in"
DEMO_ADVISOR_EMAIL = "demo.prof.meera@snuchennai.edu.in"
DEMO_HEAD_EMAIL = "demo.aarav@snuchennai.edu.in"

THREE_CLUBS_SPEC = [
    {
        "slug": "demo-coding-dev",
        "name": "Coding & Development Club",
        "category": "Technical",
        "description": "Existing demo club (preserved untouched).",
        "existing_only": True,
    },
    {
        "slug": "robotics-ai-society",
        "name": "Robotics & AI Society",
        "category": "Engineering & AI",
        "description": "Autonomous systems, computer vision, embedded robotics, and applied AI builds.",
        "existing_only": False,
        "coordinator_email": AMRUTHA_EMAIL,
        "advisor_email": None,
        "club_head_email": NEEL_EMAIL,
        "verticals": [
            {
                "name": "Autonomous Systems",
                "description": "Path planning, control loops, and embedded firmware.",
                "members": [],
            },
            {
                "name": "Perception & Events",
                "description": "Vision pipelines, demo days, and event logistics.",
                "members": [(HAREENI_EMAIL, "vertical_member", {})],
            },
        ],
    },
    {
        "slug": "design-media-guild",
        "name": "Design & Media Guild",
        "category": "Creative & Media",
        "description": "Visual identity, campus journalism, filmmaking, and product design.",
        "existing_only": False,
        "coordinator_email": DEMO_COORD_EMAIL,
        "advisor_email": DEMO_ADVISOR_EMAIL,
        "club_head_email": DEMO_HEAD_EMAIL,
        "verticals": [
            {
                "name": "Visual Storytelling",
                "description": "Photography, editorial layout, and motion graphics.",
                "members": [],
            },
        ],
    },
]


def _ensure_club_role(
    db: Session,
    *,
    college_id: UUID,
    club_id: UUID,
    user: User,
    role: str,
    appointed_by_user_id: UUID,
    custom_title: str | None = None,
) -> bool:
    existing = (
        db.query(ClubRole)
        .filter(
            ClubRole.college_id == college_id,
            ClubRole.club_id == club_id,
            ClubRole.user_id == user.id,
            ClubRole.role == role,
            ClubRole.removed_at.is_(None),
        )
        .first()
    )
    if existing is not None:
        return False
    db.add(
        ClubRole(
            college_id=college_id,
            club_id=club_id,
            user_id=user.id,
            role=role,
            custom_title=custom_title,
            permissions_json={},
            appointed_by_user_id=appointed_by_user_id,
        )
    )
    db.flush()
    return True


def _ensure_forum(
    db: Session,
    *,
    college_id: UUID,
    club_id: UUID | None,
    forum_type: str,
    name: str,
    description: str,
    visibility: str,
    creator_id: UUID,
    team_id: UUID | None = None,
) -> tuple[Forum, bool]:
    q = db.query(Forum).filter(Forum.college_id == college_id, Forum.forum_type == forum_type)
    q = q.filter(Forum.club_id.is_(None)) if club_id is None else q.filter(Forum.club_id == club_id)
    if team_id is not None:
        q = q.filter(Forum.team_id == team_id)
    existing = q.order_by(Forum.created_at.asc()).first()
    if existing is not None:
        return existing, False
    f = Forum(
        college_id=college_id,
        club_id=club_id,
        team_id=team_id,
        name=name[:120],
        description=description,
        visibility=visibility,
        posting_policy="everyone",
        forum_type=forum_type,
        created_by_user_id=creator_id,
    )
    db.add(f)
    db.flush()
    return f, True


def _ensure_forum_member(db: Session, *, forum: Forum, user_id: UUID, role: str) -> bool:
    existing = (
        db.query(ForumMember)
        .filter(
            ForumMember.college_id == forum.college_id,
            ForumMember.forum_id == forum.id,
            ForumMember.user_id == user_id,
        )
        .first()
    )
    if existing is not None:
        return False
    db.add(
        ForumMember(
            college_id=forum.college_id,
            forum_id=forum.id,
            user_id=user_id,
            role=role,
        )
    )
    db.flush()
    return True


def apply_three_clubs_plan(db: Session, *, college_slug: str = COLLEGE_SLUG, dry_run: bool = True) -> dict:
    """Inspect or apply the three-club setup idempotently without modifying existing accounts."""
    set_rls_context(db, is_system=True)
    college = db.query(College).filter(College.slug == college_slug).first()
    if college is None:
        raise RuntimeError(f"College slug '{college_slug}' not found.")

    required_emails = {
        AMRUTHA_EMAIL: "faculty",
        NEEL_EMAIL: "student",
        HAREENI_EMAIL: "student",
        DEMO_COORD_EMAIL: "faculty",
        DEMO_ADVISOR_EMAIL: "faculty",
        DEMO_HEAD_EMAIL: "student",
    }
    users_by_email: dict[str, User] = {}
    for email, expected_role in required_emails.items():
        u = db.query(User).filter(User.college_id == college.id, User.email == email).first()
        if u is None:
            raise RuntimeError(f"Required account missing: {email}")
        if u.role != expected_role:
            raise RuntimeError(f"Account {email} has role '{u.role}', expected '{expected_role}'")
        if u.status != "active":
            raise RuntimeError(f"Account {email} is not active (status='{u.status}')")
        users_by_email[email] = u

    summary: dict[str, object] = {
        "dry_run": dry_run,
        "college": college.slug,
        "clubs_created": [],
        "roles_added": [],
        "verticals_created": [],
        "vertical_members_added": [],
        "forums_created": [],
        "forum_members_added": [],
    }

    for spec in THREE_CLUBS_SPEC:
        existing_club = (
            db.query(Club).filter(Club.college_id == college.id, Club.slug == spec["slug"]).first()
        )
        if spec["existing_only"]:
            if existing_club is not None:
                # Ensure its Open Club Forum exists (do not duplicate or modify existing hierarchy).
                open_f = (
                    db.query(Forum)
                    .filter(
                        Forum.college_id == college.id,
                        Forum.club_id == existing_club.id,
                        Forum.forum_type == "general",
                        Forum.visibility == "public",
                    )
                    .first()
                )
                if open_f is None:
                    summary["forums_created"].append(f"{existing_club.name} Open Forum")
            continue

        coord = users_by_email[spec["coordinator_email"]]
        advisor = users_by_email[spec["advisor_email"]] if spec["advisor_email"] else None
        club_head = users_by_email[spec["club_head_email"]]

        if dry_run:
            if existing_club is None:
                summary["clubs_created"].append(spec["name"])
            summary["roles_added"].append(f"{spec['name']}: {coord.email} -> faculty_coordinator")
            if advisor:
                summary["roles_added"].append(f"{spec['name']}: {advisor.email} -> faculty_advisor")
            summary["roles_added"].append(f"{spec['name']}: {club_head.email} -> club_head")
            for v in spec["verticals"]:
                summary["verticals_created"].append(f"{spec['name']}: {v['name']}")
                for mem_email, pos, _ in v["members"]:
                    summary["vertical_members_added"].append(f"{spec['name']}/{v['name']}: {mem_email} -> {pos}")
            summary["forums_created"].append(f"{spec['name']} Open Forum (general/public)")
            summary["forums_created"].append(f"{spec['name']} / Club Faculty Coordination (faculty_coordinators)")
            continue

        club = existing_club
        if club is None:
            club = Club(
                college_id=college.id,
                name=spec["name"],
                slug=spec["slug"],
                description=spec["description"],
                category=spec["category"],
                joining_mode="application",
                is_active=True,
                created_by_user_id=coord.id,
            )
            db.add(club)
            db.flush()
            summary["clubs_created"].append(club.name)

        if _ensure_club_role(
            db,
            college_id=college.id,
            club_id=club.id,
            user=coord,
            role="faculty_coordinator",
            appointed_by_user_id=coord.id,
        ):
            summary["roles_added"].append(f"{club.name}: {coord.email} -> faculty_coordinator")

        if advisor and _ensure_club_role(
            db,
            college_id=college.id,
            club_id=club.id,
            user=advisor,
            role="faculty_advisor",
            appointed_by_user_id=coord.id,
        ):
            summary["roles_added"].append(f"{club.name}: {advisor.email} -> faculty_advisor")

        if _ensure_club_role(
            db,
            college_id=college.id,
            club_id=club.id,
            user=club_head,
            role="club_head",
            custom_title="Club Head",
            appointed_by_user_id=coord.id,
        ):
            summary["roles_added"].append(f"{club.name}: {club_head.email} -> club_head")

        # Core club forums (one per type, zero duplicates).
        f_open, created = _ensure_forum(
            db,
            college_id=college.id,
            club_id=club.id,
            forum_type="general",
            name=f"{club.name} Open Forum",
            description="Student-only Open Club Forum. Joining does not grant club membership.",
            visibility="public",
            creator_id=club_head.id,
        )
        if created:
            summary["forums_created"].append(f"{club.name} / {f_open.name}")
        if _ensure_forum_member(db, forum=f_open, user_id=club_head.id, role="admin"):
            summary["forum_members_added"].append(f"{f_open.name}: {club_head.email}")

        f_fac, created = _ensure_forum(
            db,
            college_id=college.id,
            club_id=club.id,
            forum_type="faculty_coordinators",
            name="Club Faculty Coordination",
            description="Private coordination forum for faculty coordinators, advisors, and club head.",
            visibility="private_hidden",
            creator_id=coord.id,
        )
        if created:
            summary["forums_created"].append(f"{club.name} / {f_fac.name}")
        if _ensure_forum_member(db, forum=f_fac, user_id=coord.id, role="admin"):
            summary["forum_members_added"].append(f"{f_fac.name}: {coord.email}")
        if advisor and _ensure_forum_member(db, forum=f_fac, user_id=advisor.id, role="member"):
            summary["forum_members_added"].append(f"{f_fac.name}: {advisor.email}")
        if _ensure_forum_member(db, forum=f_fac, user_id=club_head.id, role="member"):
            summary["forum_members_added"].append(f"{f_fac.name}: {club_head.email}")

        f_mem, created = _ensure_forum(
            db,
            college_id=college.id,
            club_id=club.id,
            forum_type="club_members",
            name="Club Members Forum",
            description="Private forum for active official club members.",
            visibility="private_hidden",
            creator_id=coord.id,
        )
        if created:
            summary["forums_created"].append(f"{club.name} / {f_mem.name}")
        for uid, role, email_lbl in (
            (coord.id, "admin", coord.email),
            (club_head.id, "admin", club_head.email),
        ):
            if _ensure_forum_member(db, forum=f_mem, user_id=uid, role=role):
                summary["forum_members_added"].append(f"{f_mem.name}: {email_lbl}")

        f_stu, created = _ensure_forum(
            db,
            college_id=college.id,
            club_id=club.id,
            forum_type="student_coordinators",
            name="Club Leadership",
            description="Private club head & leadership planning space.",
            visibility="private_hidden",
            creator_id=club_head.id,
        )
        if created:
            summary["forums_created"].append(f"{club.name} / {f_stu.name}")
        if _ensure_forum_member(db, forum=f_stu, user_id=club_head.id, role="admin"):
            summary["forum_members_added"].append(f"{f_stu.name}: {club_head.email}")

        f_org, created = _ensure_forum(
            db,
            college_id=college.id,
            club_id=club.id,
            forum_type="organizing",
            name="Club Organizing",
            description="All accepted organizing verticals and club leadership.",
            visibility="private_hidden",
            creator_id=club_head.id,
        )
        if created:
            summary["forums_created"].append(f"{club.name} / {f_org.name}")
        if _ensure_forum_member(db, forum=f_org, user_id=club_head.id, role="admin"):
            summary["forum_members_added"].append(f"{f_org.name}: {club_head.email}")

        # Ensure coordinator belongs to college-wide Administrator Coordination Forum.
        admin_forum, _ = _ensure_forum(
            db,
            college_id=college.id,
            club_id=None,
            forum_type="college_faculty",
            name="Administrator Coordination Forum",
            description="Private coordination space for College Administrators and active Faculty Coordinators.",
            visibility="private_hidden",
            creator_id=coord.id,
        )
        if _ensure_forum_member(db, forum=admin_forum, user_id=coord.id, role="member"):
            summary["forum_members_added"].append(f"{admin_forum.name}: {coord.email}")

        for v in spec["verticals"]:
            team = (
                db.query(ClubTeam)
                .filter(ClubTeam.college_id == college.id, ClubTeam.club_id == club.id, ClubTeam.name == v["name"])
                .first()
            )
            if team is None:
                team = ClubTeam(
                    college_id=college.id,
                    club_id=club.id,
                    name=v["name"],
                    description=v["description"],
                    created_by_user_id=club_head.id,
                )
                db.add(team)
                db.flush()
                summary["verticals_created"].append(f"{club.name}: {team.name}")
            tf, tf_created = _ensure_forum(
                db,
                college_id=college.id,
                club_id=club.id,
                team_id=team.id,
                forum_type="team",
                name=f"{team.name} Vertical",
                description=f"Internal organizing discussion for {team.name}.",
                visibility="private_hidden",
                creator_id=club_head.id,
            )
            if tf_created:
                summary["forums_created"].append(f"{club.name} / {tf.name}")
            if team.forum_id != tf.id:
                team.forum_id = tf.id
                db.flush()
            _ensure_forum_member(db, forum=tf, user_id=club_head.id, role="admin")

            for mem_email, pos, perms in v["members"]:
                mu = users_by_email[mem_email]
                existing_tm = (
                    db.query(ClubTeamMember)
                    .filter(
                        ClubTeamMember.college_id == college.id,
                        ClubTeamMember.team_id == team.id,
                        ClubTeamMember.user_id == mu.id,
                    )
                    .first()
                )
                if existing_tm is None:
                    db.add(
                        ClubTeamMember(
                            team_id=team.id,
                            user_id=mu.id,
                            college_id=college.id,
                            status="accepted",
                            position=pos,
                            permissions_json=perms,
                            invited_by_user_id=club_head.id,
                            responded_at=datetime.now(UTC),
                        )
                    )
                    db.flush()
                    summary["vertical_members_added"].append(f"{club.name}/{team.name}: {mem_email} -> {pos}")
                if _ensure_forum_member(db, forum=tf, user_id=mu.id, role="member"):
                    summary["forum_members_added"].append(f"{tf.name}: {mem_email}")
                if _ensure_forum_member(db, forum=f_org, user_id=mu.id, role="member"):
                    summary["forum_members_added"].append(f"{f_org.name}: {mem_email}")
                if _ensure_forum_member(db, forum=f_mem, user_id=mu.id, role="member"):
                    summary["forum_members_added"].append(f"{f_mem.name}: {mem_email}")

    if not dry_run:
        db.commit()
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description="CampusLine Three-Club Setup Plan (dry-run by default)")
    parser.add_argument("--apply", action="store_true", help="Write changes instead of dry-run.")
    parser.add_argument("--confirm-live", action="store_true", help="Explicit confirmation required with --apply.")
    args = parser.parse_args()

    if args.apply and not args.confirm_live:
        print("Refusing to write without --confirm-live.", file=sys.stderr)
        return 2

    settings = get_settings()
    url = settings.database_migration_url
    if "lifelens" in url.lower():
        raise RuntimeError("Refusing to touch lifelens database.")

    eng = create_engine(url, future=True)
    with eng.connect() as conn:
        dbname = conn.execute(text("SELECT current_database()")).scalar()
        if dbname == "lifelens":
            raise RuntimeError("Refusing to touch lifelens database.")

    SessionMaker = sessionmaker(bind=eng, future=True)
    with SessionMaker() as db:
        result = apply_three_clubs_plan(db, dry_run=not args.apply)
        print(result)
    eng.dispose()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
