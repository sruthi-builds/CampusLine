"""Add explicit event-level QR scanner duty table and single active College Admin index.

Revision ID: 0016_event_scanners_single_admin
Revises: 0015_dm_activities_hierarchy
Create Date: 2026-12-28
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "0016_event_scanners_single_admin"
down_revision = "0015_dm_activities_hierarchy"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    op.create_table(
        "event_scanners",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "college_id",
            sa.Uuid(),
            sa.ForeignKey("colleges.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "event_id",
            sa.Uuid(),
            sa.ForeignKey("events.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "assigned_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_event_scanners_college_user",
        "event_scanners",
        ["college_id", "user_id"],
        unique=False,
    )
    op.create_index(
        "ix_event_scanners_event_id",
        "event_scanners",
        ["event_id"],
        unique=False,
    )
    op.create_index(
        "uq_event_scanners_active",
        "event_scanners",
        ["event_id", "user_id"],
        unique=True,
        postgresql_where=sa.text("revoked_at IS NULL"),
        sqlite_where=sa.text("revoked_at IS NULL"),
    )

    # Enforce strictly ONE active College Administrator per college at the database level.
    op.create_index(
        "uq_college_admin_single_active_per_college",
        "college_admin_appointments",
        ["college_id"],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
        sqlite_where=sa.text("status = 'active'"),
    )

    if is_pg:
        op.execute("ALTER TABLE event_scanners ENABLE ROW LEVEL SECURITY")
        op.execute("ALTER TABLE event_scanners FORCE ROW LEVEL SECURITY")
        op.execute(
            """
            CREATE POLICY event_scanners_college_isolation ON event_scanners
            USING (
                COALESCE(current_setting('app.is_system', true), 'false') = 'true'
                OR college_id = NULLIF(current_setting('app.current_college_id', true), '')::uuid
            )
            WITH CHECK (
                COALESCE(current_setting('app.is_system', true), 'false') = 'true'
                OR college_id = NULLIF(current_setting('app.current_college_id', true), '')::uuid
            )
            """
        )
        op.execute(
            """
            DO $$
            BEGIN
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'campusline_app') THEN
                    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE event_scanners TO campusline_app;
                END IF;
            END $$;
            """
        )


def downgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    op.drop_index("uq_college_admin_single_active_per_college", table_name="college_admin_appointments")
    if is_pg:
        op.execute("DROP POLICY IF EXISTS event_scanners_college_isolation ON event_scanners")
    op.drop_index("uq_event_scanners_active", table_name="event_scanners")
    op.drop_index("ix_event_scanners_event_id", table_name="event_scanners")
    op.drop_index("ix_event_scanners_college_user", table_name="event_scanners")
    op.drop_table("event_scanners")
