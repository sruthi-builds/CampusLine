"""Add optional registration deadline (reg_close_at) to fests.

Revision ID: 0017_fest_reg_close_at
Revises: 0016_event_scanners_single_admin
Create Date: 2026-12-28
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "0017_fest_reg_close_at"
down_revision = "0016_event_scanners_single_admin"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "fests",
        sa.Column("reg_close_at", sa.DateTime(timezone=True), nullable=True),
    )
    with op.batch_alter_table("fests") as batch_op:
        batch_op.create_check_constraint(
            "ck_fests_reg_close_order",
            "reg_close_at IS NULL OR reg_close_at <= end_at",
        )


def downgrade() -> None:
    with op.batch_alter_table("fests") as batch_op:
        batch_op.drop_constraint("ck_fests_reg_close_order", type_="check")
    op.drop_column("fests", "reg_close_at")
