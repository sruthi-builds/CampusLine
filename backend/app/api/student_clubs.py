"""Empty router stub for Workstream A (student club discovery, following, applications).

Implemented on `feature/student-work` according to `docs/STAGE2_API_CONTRACTS.md`.
"""

from __future__ import annotations

from fastapi import APIRouter

router = APIRouter(prefix="/clubs", tags=["clubs"])
