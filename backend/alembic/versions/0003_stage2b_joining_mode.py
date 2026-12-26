"""Stage 2B: Add clubs.joining_mode ('open' | 'application') defaulting to 'application'.

Revision ID: 0003_stage2b_joining_mode
Revises: 0002_stage2_clubs
Create Date: 2026-12-26
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0003_stage2b_joining_mode"
down_revision: str | None = "0002_stage2_clubs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "clubs",
        sa.Column(
            "joining_mode",
            sa.String(16),
            nullable=False,
            server_default="application",
        ),
    )
    op.create_check_constraint(
        "ck_clubs_joining_mode",
        "clubs",
        "joining_mode IN ('open', 'application')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_clubs_joining_mode", "clubs", type_="check")
    op.drop_column("clubs", "joining_mode")
