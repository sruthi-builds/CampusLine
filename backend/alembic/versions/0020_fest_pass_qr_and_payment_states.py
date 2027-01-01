"""Add QR attendance, idempotency key, failure reason, and payment_failed state to fest_pass_purchases.

Revision ID: 0020_fest_pass_qr_and_pay
Revises: 0019_personal_cal_club_approval
Create Date: 2027-01-01 07:35:00+00:00
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "0020_fest_pass_qr_and_pay"
down_revision = "0019_personal_cal_club_approval"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "clubs",
        sa.Column("legacy_visibility_exempt", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    op.add_column(
        "clubs",
        sa.Column("verticals_configured_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "clubs",
        sa.Column(
            "verticals_configured_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.execute(
        """
        UPDATE clubs
        SET verticals_configured_at = CURRENT_TIMESTAMP
        WHERE is_active = TRUE
          AND verticals_configured_at IS NULL
          AND EXISTS (SELECT 1 FROM club_teams t WHERE t.club_id = clubs.id);
        """
    )
    op.execute(
        """
        UPDATE clubs
        SET legacy_visibility_exempt = TRUE
        WHERE is_active = TRUE
          AND (
            NOT EXISTS (
                SELECT 1 FROM club_roles r
                WHERE r.club_id = clubs.id AND r.role = 'faculty_coordinator' AND r.removed_at IS NULL
            )
            OR NOT EXISTS (
                SELECT 1 FROM club_roles r
                WHERE r.club_id = clubs.id AND r.role = 'club_head' AND r.removed_at IS NULL
            )
            OR NOT EXISTS (
                SELECT 1 FROM club_teams t
                WHERE t.club_id = clubs.id
            )
          );
        """
    )

    op.add_column("fest_pass_purchases", sa.Column("qr_token", sa.String(length=256), nullable=True))
    op.add_column(
        "fest_pass_purchases",
        sa.Column("checked_in_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "fest_pass_purchases",
        sa.Column(
            "checked_in_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.add_column("fest_pass_purchases", sa.Column("failure_reason", sa.String(length=240), nullable=True))
    op.add_column("fest_pass_purchases", sa.Column("idempotency_key", sa.String(length=120), nullable=True))

    op.create_unique_constraint(
        "uq_fest_pass_purchases_qr_token",
        "fest_pass_purchases",
        ["qr_token"],
    )
    op.create_index(
        "uq_fest_pass_user_idem",
        "fest_pass_purchases",
        ["college_id", "user_id", "idempotency_key"],
        unique=True,
        postgresql_where=sa.text("idempotency_key IS NOT NULL"),
    )

    op.execute("ALTER TABLE fest_pass_purchases DROP CONSTRAINT IF EXISTS ck_fest_pass_purchases_status;")
    op.execute(
        """
        ALTER TABLE fest_pass_purchases
            ADD CONSTRAINT ck_fest_pass_purchases_status
            CHECK (
                status IN (
                    'pending_payment',
                    'confirmed',
                    'payment_failed',
                    'cancelled',
                    'refunded',
                    'expired'
                )
            );
        """
    )


def downgrade() -> None:
    op.execute("UPDATE fest_pass_purchases SET status = 'expired' WHERE status = 'payment_failed';")
    op.execute("ALTER TABLE fest_pass_purchases DROP CONSTRAINT IF EXISTS ck_fest_pass_purchases_status;")
    op.execute(
        """
        ALTER TABLE fest_pass_purchases
            ADD CONSTRAINT ck_fest_pass_purchases_status
            CHECK (status IN ('pending_payment', 'confirmed', 'cancelled', 'refunded', 'expired'));
        """
    )

    op.drop_index("uq_fest_pass_user_idem", table_name="fest_pass_purchases")
    op.drop_constraint("uq_fest_pass_purchases_qr_token", "fest_pass_purchases", type_="unique")
    op.drop_column("fest_pass_purchases", "idempotency_key")
    op.drop_column("fest_pass_purchases", "failure_reason")
    op.drop_column("fest_pass_purchases", "checked_in_by_user_id")
    op.drop_column("fest_pass_purchases", "checked_in_at")
    op.drop_column("fest_pass_purchases", "qr_token")
    op.drop_column("clubs", "verticals_configured_by_user_id")
    op.drop_column("clubs", "verticals_configured_at")
    op.drop_column("clubs", "legacy_visibility_exempt")
