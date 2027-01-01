"""Component 02: a stock batch may have no expiry date.

It only lets inventory_batches.expiry_date be empty. No row is changed and nothing is
dropped; every date already saved stays as it is.

Revision ID: 0003
Revises: 0002
"""

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("inventory_batches") as table:
        table.alter_column("expiry_date", existing_type=sa.Date(), nullable=True)


def downgrade() -> None:
    undated = op.get_bind().scalar(sa.text("SELECT count(*) FROM inventory_batches WHERE expiry_date IS NULL"))
    if undated:
        raise RuntimeError(f"Refusing to run: {undated} stock batches have no expiry date. Give them a date first. Nothing was changed.")
    with op.batch_alter_table("inventory_batches") as table:
        table.alter_column("expiry_date", existing_type=sa.Date(), nullable=False)
