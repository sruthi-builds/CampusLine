"""Empty router stub for Workstream B (faculty/coordinator club management & handovers).

Implemented on `feature/faculty-management` according to `docs/STAGE2_API_CONTRACTS.md`.
"""

from __future__ import annotations

from fastapi import APIRouter

router = APIRouter(prefix="/manage/clubs", tags=["manage-clubs"])
