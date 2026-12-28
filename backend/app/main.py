"""CampusLine FastAPI application entrypoint (Stage 1)."""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api import (
    auth,
    dm,
    events,
    forums,
    founder,
    founder_clubs,
    health,
    institution_onboarding,
    manage_clubs,
    media,
    onboarding,
    payments,
    safety,
    social_fests,
    student_clubs,
    sync,
    verification,
    wallet,
    workflows,
)
from app.core.config import get_settings

settings = get_settings()

app = FastAPI(
    title="CampusLine API",
    version="0.1.0",
    description="Stage 1: Multi-college accounts, verification, encryption, RLS, founder dashboard.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_security_headers(request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response


prefix = settings.api_prefix.rstrip("/")
app.include_router(health.router)
app.include_router(auth.router, prefix=prefix)
app.include_router(verification.router, prefix=prefix)
app.include_router(safety.router, prefix=prefix)
app.include_router(founder.router, prefix=prefix)
app.include_router(student_clubs.router, prefix=prefix)
app.include_router(manage_clubs.router, prefix=prefix)
app.include_router(founder_clubs.router, prefix=prefix)
app.include_router(events.router, prefix=prefix)
app.include_router(payments.router, prefix=prefix)
app.include_router(wallet.router, prefix=prefix)
app.include_router(forums.router, prefix=prefix)
app.include_router(dm.router, prefix=prefix)
app.include_router(social_fests.router, prefix=prefix)
app.include_router(media.router, prefix=prefix)
app.include_router(workflows.router, prefix=prefix)
app.include_router(onboarding.router, prefix=prefix)
app.include_router(institution_onboarding.router, prefix=prefix)
app.include_router(sync.router, prefix=prefix)
