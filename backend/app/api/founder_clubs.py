"""Empty router stub for founder-only stuck-coordinator recovery override.

Implemented on `feature/faculty-management` according to `docs/STAGE2_API_CONTRACTS.md`.
"""

from __future__ import annotations

from fastapi import APIRouter

router = APIRouter(prefix="/founder/clubs", tags=["founder-clubs"])
