"""Component 02 inventory tables and the Green Room Bistro restaurant.

Creates restaurants, dishes, ingredients, recipe_ingredients, inventory_batches and
waste_records. It only creates tables: nothing existing is altered or dropped, and it
refuses to run if any of these tables already exists.

Revision ID: 0001
Revises:
"""

import sqlalchemy as sa
from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

TABLES = ("restaurants", "dishes", "ingredients", "recipe_ingredients", "inventory_batches", "waste_records")
UNIT_LIST = "('kg', 'g', 'L', 'mL', 'unit')"

BIG_ID = sa.BigInteger().with_variant(sa.Integer(), "sqlite")


def _id() -> sa.Column:
    return sa.Column("id", BIG_ID, sa.Identity(), primary_key=True)


def _timestamps(*, updated: bool = True) -> list[sa.Column]:
    columns = [sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)]
    if updated:
        columns.append(sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False))
    return columns


def upgrade() -> None:
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    clash = sorted(existing.intersection(TABLES))
    if clash:
        raise RuntimeError(
            "Refusing to run: these tables already exist: " + ", ".join(clash) + ". Nothing was changed."
        )

    restaurants = op.create_table(
        "restaurants",
        _id(),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("currency_code", sa.String(3), server_default="LKR", nullable=False),
        *_timestamps(),
        sa.CheckConstraint("length(trim(name)) > 0", name="ck_restaurants_name_not_blank"),
        sa.CheckConstraint("currency_code = upper(currency_code) AND length(currency_code) = 3", name="ck_restaurants_currency"),
    )

    op.create_table(
        "dishes",
        _id(),
        sa.Column("restaurant_id", BIG_ID, sa.ForeignKey("restaurants.id"), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
        *_timestamps(),
        sa.UniqueConstraint("restaurant_id", "name", name="uq_dishes_restaurant_name"),
    )
    op.create_index("ix_dishes_restaurant_id", "dishes", ["restaurant_id"])

    op.create_table(
        "ingredients",
        _id(),
        sa.Column("restaurant_id", BIG_ID, sa.ForeignKey("restaurants.id"), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("standard_unit", sa.String(16), nullable=False),
        sa.Column("expected_weekly_usage", sa.Numeric(14, 4), server_default="0", nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
        *_timestamps(),
        sa.UniqueConstraint("restaurant_id", "name", name="uq_ingredients_restaurant_name"),
        sa.CheckConstraint(f"standard_unit IN {UNIT_LIST}", name="ck_ingredients_unit"),
        sa.CheckConstraint("expected_weekly_usage >= 0", name="ck_ingredients_weekly_usage"),
    )
    op.create_index("ix_ingredients_restaurant_id", "ingredients", ["restaurant_id"])

    op.create_table(
        "recipe_ingredients",
        _id(),
        sa.Column("dish_id", BIG_ID, sa.ForeignKey("dishes.id", ondelete="CASCADE"), nullable=False),
        sa.Column("ingredient_id", BIG_ID, sa.ForeignKey("ingredients.id"), nullable=False),
        sa.Column("quantity_per_portion", sa.Numeric(14, 4), nullable=False),
        sa.Column("unit", sa.String(16), nullable=False),
        sa.UniqueConstraint("dish_id", "ingredient_id", name="uq_recipe_dish_ingredient"),
        sa.CheckConstraint("quantity_per_portion > 0", name="ck_recipe_quantity_positive"),
        sa.CheckConstraint(f"unit IN {UNIT_LIST}", name="ck_recipe_unit"),
    )
    op.create_index("ix_recipe_ingredients_dish_id", "recipe_ingredients", ["dish_id"])
    op.create_index("ix_recipe_ingredients_ingredient_id", "recipe_ingredients", ["ingredient_id"])

    op.create_table(
        "inventory_batches",
        _id(),
        sa.Column("restaurant_id", BIG_ID, sa.ForeignKey("restaurants.id"), nullable=False),
        sa.Column("ingredient_id", BIG_ID, sa.ForeignKey("ingredients.id"), nullable=False),
        sa.Column("batch_reference", sa.String(120)),
        sa.Column("quantity_received", sa.Numeric(14, 4), nullable=False),
        sa.Column("quantity_remaining", sa.Numeric(14, 4), nullable=False),
        sa.Column("unit", sa.String(16), nullable=False),
        sa.Column("purchase_cost_per_unit", sa.Numeric(14, 4), nullable=False),
        sa.Column("received_date", sa.Date(), nullable=False),
        sa.Column("expiry_date", sa.Date(), nullable=False),
        *_timestamps(),
        sa.CheckConstraint("quantity_received > 0", name="ck_batches_received_positive"),
        sa.CheckConstraint("quantity_remaining >= 0 AND quantity_remaining <= quantity_received", name="ck_batches_remaining_range"),
        sa.CheckConstraint("purchase_cost_per_unit >= 0", name="ck_batches_cost_non_negative"),
        sa.CheckConstraint("expiry_date >= received_date", name="ck_batches_expiry_after_receipt"),
        sa.CheckConstraint(f"unit IN {UNIT_LIST}", name="ck_batches_unit"),
    )
    op.create_index("ix_inventory_batches_restaurant_id", "inventory_batches", ["restaurant_id"])
    op.create_index("ix_inventory_batches_ingredient_id", "inventory_batches", ["ingredient_id"])
    op.create_index("ix_inventory_batches_expiry_date", "inventory_batches", ["expiry_date"])

    op.create_table(
        "waste_records",
        _id(),
        sa.Column("restaurant_id", BIG_ID, sa.ForeignKey("restaurants.id"), nullable=False),
        sa.Column("ingredient_id", BIG_ID, sa.ForeignKey("ingredients.id")),
        sa.Column("inventory_batch_id", BIG_ID, sa.ForeignKey("inventory_batches.id")),
        sa.Column("quantity_wasted", sa.Numeric(14, 4), nullable=False),
        sa.Column("unit", sa.String(16), nullable=False),
        sa.Column("purchase_cost_per_unit", sa.Numeric(14, 4), nullable=False),
        sa.Column("waste_reason", sa.String(30), nullable=False),
        sa.Column("waste_date", sa.Date(), nullable=False),
        sa.Column("notes", sa.Text()),
        *_timestamps(updated=False),
        sa.CheckConstraint("quantity_wasted > 0", name="ck_waste_quantity_positive"),
        sa.CheckConstraint("purchase_cost_per_unit >= 0", name="ck_waste_cost_non_negative"),
        sa.CheckConstraint(
            "waste_reason IN ('expired_stock', 'spoilage', 'overstocking', 'excess_preparation')", name="ck_waste_reason"
        ),
        sa.CheckConstraint(f"unit IN {UNIT_LIST}", name="ck_waste_unit"),
    )
    op.create_index("ix_waste_records_restaurant_id", "waste_records", ["restaurant_id"])
    op.create_index("ix_waste_records_ingredient_id", "waste_records", ["ingredient_id"])
    op.create_index("ix_waste_records_inventory_batch_id", "waste_records", ["inventory_batch_id"])
    op.create_index("ix_waste_records_waste_date", "waste_records", ["waste_date"])

    op.bulk_insert(restaurants, [{"name": "Green Room Bistro", "currency_code": "LKR"}])


def downgrade() -> None:
    for table in reversed(TABLES):
        op.drop_table(table)
