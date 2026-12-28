"""Conservative, honest Stage 1 ID card & selfie quality/risk checker.

Design principle (explicit requirement):
- Automated checks MUST NOT guarantee authenticity from ML scores.
- Uncertain results ALWAYS route to the Founder Review Queue (`auto_decision = 'review'`).
- Obviously unusable images (too small, extremely blurry, severe glare) return `retake_recommended`
  so the user gets immediate feedback, while still logging the submission for transparency.
- Face-match & OCR models are optional plug-ins and NEVER fabricated when not installed.
"""

from __future__ import annotations

import io
from dataclasses import dataclass

import numpy as np
from PIL import Image

from app.core.config import get_settings


@dataclass
class IDCheckResult:
    blur_score: float
    glare_ratio: float
    crop_ok: bool
    ocr_text_excerpt: str | None
    face_match_score: float | None
    spoof_risk_score: float
    ai_gen_risk_score: float | None
    auto_decision: str  # 'review' | 'retake_recommended'
    summary: dict


def _laplacian_variance(gray: np.ndarray) -> float:
    """Discrete 2D Laplacian variance — lower means blurrier."""
    if gray.shape[0] < 3 or gray.shape[1] < 3:
        return 0.0
    lap = (
        -4.0 * gray[1:-1, 1:-1]
        + gray[:-2, 1:-1]
        + gray[2:, 1:-1]
        + gray[1:-1, :-2]
        + gray[1:-1, 2:]
    )
    return float(np.var(lap))


def _glare_ratio(gray: np.ndarray) -> float:
    """Fraction of pixels near pure white saturation (specular flash glare)."""
    return float(np.mean(gray >= 248.0))


def _screen_grid_risk(gray: np.ndarray) -> float:
    """Advisory heuristic estimating periodic high-frequency banding typical of screen photos."""
    h, w = gray.shape
    if h < 64 or w < 64:
        return 0.5  # uncertain -> elevated advisory risk
    sample = gray[: min(h, 256), : min(w, 256)] - float(np.mean(gray))
    spectrum = np.abs(np.fft.fftshift(np.fft.fft2(sample)))
    cy, cx = spectrum.shape[0] // 2, spectrum.shape[1] // 2
    radius = min(cy, cx) // 4
    spectrum[cy - radius : cy + radius, cx - radius : cx + radius] = 0.0
    peak_ratio = float(np.max(spectrum) / (np.mean(spectrum) + 1e-6))
    # Map ratio conservatively into [0, 1]; anything high is flagged for human review.
    return round(min(1.0, max(0.0, (peak_ratio - 18.0) / 80.0)), 3)


def analyze_id_and_selfie(
    *,
    id_card_bytes: bytes,
    selfie_bytes: bytes,
    liveness_confirmed: bool,
) -> IDCheckResult:
    settings = get_settings()
    flags: list[str] = []

    with Image.open(io.BytesIO(id_card_bytes)) as id_img:
        id_rgb = id_img.convert("RGB")
        id_w, id_h = id_rgb.size
        id_gray = np.asarray(id_rgb.convert("L"), dtype=np.float32)

    with Image.open(io.BytesIO(selfie_bytes)) as sf_img:
        sf_rgb = sf_img.convert("RGB")
        sf_w, sf_h = sf_rgb.size
        sf_gray = np.asarray(sf_rgb.convert("L"), dtype=np.float32)

    blur_id = round(_laplacian_variance(id_gray), 2)
    blur_sf = round(_laplacian_variance(sf_gray), 2)
    glare_id = round(_glare_ratio(id_gray), 4)
    spoof_risk = _screen_grid_risk(id_gray)

    aspect = id_w / max(id_h, 1)
    crop_ok = (
        id_w >= settings.id_min_width
        and id_h >= settings.id_min_height
        and 0.6 <= aspect <= 2.4
    )

    if not crop_ok:
        flags.append(f"id_resolution_or_crop ({id_w}x{id_h}, aspect={aspect:.2f})")
    if sf_w < 240 or sf_h < 240:
        flags.append(f"selfie_too_small ({sf_w}x{sf_h})")
    if blur_id < settings.id_blur_min_variance:
        flags.append(f"id_blur_low (var={blur_id} < {settings.id_blur_min_variance})")
    if blur_sf < settings.id_blur_min_variance * 0.6:
        flags.append(f"selfie_blur_low (var={blur_sf})")
    if glare_id > settings.id_glare_max_ratio:
        flags.append(f"id_glare_high ({glare_id:.1%})")
    if spoof_risk >= 0.45:
        flags.append(f"possible_screen_moire_advisory (risk={spoof_risk})")
    if not liveness_confirmed:
        flags.append("liveness_prompt_not_confirmed")

    # Conservative Stage 1 rule:
    # - Hard usability failures recommend retake immediately.
    # - Otherwise ALWAYS route to founder review (never auto-approve from heuristics alone).
    hard_retake = (
        not crop_ok
        or blur_id < (settings.id_blur_min_variance * 0.4)
        or glare_id > (settings.id_glare_max_ratio * 1.6)
        or not liveness_confirmed
    )
    auto_decision = "retake_recommended" if hard_retake else "review"

    summary = {
        "id_dimensions": [id_w, id_h],
        "selfie_dimensions": [sf_w, sf_h],
        "id_blur_variance": blur_id,
        "selfie_blur_variance": blur_sf,
        "id_glare_ratio": glare_id,
        "screen_moire_advisory_risk": spoof_risk,
        "liveness_confirmed": liveness_confirmed,
        "flags": flags,
        "ocr_model_loaded": False,
        "face_match_model_loaded": False,
        "ai_gen_model_loaded": False,
        "note": (
            "Stage 1 runs deterministic quality & moire heuristics only. "
            "ML face-match/OCR/anti-spoof models are NOT claimed active and all uncertain "
            "submissions route to the Founder Review Queue."
        ),
    }

    return IDCheckResult(
        blur_score=blur_id,
        glare_ratio=glare_id,
        crop_ok=crop_ok,
        ocr_text_excerpt=None,
        face_match_score=None,
        spoof_risk_score=spoof_risk,
        ai_gen_risk_score=None,
        auto_decision=auto_decision,
        summary=summary,
    )


def analyze_student_id_card(*, id_card_bytes: bytes) -> IDCheckResult:
    """Validate a student's single college ID card photo (no selfie, no face match, no founder review)."""
    settings = get_settings()
    flags: list[str] = []

    with Image.open(io.BytesIO(id_card_bytes)) as id_img:
        id_rgb = id_img.convert("RGB")
        id_w, id_h = id_rgb.size
        id_gray = np.asarray(id_rgb.convert("L"), dtype=np.float32)

    blur_id = round(_laplacian_variance(id_gray), 2)
    glare_id = round(_glare_ratio(id_gray), 4)
    spoof_risk = _screen_grid_risk(id_gray)
    aspect = id_w / max(id_h, 1)
    crop_ok = (
        id_w >= settings.id_min_width
        and id_h >= settings.id_min_height
        and 0.55 <= aspect <= 2.6
    )

    if not crop_ok:
        flags.append(f"id_dimensions_advisory ({id_w}x{id_h}, aspect={aspect:.2f})")
    if blur_id < settings.id_blur_min_variance:
        flags.append(f"id_blur_advisory (var={blur_id})")
    if glare_id > settings.id_glare_max_ratio:
        flags.append(f"id_glare_advisory ({glare_id:.1%})")

    summary = {
        "mode": "student_id_only",
        "selfie_required": False,
        "face_match_required": False,
        "founder_review_required": False,
        "id_dimensions": [id_w, id_h],
        "id_blur_variance": blur_id,
        "id_glare_ratio": glare_id,
        "screen_moire_advisory_risk": spoof_risk,
        "flags": flags,
        "note": (
            "Student ID-card-only submission. Live selfie capture, face matching, and founder review "
            "are not required for students from verified colleges."
        ),
    }

    return IDCheckResult(
        blur_score=blur_id,
        glare_ratio=glare_id,
        crop_ok=crop_ok,
        ocr_text_excerpt=None,
        face_match_score=None,
        spoof_risk_score=spoof_risk,
        ai_gen_risk_score=None,
        auto_decision="review",
        summary=summary,
    )
