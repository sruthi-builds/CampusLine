"""Add designated_club_head_ids_json to clubs for auto-inviting club heads on coordinator acceptance.

Revision ID: 0021_club_designated_heads
Revises: 0020_fest_pass_qr_and_pay
Create Date: 2027-01-01 16:15:00+00:00
"""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0021_club_designated_heads"
down_revision = "0020_fest_pass_qr_and_pay"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "clubs",
        sa.Column(
            "designated_club_head_ids_json",
            sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql"),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("clubs", "designated_club_head_ids_json")
