"""Stage 4 API: extended profiles, teammate finder, calendar feed, and college fests/passes."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import require_college_member, require_faculty_mgmt, require_student
from app.core.database import get_db
from app.models.stage1 import User
from app.models.stage2 import Club
from app.models.stage3 import Event, EventRegistration
from app.models.stage4 import (
    ExtendedProfile,
    Fest,
    FestPass,
    FestPassPurchase,
    FestSubEvent,
    TeammatePost,
    TeammateRequest,
)
from app.services.audit import write_audit

router = APIRouter(tags=["social-fests-profile"])


class ProfileUpdateRequest(BaseModel):
    headline: str = Field(default="", max_length=160)
    bio: str = Field(default="", max_length=2000)
    skills: list[str] = Field(default_factory=list, max_length=30)
    certifications: list[str] = Field(default_factory=list, max_length=30)
    experience: list[str] = Field(default_factory=list, max_length=30)


class TeammatePostCreateRequest(BaseModel):
    event_id: UUID | None = None
    title: str = Field(min_length=2, max_length=140)
    looking_for: str = Field(min_length=2, max_length=240)
    skills: list[str] = Field(default_factory=list, max_length=20)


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
    db.commit()
    return {"updated": True}


# --- Calendar Feed ---
@router.get("/calendar")
def get_calendar_events(
    scope: str = Query(default="college", pattern="^(personal|college)$"),
    user: User = Depends(require_college_member),
    db: Session = Depends(get_db),
):
    q = (
        db.query(Event, Club.name)
        .join(Club, (Club.id == Event.club_id) & (Club.college_id == Event.college_id))
        .filter(Event.college_id == user.college_id, Event.is_published.is_(True), Event.is_cancelled.is_(False))
    )
    if scope == "personal":
        reg_ids = db.query(EventRegistration.event_id).filter(
            EventRegistration.college_id == user.college_id,
            EventRegistration.user_id == user.id,
            EventRegistration.status.in_(("confirmed", "waitlist_offered", "pending_payment")),
        )
        q = q.filter(Event.id.in_(reg_ids))
    rows = q.order_by(Event.start_at.asc()).limit(200).all()
    return [
        {"id": str(ev.id), "title": ev.title, "club_name": cname, "venue": ev.venue, "start_at": ev.start_at.isoformat(), "end_at": ev.end_at.isoformat(), "od_eligible": ev.od_eligible}
        for ev, cname in rows
    ]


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


# --- Fests & Passes (with Time-Clash Warnings) ---
@router.get("/fests")
def list_fests(user: User = Depends(require_college_member), db: Session = Depends(get_db)):
    fests = db.query(Fest).filter(Fest.college_id == user.college_id).order_by(Fest.start_at.asc()).all()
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
                "passes": [
                    {"id": str(p.id), "name": p.name, "pass_type": p.pass_type, "tier": p.tier, "max_choices": p.max_choices, "price_paise": p.price_paise, "capacity": p.capacity}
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
    f = Fest(
        college_id=user.college_id,
        name=body.name.strip(),
        description=body.description,
        start_at=body.start_at,
        end_at=body.end_at,
        od_per_day=body.od_per_day,
        created_by_user_id=user.id,
    )
    db.add(f)
    db.flush()
    write_audit(db, action="fest.created", entity_type="fest", entity_id=f.id, actor_user_id=user.id, college_id=user.college_id)
    out = {"id": str(f.id), "name": f.name}
    db.commit()
    return out


@router.post("/fests/{fest_id}/sub-events/{event_id}")
def add_fest_sub_event(fest_id: UUID, event_id: UUID, tier: str = Query(default="standard"), user: User = Depends(require_faculty_mgmt), db: Session = Depends(get_db)):
    f = db.query(Fest).filter(Fest.id == fest_id, Fest.college_id == user.college_id).first()
    ev = db.query(Event).filter(Event.id == event_id, Event.college_id == user.college_id).first()
    if f is None or ev is None:
        raise HTTPException(status_code=404, detail="Fest or event not found")
    if db.query(FestSubEvent).filter(FestSubEvent.fest_id == f.id, FestSubEvent.event_id == ev.id).first() is None:
        db.add(FestSubEvent(college_id=user.college_id, fest_id=f.id, event_id=ev.id, tier=tier))
        db.commit()
    return {"linked": True}


@router.post("/fests/{fest_id}/passes", status_code=status.HTTP_201_CREATED)
def create_fest_pass(fest_id: UUID, body: FestPassCreateRequest, user: User = Depends(require_faculty_mgmt), db: Session = Depends(get_db)):
    f = db.query(Fest).filter(Fest.id == fest_id, Fest.college_id == user.college_id).first()
    if f is None:
        raise HTTPException(status_code=404, detail="Fest not found")
    p = FestPass(
        college_id=user.college_id,
        fest_id=f.id,
        name=body.name.strip(),
        pass_type=body.pass_type,
        tier=body.tier,
        max_choices=body.max_choices,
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
            "selected_event_ids": purch.selected_event_ids_json or [],
            "created_at": purch.created_at.isoformat(),
        }
        for purch, pname, ptype, fname in rows
    ]


@router.post("/fests/passes/{pass_id}/purchase", status_code=status.HTTP_201_CREATED)
def purchase_fest_pass(pass_id: UUID, body: FestPassPurchaseRequest, user: User = Depends(require_student), db: Session = Depends(get_db)):
    p = db.query(FestPass).filter(FestPass.id == pass_id, FestPass.college_id == user.college_id).with_for_update().first()
    if p is None:
        raise HTTPException(status_code=404, detail="Fest pass not found")
    sold = db.query(func.count(FestPassPurchase.id)).filter(FestPassPurchase.pass_id == p.id).scalar() or 0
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

    purch = FestPassPurchase(
        college_id=user.college_id,
        pass_id=p.id,
        user_id=user.id,
        selected_event_ids_json=[str(x) for x in body.selected_event_ids],
    )
    try:
        with db.begin_nested():
            db.add(purch)
            db.flush()
    except IntegrityError:
        raise HTTPException(status_code=409, detail="You already hold this fest pass.") from None
    out = {"id": str(purch.id), "pass_id": str(p.id), "time_clashes": clashes}
    db.commit()
    return out
