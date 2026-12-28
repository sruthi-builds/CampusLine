"""Allow nullable selfie_file_id for student ID-card-only verification submissions.

Revision ID: 0011_student_id_only
Revises: 0010_college_onboarding
Create Date: 2026-12-27

NOTE: Prepared only — DO NOT apply to a live database without explicit approval.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0011_student_id_only"
down_revision: str | None = "0010_college_onboarding"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.alter_column(
        "id_verifications",
        "selfie_file_id",
        existing_type=sa.Uuid(),
        nullable=True,
    )


def downgrade() -> None:
    bind = op.get_bind()
    null_count = bind.execute(
        sa.text("SELECT COUNT(*) FROM id_verifications WHERE selfie_file_id IS NULL")
    ).scalar_one()
    if null_count > 0:
        raise RuntimeError(
            f"Refusing to downgrade 0011_student_id_only: "
            f"{null_count} student ID-only verification record(s) have NULL selfie_file_id. "
            "Remove or backfill those rows explicitly before downgrading."
        )
    op.alter_column(
        "id_verifications",
        "selfie_file_id",
        existing_type=sa.Uuid(),
        nullable=False,
    )
