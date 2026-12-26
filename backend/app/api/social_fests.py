"""Stage 4 API: extended profiles, teammate finder, calendar feed, and college fests/passes."""

from __future__ import annotations

import csv
import io
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import require_college_member, require_faculty_mgmt, require_student
from app.core.config import get_settings
from app.core.database import get_db
from app.models.stage1 import User
from app.models.stage2 import Club
from app.models.stage3 import Event, EventRegistration
from app.models.stage4 import (
    ExtendedProfile,
    Fest,
    FestCoordinator,
    FestPass,
    FestPassPurchase,
    FestSubEvent,
    TeammatePost,
    TeammateRequest,
)
from app.services.audit import write_audit
from app.services.razorpay_service import (
    RazorpayProviderError,
    create_razorpay_order,
    create_razorpay_refund,
)

router = APIRouter(tags=["social-fests-profile"])


class ProfileUpdateRequest(BaseModel):
    headline: str = Field(default="", max_length=160)
    bio: str = Field(default="", max_length=2000)
    skills: list[str] = Field(default_factory=list, max_length=30)
    certifications: list[str] = Field(default_factory=list, max_length=30)
    experience: list[str] = Field(default_factory=list, max_length=30)
    internships: list[str] = Field(default_factory=list, max_length=30)


class TeammatePostCreateRequest(BaseModel):
    event_id: UUID | None = None
    title: str = Field(min_length=2, max_length=140)
    looking_for: str = Field(min_length=2, max_length=240)
    skills: list[str] = Field(default_factory=list, max_length=20)
    max_team_size: int | None = Field(default=None, ge=2, le=20)


class TeammateRequestCreate(BaseModel):
    note: str = Field(default="", max_length=300)


class TeammateRequestDecision(BaseModel):
    decision: str = Field(pattern="^(accepted|declined)$")


class FestCreateRequest(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    description: str = Field(default="", max_length=2000)
    start_at: datetime
    end_at: datetime
    od_per_day: bool = True
    max_sub_events_per_club: int | None = Field(default=None, ge=1, le=50)
    is_paid: bool = False
    pass_price_paise: int = Field(default=0, ge=0)
    pass_capacity: int = Field(default=500, ge=1, le=50000)
    is_published: bool = True


class FestCoordinatorAssignRequest(BaseModel):
    user_id: UUID


class FestPassCreateRequest(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    pass_type: str = Field(default="common", pattern="^(common|tier|choose_n)$")
    tier: str | None = Field(default=None, max_length=32)
    max_choices: int | None = Field(default=None, ge=1, le=50)
    price_paise: int = Field(default=0, ge=0)
    capacity: int = Field(default=200, ge=1, le=50000)


class FestPassPurchaseRequest(BaseModel):
    selected_event_ids: list[UUID] = Field(default_factory=list)


# --- LinkedIn-inspired Profile ---
@router.get("/profile/me")
def get_my_profile(user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    ext = db.query(ExtendedProfile).filter(ExtendedProfile.user_id == user.id, ExtendedProfile.college_id == user.college_id).first()
    events_attended = db.query(func.count(EventRegistration.id)).filter(
        EventRegistration.college_id == user.college_id,
        EventRegistration.user_id == user.id,
        EventRegistration.status == "confirmed",
    ).scalar() or 0
    return {
        "user_id": str(user.id),
        "name": user.name,
        "email": user.email,
        "role": user.role,
        "headline": ext.headline if ext else "",
        "bio": ext.bio if ext else "",
        "skills": ext.skills_json if ext else [],
        "certifications": ext.certifications_json if ext else [],
        "experience": ext.experience_json if ext else [],
        "internships": ext.internships_json if ext else [],
        "has_avatar": user.avatar_file_id is not None,
        "events_participated": events_attended,
    }


@router.put("/profile/me")
def update_my_profile(body: ProfileUpdateRequest, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    ext = db.query(ExtendedProfile).filter(ExtendedProfile.user_id == user.id, ExtendedProfile.college_id == user.college_id).first()
    if ext is None:
        ext = ExtendedProfile(user_id=user.id, college_id=user.college_id)
        db.add(ext)
    ext.headline = body.headline.strip()
    ext.bio = body.bio.strip()
    ext.skills_json = [s.strip() for s in body.skills if s.strip()]
    ext.certifications_json = [s.strip() for s in body.certifications if s.strip()]
    ext.experience_json = [s.strip() for s in body.experience if s.strip()]
    ext.internships_json = [s.strip() for s in body.internships if s.strip()]
    db.commit()
    return {"updated": True}


# --- Calendar Feed ---
@router.get("/calendar")
def get_calendar_events(
    scope: str = Query(default="college", pattern="^(personal|bookmarked|college|fests|responsibilities)$"),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    from app.models.stage2 import ClubRole

    if scope == "fests":
        fq = db.query(Fest).filter(Fest.college_id == user.college_id)
        if user.role != "faculty_mgmt":
            fq = fq.filter(Fest.is_published.is_(True))
        fests = (
            fq.order_by(Fest.start_at.asc())
            .limit(100)
            .all()
        )
        return [
            {
                "id": str(f.id),
                "title": f.name,
                "club_name": "College Fest",
                "venue": "Campus-wide",
                "start_at": f.start_at.isoformat(),
                "end_at": f.end_at.isoformat(),
                "od_eligible": f.od_per_day,
                "item_type": "fest",
                "reg_close_at": None,
            }
            for f in fests
        ]

    q = (
        db.query(Event, Club.name)
        .join(Club, (Club.id == Event.club_id) & (Club.college_id == Event.college_id))
        .filter(Event.college_id == user.college_id, Event.is_cancelled.is_(False))
    )
    if scope == "responsibilities":
        managed_clubs = [
            r[0]
            for r in db.query(ClubRole.club_id)
            .filter(
                ClubRole.college_id == user.college_id,
                ClubRole.user_id == user.id,
                ClubRole.removed_at.is_(None),
                ClubRole.role.in_(("faculty_coordinator", "advisor", "student_coordinator")),
            )
            .all()
        ]
        if not managed_clubs:
            return []
        q = q.filter(Event.club_id.in_(managed_clubs))
    else:
        q = q.filter(Event.is_published.is_(True))
        if scope == "personal":
            if user.role != "student":
                # Faculty cannot register as students; show their club responsibilities when requesting personal.
                managed_clubs = [
                    r[0]
                    for r in db.query(ClubRole.club_id)
                    .filter(
                        ClubRole.college_id == user.college_id,
                        ClubRole.user_id == user.id,
                        ClubRole.removed_at.is_(None),
                        ClubRole.role.in_(("faculty_coordinator", "advisor")),
                    )
                    .all()
                ]
                q = q.filter(Event.club_id.in_(managed_clubs)) if managed_clubs else q.filter(Event.id.is_(None))
            else:
                reg_ids = db.query(EventRegistration.event_id).filter(
                    EventRegistration.college_id == user.college_id,
                    EventRegistration.user_id == user.id,
                    EventRegistration.status.in_(("confirmed", "waitlist_offered", "pending_payment")),
                )
                q = q.filter(Event.id.in_(reg_ids))
        elif scope == "bookmarked":
            from app.models.stage3 import EventBookmark

            bm_ids = db.query(EventBookmark.event_id).filter(
                EventBookmark.college_id == user.college_id,
                EventBookmark.user_id == user.id,
            )
            q = q.filter(Event.id.in_(bm_ids))

    rows = q.order_by(Event.start_at.asc()).limit(200).all()
    items = [
        {
            "id": str(ev.id),
            "title": ev.title,
            "club_name": cname,
            "venue": ev.venue,
            "start_at": ev.start_at.isoformat(),
            "end_at": ev.end_at.isoformat(),
            "od_eligible": ev.od_eligible,
            "item_type": "responsibility" if scope == "responsibilities" else "event",
            "reg_close_at": ev.reg_close_at.isoformat() if ev.reg_close_at else None,
        }
        for ev, cname in rows
    ]
    if scope == "college":
        fests = (
            db.query(Fest)
            .filter(Fest.college_id == user.college_id)
            .order_by(Fest.start_at.asc())
            .limit(50)
            .all()
        )
        items.extend(
            {
                "id": str(f.id),
                "title": f.name,
                "club_name": "College Fest",
                "venue": "Campus-wide",
                "start_at": f.start_at.isoformat(),
                "end_at": f.end_at.isoformat(),
                "od_eligible": f.od_per_day,
                "item_type": "fest",
                "reg_close_at": None,
            }
            for f in fests
        )
        items.sort(key=lambda x: x["start_at"])
    return items


# --- Teammate Finder ---
@router.get("/teammates")
def list_teammate_posts(user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    rows = (
        db.query(TeammatePost, User.name)
        .join(User, User.id == TeammatePost.user_id)
        .filter(TeammatePost.college_id == user.college_id, TeammatePost.is_open.is_(True))
        .order_by(TeammatePost.created_at.desc())
        .all()
    )
    return [
        {
            "id": str(p.id),
            "user_id": str(p.user_id),
            "author_name": n,
            "title": p.title,
            "looking_for": p.looking_for,
            "skills": p.skills_json or [],
            "max_team_size": p.max_team_size,
            "event_id": str(p.event_id) if p.event_id else None,
        }
        for p, n in rows
    ]


@router.post("/teammates", status_code=status.HTTP_201_CREATED)
def create_teammate_post(body: TeammatePostCreateRequest, user: User = Depends(require_student), db: Session = Depends(get_db)):
    p = TeammatePost(
        college_id=user.college_id,
        user_id=user.id,
        event_id=body.event_id,
        title=body.title.strip(),
        looking_for=body.looking_for.strip(),
        skills_json=[s.strip() for s in body.skills if s.strip()],
        max_team_size=body.max_team_size,
    )
    db.add(p)
    db.flush()
    out = {"id": str(p.id), "title": p.title}
    db.commit()
    return out


@router.get("/teammates/requests")
def list_my_teammate_requests(user: User = Depends(require_student), db: Session = Depends(get_db)):
    incoming_rows = (
        db.query(TeammateRequest, TeammatePost.title, User.name)
        .join(TeammatePost, TeammatePost.id == TeammateRequest.post_id)
        .join(User, User.id == TeammateRequest.requester_user_id)
        .filter(
            TeammateRequest.college_id == user.college_id,
            TeammatePost.user_id == user.id,
        )
        .order_by(TeammateRequest.created_at.desc())
        .all()
    )
    outgoing_rows = (
        db.query(TeammateRequest, TeammatePost.title, User.name)
        .join(TeammatePost, TeammatePost.id == TeammateRequest.post_id)
        .join(User, User.id == TeammatePost.user_id)
        .filter(
            TeammateRequest.college_id == user.college_id,
            TeammateRequest.requester_user_id == user.id,
        )
        .order_by(TeammateRequest.created_at.desc())
        .all()
    )
    return {
        "incoming": [
            {
                "id": str(r.id),
                "post_id": str(r.post_id),
                "post_title": ptitle,
                "requester_user_id": str(r.requester_user_id),
                "requester_name": rname,
                "note": r.note,
                "status": r.status,
            }
            for r, ptitle, rname in incoming_rows
        ],
        "outgoing": [
            {
                "id": str(r.id),
                "post_id": str(r.post_id),
                "post_title": ptitle,
                "owner_name": oname,
                "note": r.note,
                "status": r.status,
            }
            for r, ptitle, oname in outgoing_rows
        ],
    }


@router.post("/teammates/{post_id}/requests", status_code=status.HTTP_201_CREATED)
def send_teammate_request(post_id: UUID, body: TeammateRequestCreate, user: User = Depends(require_student), db: Session = Depends(get_db)):
    post = db.query(TeammatePost).filter(TeammatePost.id == post_id, TeammatePost.college_id == user.college_id).first()
    if post is None:
        raise HTTPException(status_code=404, detail="Teammate post not found")
    if post.user_id == user.id:
        raise HTTPException(status_code=409, detail="Cannot request your own post.")
    req = TeammateRequest(college_id=user.college_id, post_id=post.id, requester_user_id=user.id, note=body.note.strip())
    try:
        with db.begin_nested():
            db.add(req)
            db.flush()
    except IntegrityError:
        raise HTTPException(status_code=409, detail="Request already sent.") from None
    out = {"id": str(req.id), "status": req.status}
    db.commit()
    return out


@router.post("/teammates/requests/{request_id}/decision")
def decide_teammate_request(request_id: UUID, body: TeammateRequestDecision, user: User = Depends(require_student), db: Session = Depends(get_db)):
    req = db.query(TeammateRequest).filter(TeammateRequest.id == request_id, TeammateRequest.college_id == user.college_id).with_for_update().first()
    if req is None:
        raise HTTPException(status_code=404, detail="Request not found")
    post = db.query(TeammatePost).filter(TeammatePost.id == req.post_id).one()
    if post.user_id != user.id:
        raise HTTPException(status_code=403, detail="Only the post owner can accept or decline.")
    req.status = body.decision
    db.commit()
    return {"id": str(request_id), "status": req.status}


@router.patch("/teammates/{post_id}/close")
def close_teammate_post(post_id: UUID, user: User = Depends(require_student), db: Session = Depends(get_db)):
    post = db.query(TeammatePost).filter(TeammatePost.id == post_id, TeammatePost.college_id == user.college_id).first()
    if post is None:
        raise HTTPException(status_code=404, detail="Teammate post not found")
    if post.user_id != user.id:
        raise HTTPException(status_code=403, detail="Only the post owner can close this listing.")
    post.is_open = False
    db.commit()
    return {"id": str(post_id), "is_open": False}


# --- Fests & Passes (with Time-Clash Warnings) ---
@router.get("/fests")
def list_fests(user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    fq = db.query(Fest).filter(Fest.college_id == user.college_id)
    if user.role != "faculty_mgmt":
        fq = fq.filter(Fest.is_published.is_(True))
    fests = fq.order_by(Fest.start_at.asc()).all()
    out = []
    for f in fests:
        passes = db.query(FestPass).filter(FestPass.fest_id == f.id).all()
        sub_events = (
            db.query(Event, FestSubEvent.tier)
            .join(FestSubEvent, FestSubEvent.event_id == Event.id)
            .filter(FestSubEvent.fest_id == f.id)
            .all()
        )
        out.append(
            {
                "id": str(f.id),
                "name": f.name,
                "description": f.description,
                "start_at": f.start_at.isoformat(),
                "end_at": f.end_at.isoformat(),
                "od_per_day": f.od_per_day,
                "is_paid": f.is_paid,
                "pass_price_paise": f.pass_price_paise,
                "pass_capacity": f.pass_capacity,
                "is_published": f.is_published,
                "passes": [
                    {
                        "id": str(p.id),
                        "name": p.name,
                        "pass_type": p.pass_type,
                        "tier": p.tier,
                        "max_choices": p.max_choices,
                        "price_paise": p.price_paise,
                        "capacity": p.capacity,
                        "sold_count": (
                            sold := db.query(func.count(FestPassPurchase.id))
                            .filter(
                                FestPassPurchase.pass_id == p.id,
                                FestPassPurchase.status.in_(("confirmed", "pending_payment")),
                            )
                            .scalar()
                            or 0
                        ),
                        "seats_remaining": max(0, p.capacity - sold),
                    }
                    for p in passes
                ],
                "sub_events": [
                    {"id": str(e.id), "title": e.title, "tier": tier, "start_at": e.start_at.isoformat(), "end_at": e.end_at.isoformat()}
                    for e, tier in sub_events
                ],
            }
        )
    return out


@router.post("/fests", status_code=status.HTTP_201_CREATED)
def create_fest(body: FestCreateRequest, user: User = Depends(require_faculty_mgmt), db: Session = Depends(get_db)):
    if body.end_at <= body.start_at:
        raise HTTPException(status_code=422, detail="end_at must be after start_at.")
    if body.is_paid and body.pass_price_paise <= 0:
        raise HTTPException(status_code=422, detail="Paid fests must specify pass_price_paise > 0.")
    effective_price = body.pass_price_paise if body.is_paid else 0
    f = Fest(
        college_id=user.college_id,
        name=body.name.strip(),
        description=body.description,
        start_at=body.start_at,
        end_at=body.end_at,
        od_per_day=body.od_per_day,
        max_sub_events_per_club=body.max_sub_events_per_club,
        is_paid=body.is_paid,
        pass_price_paise=effective_price,
        pass_capacity=body.pass_capacity,
        is_published=body.is_published,
        created_by_user_id=user.id,
    )
    db.add(f)
    db.flush()
    # Single general admission pass model (FREE or PAID)
    gp = FestPass(
        college_id=user.college_id,
        fest_id=f.id,
        name="General Admission Pass",
        pass_type="common",
        price_paise=effective_price,
        capacity=body.pass_capacity,
    )
    db.add(gp)
    db.flush()
    write_audit(db, action="fest.created", entity_type="fest", entity_id=f.id, actor_user_id=user.id, college_id=user.college_id)
    out = {"id": str(f.id), "name": f.name, "pass_id": str(gp.id), "is_paid": f.is_paid, "pass_price_paise": effective_price}
    db.commit()
    return out


@router.get("/fests/{fest_id}/analytics")
def get_fest_analytics(fest_id: UUID, user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    f = (
        db.query(Fest)
        .filter(Fest.id == fest_id, Fest.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if f is None:
        raise HTTPException(status_code=404, detail="Fest not found")
    if not _can_manage_fest(db, f, user):
        raise HTTPException(status_code=403, detail="Authorized fest manager access required.")
    rows = (
        db.query(FestPassPurchase, User.name, User.email)
        .join(FestPass, FestPass.id == FestPassPurchase.pass_id)
        .join(User, User.id == FestPassPurchase.user_id)
        .filter(FestPass.fest_id == f.id, FestPassPurchase.college_id == user.college_id)
        .order_by(FestPassPurchase.created_at.desc())
        .all()
    )
    confirmed = [p for p, _, _ in rows if p.status == "confirmed"]
    pending = [p for p, _, _ in rows if p.status == "pending_payment"]
    refunded = [p for p, _, _ in rows if p.status == "refunded"]
    successful_paid = [p for p in confirmed if p.amount_paise > 0]
    return {
        "fest_id": str(f.id),
        "fest_name": f.name,
        "total_registrations": len(rows),
        "confirmed_passes": len(confirmed),
        "pending_payments": len(pending),
        "successful_payments": len(successful_paid),
        "amount_received_paise": sum(p.amount_paise for p in successful_paid),
        "refunded_count": len(refunded),
        "refunded_amount_paise": sum(p.amount_paise for p in refunded),
        "transactions": [
            {
                "purchase_id": str(p.id),
                "payer_name": uname,
                "payer_email": uemail,
                "status": p.status,
                "amount_paise": p.amount_paise,
                "provider_order_id": p.provider_order_id,
                "refund_id": p.refund_id,
                "created_at": p.created_at.isoformat(),
            }
            for p, uname, uemail in rows
        ],
    }


def _can_manage_fest(db: Session, fest: Fest, user: User) -> bool:
    if user.role == "faculty_mgmt":
        return True
    return (
        db.query(FestCoordinator.id)
        .filter(FestCoordinator.fest_id == fest.id, FestCoordinator.user_id == user.id, FestCoordinator.college_id == user.college_id)
        .first()
        is not None
    )


@router.post("/fests/{fest_id}/coordinators", status_code=status.HTTP_201_CREATED)
def assign_fest_coordinator(fest_id: UUID, body: FestCoordinatorAssignRequest, user: User = Depends(require_faculty_mgmt), db: Session = Depends(get_db)):
    f = (
        db.query(Fest)
        .filter(Fest.id == fest_id, Fest.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if f is None:
        raise HTTPException(status_code=404, detail="Fest not found")
    target = db.query(User).filter(User.id == body.user_id, User.college_id == user.college_id, User.status == "active").first()
    if target is None:
        raise HTTPException(status_code=404, detail="Target user not found in your college.")
    existing = db.query(FestCoordinator).filter(FestCoordinator.fest_id == f.id, FestCoordinator.user_id == target.id).first()
    if existing is None:
        db.add(FestCoordinator(college_id=f.college_id, fest_id=f.id, user_id=target.id, appointed_by_user_id=user.id))
        db.commit()
    return {"fest_id": str(f.id), "user_id": str(target.id), "assigned": True}


@router.delete("/fests/{fest_id}/coordinators/{target_user_id}")
def remove_fest_coordinator(fest_id: UUID, target_user_id: UUID, user: User = Depends(require_faculty_mgmt), db: Session = Depends(get_db)):
    db.query(FestCoordinator).filter(FestCoordinator.fest_id == fest_id, FestCoordinator.college_id == user.college_id, FestCoordinator.user_id == target_user_id).delete()
    db.commit()
    return {"removed": True}


@router.get("/fests/{fest_id}/od/export")
def export_fest_od_csv(fest_id: UUID, user: User = Depends(require_faculty_mgmt), db: Session = Depends(get_db)):
    f = (
        db.query(Fest)
        .filter(Fest.id == fest_id, Fest.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if f is None:
        raise HTTPException(status_code=404, detail="Fest not found")
    rows = (
        db.query(EventRegistration, Event.title, Event.start_at, Event.end_at, User.name, User.email)
        .join(FestSubEvent, FestSubEvent.event_id == EventRegistration.event_id)
        .join(Event, Event.id == EventRegistration.event_id)
        .join(User, User.id == EventRegistration.user_id)
        .filter(FestSubEvent.fest_id == f.id, EventRegistration.od_marked.is_(True))
        .order_by(Event.start_at.asc(), User.name.asc())
        .all()
    )
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["fest", "od_per_day", "sub_event", "name", "email", "start_at", "end_at"])
    for _r, etitle, s_at, e_at, uname, uemail in rows:
        w.writerow([f.name, f.od_per_day, etitle, uname, uemail, s_at.isoformat(), e_at.isoformat()])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="fest-{f.id}-od.csv"'},
    )


@router.post("/fests/{fest_id}/sub-events/{event_id}")
def add_fest_sub_event(fest_id: UUID, event_id: UUID, tier: str = Query(default="standard"), user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    f = db.query(Fest).filter(Fest.id == fest_id, Fest.college_id == user.college_id).first()
    ev = db.query(Event).filter(Event.id == event_id, Event.college_id == user.college_id).first()
    if f is None or ev is None:
        raise HTTPException(status_code=404, detail="Fest or event not found")
    if not _can_manage_fest(db, f, user):
        raise HTTPException(status_code=403, detail="Fest coordinator permission required.")
    if f.max_sub_events_per_club is not None:
        club_count = (
            db.query(func.count(FestSubEvent.event_id))
            .join(Event, Event.id == FestSubEvent.event_id)
            .filter(FestSubEvent.fest_id == f.id, Event.club_id == ev.club_id)
            .scalar()
            or 0
        )
        if club_count >= f.max_sub_events_per_club:
            raise HTTPException(status_code=409, detail=f"Club reached fest sub-event limit ({f.max_sub_events_per_club}).")
    if db.query(FestSubEvent).filter(FestSubEvent.fest_id == f.id, FestSubEvent.event_id == ev.id).first() is None:
        db.add(FestSubEvent(college_id=user.college_id, fest_id=f.id, event_id=ev.id, tier=tier))
        db.commit()
    return {"linked": True}


@router.post("/fests/{fest_id}/passes", status_code=status.HTTP_201_CREATED)
def create_fest_pass(fest_id: UUID, body: FestPassCreateRequest, user: User = Depends(require_faculty_mgmt), db: Session = Depends(get_db)):
    f = (
        db.query(Fest)
        .filter(Fest.id == fest_id, Fest.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if f is None:
        raise HTTPException(status_code=404, detail="Fest not found")
    existing_count = db.query(func.count(FestPass.id)).filter(FestPass.fest_id == f.id).scalar() or 0
    if existing_count >= 1:
        raise HTTPException(
            status_code=409,
            detail="A fest supports only one general admission pass (FREE or PAID). Multiple pass tiers are disabled.",
        )
    p = FestPass(
        college_id=user.college_id,
        fest_id=f.id,
        name=body.name.strip(),
        pass_type="common",
        tier=None,
        max_choices=None,
        price_paise=body.price_paise,
        capacity=body.capacity,
    )
    db.add(p)
    db.flush()
    out = {"id": str(p.id), "name": p.name}
    db.commit()
    return out


@router.get("/fests/my-passes")
def list_my_fest_passes(user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    rows = (
        db.query(FestPassPurchase, FestPass.name, FestPass.pass_type, Fest.name)
        .join(FestPass, FestPass.id == FestPassPurchase.pass_id)
        .join(Fest, Fest.id == FestPass.fest_id)
        .filter(
            FestPassPurchase.college_id == user.college_id,
            FestPassPurchase.user_id == user.id,
        )
        .order_by(FestPassPurchase.created_at.desc())
        .all()
    )
    return [
        {
            "id": str(purch.id),
            "pass_id": str(purch.pass_id),
            "pass_name": pname,
            "pass_type": ptype,
            "fest_name": fname,
            "status": purch.status,
            "amount_paise": purch.amount_paise,
            "provider_order_id": purch.provider_order_id,
            "refund_id": purch.refund_id,
            "selected_event_ids": purch.selected_event_ids_json or [],
            "created_at": purch.created_at.isoformat(),
        }
        for purch, pname, ptype, fname in rows
    ]


@router.post("/fests/passes/{pass_id}/purchase", status_code=status.HTTP_201_CREATED)
def purchase_fest_pass(pass_id: UUID, body: FestPassPurchaseRequest, user: User = Depends(require_student), db: Session = Depends(get_db)):
    meta = db.query(FestPass.fest_id).filter(FestPass.id == pass_id, FestPass.college_id == user.college_id).first()
    if meta is None:
        raise HTTPException(status_code=404, detail="Fest pass not found")
    fest = (
        db.query(Fest)
        .filter(Fest.id == meta[0], Fest.college_id == user.college_id)
        .with_for_update()
        .first()
    )
    if fest is None or not fest.is_published:
        raise HTTPException(status_code=404, detail="Fest is not available for registration.")
    p = db.query(FestPass).filter(FestPass.id == pass_id, FestPass.college_id == user.college_id).with_for_update().first()
    if p is None:
        raise HTTPException(status_code=404, detail="Fest pass not found")
    sold = (
        db.query(func.count(FestPassPurchase.id))
        .filter(FestPassPurchase.pass_id == p.id, FestPassPurchase.status.in_(("confirmed", "pending_payment")))
        .scalar()
        or 0
    )
    if sold >= p.capacity:
        raise HTTPException(status_code=409, detail="Fest pass sold out.")
    if p.pass_type == "choose_n" and p.max_choices and len(body.selected_event_ids) > p.max_choices:
        raise HTTPException(status_code=422, detail=f"Select at most {p.max_choices} sub-events.")

    # Detect time clashes across selected sub-events
    clashes: list[str] = []
    if len(body.selected_event_ids) > 1:
        evs = db.query(Event).filter(Event.id.in_(body.selected_event_ids), Event.college_id == user.college_id).order_by(Event.start_at.asc()).all()
        for i in range(len(evs)):
            for j in range(i + 1, len(evs)):
                if evs[i].end_at > evs[j].start_at:
                    clashes.append(f"{evs[i].title} overlaps with {evs[j].title}")

    now = datetime.now(UTC)
    payment_order_info: dict | None = None
    if p.price_paise > 0:
        settings = get_settings()
        try:
            rzp = create_razorpay_order(
                amount_paise=p.price_paise,
                currency="INR",
                receipt=f"fp_{p.id.hex[:16]}",
                notes={"fest_pass_id": str(p.id), "user_id": str(user.id)},
            )
        except RazorpayProviderError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from None
        purch_status = "pending_payment"
        provider = rzp["provider"]
        order_id = rzp["provider_order_id"]
        expires_at = now + timedelta(minutes=settings.payment_hold_minutes)
        payment_order_info = {
            "provider": provider,
            "provider_order_id": order_id,
            "amount_paise": p.price_paise,
            "currency": "INR",
            "razorpay_key_id": rzp["razorpay_key_id"],
            "is_mock": rzp["is_mock"],
        }
    else:
        purch_status = "confirmed"
        provider = "free"
        order_id = None
        expires_at = None

    purch = FestPassPurchase(
        college_id=user.college_id,
        pass_id=p.id,
        user_id=user.id,
        selected_event_ids_json=[str(x) for x in body.selected_event_ids],
        status=purch_status,
        amount_paise=p.price_paise,
        provider=provider,
        provider_order_id=order_id,
        reservation_expires_at=expires_at,
        paid_at=now if p.price_paise == 0 else None,
    )
    try:
        with db.begin_nested():
            db.add(purch)
            db.flush()
    except IntegrityError:
        raise HTTPException(status_code=409, detail="You already hold or have a pending order for this fest pass.") from None
    out = {
        "id": str(purch.id),
        "pass_id": str(p.id),
        "status": purch.status,
        "amount_paise": purch.amount_paise,
        "payment_order": payment_order_info,
        "time_clashes": clashes,
    }
    db.commit()
    return out


@router.post("/fests/passes/purchases/{purchase_id}/cancel")
def cancel_fest_pass_purchase(purchase_id: UUID, user: User = Depends(require_student), db: Session = Depends(get_db)):
    purch = (
        db.query(FestPassPurchase)
        .filter(FestPassPurchase.id == purchase_id, FestPassPurchase.college_id == user.college_id, FestPassPurchase.user_id == user.id)
        .with_for_update()
        .first()
    )
    if purch is None:
        raise HTTPException(status_code=404, detail="Fest pass purchase not found.")
    if purch.status in ("cancelled", "refunded", "expired"):
        raise HTTPException(status_code=409, detail=f"Purchase is already {purch.status}.")
    now = datetime.now(UTC)
    if purch.status == "confirmed" and purch.amount_paise > 0:
        payment_id = (purch.provider_payment_id or "").strip()
        if not payment_id:
            raise HTTPException(
                status_code=409,
                detail="Refund unavailable: missing payment reference. Please contact support.",
            )
        try:
            rfnd = create_razorpay_refund(
                payment_id=payment_id,
                amount_paise=purch.amount_paise,
                notes={"purchase_id": str(purch.id)},
            )
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None
        except RazorpayProviderError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from None
        purch.status = "refunded"
        purch.refund_id = rfnd["refund_id"]
        purch.refunded_at = now
    else:
        purch.status = "cancelled"
    purch.reservation_expires_at = None
    db.commit()
    return {"id": str(purch.id), "status": purch.status, "refund_id": purch.refund_id}
