"""Component 02 tables: restaurants, dishes, ingredients, recipes, stock batches and waste.

The layout follows docs/database-design.md. These tables are created by Alembic
(migration 0001), not by Base.metadata.create_all at startup.
"""

from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Identity,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base

# BIGINT identity keys on PostgreSQL; SQLite (used by the tests) only auto-numbers INTEGER keys.
BigIntPK = BigInteger().with_variant(Integer, "sqlite")

UNITS = ("kg", "g", "L", "mL", "unit")
WASTE_REASONS = ("expired_stock", "spoilage", "overstocking", "excess_preparation")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _timestamp(**kwargs):
    return mapped_column(DateTime(timezone=True), server_default=func.now(), default=_now, **kwargs)


class Restaurant(Base):
    __tablename__ = "restaurants"
    __table_args__ = (
        CheckConstraint("length(trim(name)) > 0", name="ck_restaurants_name_not_blank"),
        CheckConstraint("currency_code = upper(currency_code) AND length(currency_code) = 3", name="ck_restaurants_currency"),
    )

    id: Mapped[int] = mapped_column(BigIntPK, Identity(), primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    currency_code: Mapped[str] = mapped_column(String(3), server_default="LKR", default="LKR")
    created_at: Mapped[datetime] = _timestamp()
    updated_at: Mapped[datetime] = _timestamp(onupdate=_now)


class Dish(Base):
    __tablename__ = "dishes"
    __table_args__ = (UniqueConstraint("restaurant_id", "name", name="uq_dishes_restaurant_name"),)

    id: Mapped[int] = mapped_column(BigIntPK, Identity(), primary_key=True)
    restaurant_id: Mapped[int] = mapped_column(ForeignKey("restaurants.id"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=true(), default=True)
    created_at: Mapped[datetime] = _timestamp()
    updated_at: Mapped[datetime] = _timestamp(onupdate=_now)

    recipe: Mapped[list["RecipeIngredient"]] = relationship(
        back_populates="dish", order_by="RecipeIngredient.id", cascade="all, delete-orphan"
    )


class Ingredient(Base):
    __tablename__ = "ingredients"
    __table_args__ = (
        UniqueConstraint("restaurant_id", "name", name="uq_ingredients_restaurant_name"),
        CheckConstraint("standard_unit IN ('kg', 'g', 'L', 'mL', 'unit')", name="ck_ingredients_unit"),
        CheckConstraint("expected_weekly_usage >= 0", name="ck_ingredients_weekly_usage"),
    )

    id: Mapped[int] = mapped_column(BigIntPK, Identity(), primary_key=True)
    restaurant_id: Mapped[int] = mapped_column(ForeignKey("restaurants.id"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    standard_unit: Mapped[str] = mapped_column(String(16))
    # Expected use per 7 days, in the standard unit; drives the unused-stock share of the risk score.
    expected_weekly_usage: Mapped[Decimal] = mapped_column(Numeric(14, 4), server_default="0", default=Decimal("0"))
    # Removed items are hidden, not deleted, so waste history stays intact.
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=true(), default=True)
    created_at: Mapped[datetime] = _timestamp()
    updated_at: Mapped[datetime] = _timestamp(onupdate=_now)

    batches: Mapped[list["InventoryBatch"]] = relationship(
        back_populates="ingredient", order_by="InventoryBatch.expiry_date, InventoryBatch.id"
    )


class RecipeIngredient(Base):
    __tablename__ = "recipe_ingredients"
    __table_args__ = (
        UniqueConstraint("dish_id", "ingredient_id", name="uq_recipe_dish_ingredient"),
        CheckConstraint("quantity_per_portion > 0", name="ck_recipe_quantity_positive"),
        CheckConstraint("unit IN ('kg', 'g', 'L', 'mL', 'unit')", name="ck_recipe_unit"),
    )

    id: Mapped[int] = mapped_column(BigIntPK, Identity(), primary_key=True)
    dish_id: Mapped[int] = mapped_column(ForeignKey("dishes.id", ondelete="CASCADE"), index=True)
    ingredient_id: Mapped[int] = mapped_column(ForeignKey("ingredients.id"), index=True)
    quantity_per_portion: Mapped[Decimal] = mapped_column(Numeric(14, 4))
    unit: Mapped[str] = mapped_column(String(16))

    dish: Mapped[Dish] = relationship(back_populates="recipe")
    ingredient: Mapped[Ingredient] = relationship()


class InventoryBatch(Base):
    __tablename__ = "inventory_batches"
    __table_args__ = (
        CheckConstraint("quantity_received > 0", name="ck_batches_received_positive"),
        CheckConstraint("quantity_remaining >= 0 AND quantity_remaining <= quantity_received", name="ck_batches_remaining_range"),
        CheckConstraint("purchase_cost_per_unit >= 0", name="ck_batches_cost_non_negative"),
        CheckConstraint("expiry_date >= received_date", name="ck_batches_expiry_after_receipt"),
        CheckConstraint("unit IN ('kg', 'g', 'L', 'mL', 'unit')", name="ck_batches_unit"),
    )

    id: Mapped[int] = mapped_column(BigIntPK, Identity(), primary_key=True)
    restaurant_id: Mapped[int] = mapped_column(ForeignKey("restaurants.id"), index=True)
    ingredient_id: Mapped[int] = mapped_column(ForeignKey("ingredients.id"), index=True)
    batch_reference: Mapped[str | None] = mapped_column(String(120))
    quantity_received: Mapped[Decimal] = mapped_column(Numeric(14, 4))
    quantity_remaining: Mapped[Decimal] = mapped_column(Numeric(14, 4))
    unit: Mapped[str] = mapped_column(String(16))
    purchase_cost_per_unit: Mapped[Decimal] = mapped_column(Numeric(14, 4))
    received_date: Mapped[date] = mapped_column(Date)
    # Empty when the package has no date (salt, rice, loose goods).
    expiry_date: Mapped[date | None] = mapped_column(Date, index=True)
    created_at: Mapped[datetime] = _timestamp()
    updated_at: Mapped[datetime] = _timestamp(onupdate=_now)

    ingredient: Mapped[Ingredient] = relationship(back_populates="batches")


class WasteRecord(Base):
    __tablename__ = "waste_records"
    __table_args__ = (
        CheckConstraint("quantity_wasted > 0", name="ck_waste_quantity_positive"),
        CheckConstraint("purchase_cost_per_unit >= 0", name="ck_waste_cost_non_negative"),
        CheckConstraint(
            "waste_reason IN ('expired_stock', 'spoilage', 'overstocking', 'excess_preparation')",
            name="ck_waste_reason",
        ),
        CheckConstraint("unit IN ('kg', 'g', 'L', 'mL', 'unit')", name="ck_waste_unit"),
    )

    id: Mapped[int] = mapped_column(BigIntPK, Identity(), primary_key=True)
    restaurant_id: Mapped[int] = mapped_column(ForeignKey("restaurants.id"), index=True)
    ingredient_id: Mapped[int | None] = mapped_column(ForeignKey("ingredients.id"), index=True)
    inventory_batch_id: Mapped[int | None] = mapped_column(ForeignKey("inventory_batches.id"), index=True)
    quantity_wasted: Mapped[Decimal] = mapped_column(Numeric(14, 4))
    unit: Mapped[str] = mapped_column(String(16))
    purchase_cost_per_unit: Mapped[Decimal] = mapped_column(Numeric(14, 4))
    waste_reason: Mapped[str] = mapped_column(String(30))
    waste_date: Mapped[date] = mapped_column(Date, index=True)
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _timestamp()

    ingredient: Mapped[Ingredient | None] = relationship()
