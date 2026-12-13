"""departments: category tab, catalogue logos, popular-services index

- service_categories.tab: which screen tab a category (department) shows
  on: 'departments' (existing rows), 'rto_vahan' or 'rto_sarthi'.
- catalogue_images: the logo of a category or a service (a small,
  re-encoded thumbnail kept in the database).
- jobs(service_id, created_at) index: "most used first" counts each
  service's jobs of the last 90 days.

Revision ID: d1e2f3a4b5c7
Revises: c7d8e9f0a1b2
Create Date: 2026-12-13 10:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d1e2f3a4b5c7"
down_revision: Union[str, Sequence[str], None] = "c7d8e9f0a1b2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # The server default fills every existing row with 'departments'.
    op.add_column(
        "service_categories",
        sa.Column(
            "tab",
            sa.String(length=20),
            server_default="departments",
            nullable=False,
        ),
    )
    op.create_check_constraint(
        "ck_service_categories_tab",
        "service_categories",
        "tab IN ('departments', 'rto_vahan', 'rto_sarthi')",
    )

    op.create_table(
        "catalogue_images",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "category_id",
            sa.Integer(),
            sa.ForeignKey("service_categories.id", name="fk_catalogue_images_category"),
            nullable=True,
        ),
        sa.Column(
            "service_id",
            sa.Integer(),
            sa.ForeignKey("services.id", name="fk_catalogue_images_service"),
            nullable=True,
        ),
        sa.Column("content_type", sa.String(length=50), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("width", sa.Integer(), nullable=False),
        sa.Column("height", sa.Integer(), nullable=False),
        sa.Column(
            "uploaded_by",
            sa.Integer(),
            sa.ForeignKey("users.id", name="fk_catalogue_images_uploaded_by"),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.UniqueConstraint("category_id", name="uq_catalogue_images_category_id"),
        sa.UniqueConstraint("service_id", name="uq_catalogue_images_service_id"),
        sa.CheckConstraint(
            "(category_id IS NULL) <> (service_id IS NULL)",
            name="ck_catalogue_images_one_owner",
        ),
        sa.CheckConstraint(
            "octet_length(data) <= 2097152", name="ck_catalogue_images_size"
        ),
    )

    op.create_index(
        "ix_jobs_service_id_created_at", "jobs", ["service_id", "created_at"]
    )


def downgrade() -> None:
    """Uploaded logos are lost; categories on the Vehicles tab's panels lose
    their tab (they show on the Departments tab again after an upgrade)."""
    op.drop_index("ix_jobs_service_id_created_at", table_name="jobs")
    op.drop_table("catalogue_images")
    op.drop_constraint(
        "ck_service_categories_tab", "service_categories", type_="check"
    )
    op.drop_column("service_categories", "tab")
