"""Component 03 tables: surplus_listings and surplus_bids.

It only creates two new tables. Nothing existing is altered or dropped, no rows are changed,
and it refuses to run if either table already exists.

Revision ID: 0002
Revises: 0001
"""

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

TABLES = ("surplus_listings", "surplus_bids")
NEEDED = ("users", "restaurants", "dishes")
BIG_ID = sa.BigInteger().with_variant(sa.Integer(), "sqlite")


def _time(name: str, **kwargs) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), **kwargs)


def upgrade() -> None:
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    clash = sorted(existing.intersection(TABLES))
    if clash:
        raise RuntimeError("Refusing to run: these tables already exist: " + ", ".join(clash) + ". Nothing was changed.")
    missing = sorted(set(NEEDED) - existing)
    if missing:
        raise RuntimeError(
            "Refusing to run: these tables are missing: " + ", ".join(missing)
            + ". Start the backend once so it creates the account tables, then try again. Nothing was changed."
        )

    op.create_table(
        "surplus_listings",
        sa.Column("id", BIG_ID, sa.Identity(), primary_key=True),
        sa.Column("restaurant_id", BIG_ID, sa.ForeignKey("restaurants.id"), nullable=False),
        sa.Column("dish_id", BIG_ID, sa.ForeignKey("dishes.id")),
        sa.Column("item_name", sa.String(200), nullable=False),
        sa.Column("source", sa.String(12), nullable=False),
        sa.Column("portions", sa.Integer(), nullable=False),
        sa.Column("reference_price", sa.Numeric(14, 2), nullable=False),
        sa.Column("starting_price", sa.Numeric(14, 2), nullable=False),
        sa.Column("maximum_price", sa.Numeric(14, 2), nullable=False),
        _time("opens_at", nullable=False),
        _time("closes_at", nullable=False),
        _time("collect_by", nullable=False),
        sa.Column("pickup_code", sa.String(12), nullable=False),
        sa.Column("stock_used", sa.JSON()),
        sa.Column("ingredient_cost", sa.Numeric(14, 2)),
        _time("won_at"),
        _time("cancelled_at"),
        sa.Column("cancel_reason", sa.String(200)),
        _time("collected_at"),
        sa.Column("created_by", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        _time("created_at", server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("portions > 0", name="ck_surplus_listings_portions"),
        sa.CheckConstraint("source IN ('leftover', 'at_risk')", name="ck_surplus_listings_source"),
        sa.CheckConstraint(
            "starting_price > 0 AND starting_price < maximum_price AND maximum_price < reference_price",
            name="ck_surplus_listings_prices",
        ),
        sa.CheckConstraint("opens_at < closes_at AND closes_at <= collect_by", name="ck_surplus_listings_times"),
    )
    op.create_index("ix_surplus_listings_restaurant_closes", "surplus_listings", ["restaurant_id", "closes_at"])

    op.create_table(
        "surplus_bids",
        sa.Column("id", BIG_ID, sa.Identity(), primary_key=True),
        sa.Column("listing_id", BIG_ID, sa.ForeignKey("surplus_listings.id"), nullable=False),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("amount", sa.Numeric(14, 2), nullable=False),
        _time("created_at", server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("amount > 0", name="ck_surplus_bids_amount"),
        sa.UniqueConstraint("listing_id", "amount", name="uq_surplus_bids_listing_amount"),
    )
    op.create_index("ix_surplus_bids_user_id", "surplus_bids", ["user_id"])


def downgrade() -> None:
    op.drop_table("surplus_bids")
    op.drop_table("surplus_listings")
