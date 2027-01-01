"""Component 02 business rules: batch risk scoring, FEFO stock changes and the cost report.

Everything that changes stock runs inside the caller's transaction. Batch rows are
locked (SELECT ... FOR UPDATE on PostgreSQL) and used first-expiring batch first. Batches
without an expiry date come after all dated ones, oldest delivery first.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta
from decimal import ROUND_FLOOR, ROUND_HALF_UP, Decimal

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.models.inventory import Dish, Ingredient, InventoryBatch, RecipeIngredient, Restaurant, WasteRecord

ZERO = Decimal("0")
QUANT = Decimal("0.0001")

# ----------------------------------------------------------------- risk rules
HIGH_RISK_SCORE = 70
MEDIUM_RISK_SCORE = 40
UNUSED_SHARE_POINTS = Decimal("40")
WASTE_HISTORY_POINTS = Decimal("10")
WASTE_WINDOW_DAYS = 30
NEAR_TERM_DAYS = 7  # stock expiring within this many days counts towards value at risk
SLOW_MOVING_DAYS = 30  # usable stock for more days of normal use than this is slow-moving
UNDATED_POINTS = 5  # without a date the score gets the lowest expiry points, same as a far date

PERIOD_DAYS = {"day": 1, "week": 7, "month": 30}

REASON_LABELS = {
    "expired_stock": "Expired stock",
    "spoilage": "Spoilage",
    "overstocking": "Overstocking",
    "excess_preparation": "Excess preparation",
}

# unit -> (dimension, size relative to the dimension's base unit)
_UNIT_FACTORS = {
    "kg": ("mass", Decimal("1")),
    "g": ("mass", Decimal("0.001")),
    "L": ("volume", Decimal("1")),
    "mL": ("volume", Decimal("0.001")),
    "unit": ("count", Decimal("1")),
}


def quantize(value: Decimal | int | float | str) -> Decimal:
    return Decimal(value).quantize(QUANT, rounding=ROUND_HALF_UP)


def as_float(value: Decimal | int | float) -> float:
    return float(quantize(value))


def _round_points(value: Decimal) -> int:
    return int((value + Decimal("0.5")).to_integral_value(rounding=ROUND_FLOOR))


def expiry_points(days_left: int) -> int:
    """Points for how soon a batch expires: 55 (<=1 day), 45 (<=3), 30 (<=7), 15 (<=14), else 5."""
    if days_left <= 1:
        return 55
    if days_left <= 3:
        return 45
    if days_left <= 7:
        return 30
    if days_left <= 14:
        return 15
    return 5


def risk_level(score: int) -> str:
    return "High" if score >= HIGH_RISK_SCORE else "Medium" if score >= MEDIUM_RISK_SCORE else "Low"


def waste_history_points(waste_quantity: Decimal, weekly_usage: Decimal) -> Decimal:
    """Up to 10 points: waste in the last 30 days compared with 30 days of expected use."""
    if waste_quantity <= 0:
        return ZERO
    monthly_usage = weekly_usage * Decimal(WASTE_WINDOW_DAYS) / Decimal(7)
    if monthly_usage <= 0:
        return WASTE_HISTORY_POINTS
    return min(WASTE_HISTORY_POINTS, WASTE_HISTORY_POINTS * waste_quantity / monthly_usage)


def batch_risk_score(days_left: int, remaining: Decimal, unused: Decimal, waste_points: Decimal) -> int:
    """0-100 score for one batch. Expired stock is always 100."""
    if days_left < 0:
        return 100
    share = unused / remaining if remaining > 0 else ZERO
    total = Decimal(expiry_points(days_left)) + UNUSED_SHARE_POINTS * share + waste_points
    return min(100, _round_points(total))


def undated_risk_score(remaining: Decimal, excess: Decimal, waste_points: Decimal) -> int:
    """Score for a batch without an expiry date: the share beyond 30 days of use replaces the unused share.

    It is at most 55, so stock is never High only because nobody typed a date.
    """
    share = excess / remaining if remaining > 0 else ZERO
    return _round_points(Decimal(UNDATED_POINTS) + UNUSED_SHARE_POINTS * share + waste_points)


def use_order(batch: InventoryBatch) -> tuple:
    """First-expiring first; batches without a date last, oldest delivery first."""
    if batch.expiry_date is None:
        return (1, batch.received_date, batch.id)
    return (0, batch.expiry_date, batch.id)


# ----------------------------------------------------------------- units
def convert_quantity(value: Decimal, from_unit: str, to_unit: str) -> Decimal:
    """Convert between compatible units (g<->kg, mL<->L). Anything else is rejected."""
    if from_unit == to_unit:
        return value
    from_dimension, from_size = _UNIT_FACTORS[from_unit]
    to_dimension, to_size = _UNIT_FACTORS[to_unit]
    if from_dimension != to_dimension or from_dimension == "count":
        raise HTTPException(
            422, f"{from_unit} cannot be converted to {to_unit}."
        )
    return value * from_size / to_size


def _quantity_text(value: Decimal | float, unit: str) -> str:
    text = f"{Decimal(str(value)).normalize():f}"
    return f"{text} {unit}"


# ----------------------------------------------------------------- lookups
def get_restaurant(db: Session) -> Restaurant:
    restaurant = db.scalars(select(Restaurant).order_by(Restaurant.id)).first()
    if restaurant is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "No restaurant exists yet. Run 'alembic upgrade head' to create the inventory tables.",
        )
    return restaurant


def _get_ingredient(db: Session, restaurant: Restaurant, ingredient_id: int, *, lock: bool = False) -> Ingredient:
    statement = select(Ingredient).where(Ingredient.id == ingredient_id, Ingredient.restaurant_id == restaurant.id)
    if lock:
        statement = statement.with_for_update().execution_options(populate_existing=True)
    ingredient = db.scalars(statement).first()
    if ingredient is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Inventory item not found.")
    return ingredient


def _get_active_ingredient(db: Session, restaurant: Restaurant, ingredient_id: int) -> Ingredient:
    ingredient = _get_ingredient(db, restaurant, ingredient_id)
    if not ingredient.is_active:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Inventory item not found.")
    return ingredient


def _waste_totals(db: Session, restaurant_id: int, today: date) -> dict[int, Decimal]:
    since = today - timedelta(days=WASTE_WINDOW_DAYS - 1)
    rows = db.execute(
        select(WasteRecord.ingredient_id, func.sum(WasteRecord.quantity_wasted))
        .where(
            WasteRecord.restaurant_id == restaurant_id,
            WasteRecord.ingredient_id.is_not(None),
            WasteRecord.waste_date >= since,
        )
        .group_by(WasteRecord.ingredient_id)
    ).all()
    return {ingredient_id: Decimal(str(total)) for ingredient_id, total in rows}


# ----------------------------------------------------------------- risk view
def assess_ingredient(ingredient: Ingredient, waste_quantity: Decimal, today: date) -> dict:
    """Builds the item view with a risk score per batch. The item takes its riskiest batch's score."""
    weekly = Decimal(ingredient.expected_weekly_usage)
    daily = weekly / Decimal(7)
    waste_points = waste_history_points(waste_quantity, weekly)
    stocked = sorted(
        (batch for batch in ingredient.batches if Decimal(batch.quantity_remaining) > 0),
        key=use_order,
    )

    batches: list[dict] = []
    used_by_earlier = ZERO  # stock in earlier-expiring batches is used first (FEFO)
    for batch in stocked:
        remaining = Decimal(batch.quantity_remaining)
        cost = Decimal(batch.purchase_cost_per_unit)
        undated = batch.expiry_date is None
        days_left = None if undated else (batch.expiry_date - today).days
        expired = not undated and days_left < 0
        # Part of this batch that 30 days of normal use would not reach.
        excess = ZERO if expired else remaining - min(remaining, max(ZERO, daily * SLOW_MOVING_DAYS - used_by_earlier))
        if undated:
            # Unused-at-expiry needs a date, so it stays unknown and no value is counted as at risk.
            expected_use = unused = value_at_risk = ZERO
            score = undated_risk_score(remaining, excess, waste_points)
        else:
            expected_use = ZERO if expired else min(remaining, max(ZERO, daily * days_left - used_by_earlier))
            unused = remaining - expected_use
            score = batch_risk_score(days_left, remaining, unused, waste_points)
            value_at_risk = remaining * cost if expired else (unused * cost if days_left <= NEAR_TERM_DAYS else ZERO)
        if not expired:
            used_by_earlier += remaining
        batches.append(
            {
                "id": batch.id,
                "batch_reference": batch.batch_reference,
                "quantity_received": as_float(batch.quantity_received),
                "quantity_remaining": as_float(remaining),
                "unit": batch.unit,
                "purchase_cost_per_unit": as_float(cost),
                "received_date": batch.received_date,
                "expiry_date": batch.expiry_date,
                "days_to_expiry": days_left,
                "expired": expired,
                "expected_use_before_expiry": None if undated else as_float(expected_use),
                "unused_at_expiry": None if undated else as_float(unused),
                "risk_score": score,
                "risk_level": risk_level(score),
                "value_at_risk": as_float(value_at_risk),
                "_remaining": remaining,
                "_unused": unused,
                "_expected": expected_use,
                "_value": value_at_risk,
                "_cost": cost,
                "_undated": undated,
                "_excess": excess,
            }
        )

    dated = [b for b in batches if not b["_undated"]]
    stock = sum((b["_remaining"] for b in batches), ZERO)
    expected_total = sum((b["_expected"] for b in batches), ZERO)
    value_at_risk = sum((b["_value"] for b in batches), ZERO)
    at_risk_quantity = sum(
        (b["_remaining"] if b["expired"] else b["_unused"] for b in dated if b["expired"] or b["days_to_expiry"] <= NEAR_TERM_DAYS),
        ZERO,
    )
    unit_cost = sum((b["_remaining"] * b["_cost"] for b in batches), ZERO) / stock if stock > 0 else ZERO
    score = max((b["risk_score"] for b in batches), default=0)
    level = risk_level(score)
    earliest = dated[0] if dated else None
    live = [b for b in dated if not b["expired"]]
    earliest_live_days = live[0]["days_to_expiry"] if live else None

    usable = used_by_earlier
    undated_quantity = sum((b["_remaining"] for b in batches if b["_undated"]), ZERO)
    days_of_cover = usable / daily if daily > 0 else None
    excess_quantity = sum((b["_excess"] for b in batches), ZERO)
    excess_value = sum((b["_excess"] * b["_cost"] for b in batches), ZERO)
    slow_moving = quantize(excess_quantity) > 0

    flags: list[str] = []
    if any(b["expired"] for b in batches):
        flags.append("Expired stock")
    if earliest_live_days is not None and earliest_live_days <= 3:
        flags.append("Near expiry")
    unused_live = sum((b["_unused"] for b in live), ZERO)
    if live and earliest_live_days <= 14 and unused_live > expected_total * Decimal("0.25"):
        flags.append("overstock")
    if slow_moving:
        flags.append("Slow moving")
    if stock < weekly:
        flags.append("Understock")
    if not batches:
        flags = ["Out of stock"] + [flag for flag in flags if flag == "Understock"]
    status_text = " · ".join(flags) if flags else "In range"

    unit = ingredient.standard_unit
    factors: list[str] = []
    if not batches:
        factors.append("No stock is recorded for this item")
    else:
        if any(b["expired"] for b in batches):
            factors.append("Some stock is past its expiry date")
        if earliest_live_days is not None:
            factors.append(
                "Expiry is today" if earliest_live_days == 0
                else "Expiry is tomorrow" if earliest_live_days == 1
                else f"The first batch expires in {earliest_live_days} days"
            )
        if dated:
            factors.append(
                f"About {_quantity_text(as_float(at_risk_quantity), unit)} may remain unused at expiry"
                if at_risk_quantity > 0 else "Stock is within expected use before expiry"
            )
        if undated_quantity > 0:
            factors.append(f"{_quantity_text(as_float(undated_quantity), unit)} has no expiry date")
        if slow_moving:
            factors.append(
                f"{_quantity_text(as_float(excess_quantity), unit)} is more than {SLOW_MOVING_DAYS} days of normal use"
                if daily > 0 else "No normal use is recorded for this stock"
            )
        if waste_quantity > 0:
            factors.append(f"{_quantity_text(as_float(waste_quantity), unit)} wasted in the last {WASTE_WINDOW_DAYS} days")
        else:
            factors.append(f"No waste recorded in the last {WASTE_WINDOW_DAYS} days")
        if stock < weekly:
            factors.append("Expected weekly use exceeds the current stock")

    if level == "High":
        recommendation = "Use this stock first, review the next purchase, and prioritise dishes that use it."
    elif slow_moving and daily <= 0:
        recommendation = "Enter the expected 7-day use, or plan a dish that uses this stock. Do not order more for now."
    elif slow_moving:
        recommendation = f"Do not order more until the stock is below {SLOW_MOVING_DAYS} days of use, and plan dishes that use it."
    elif level == "Medium":
        recommendation = "Monitor daily usage and avoid increasing the next order."
    else:
        recommendation = "Maintain the current purchasing rhythm and rotate by delivery date."
    if any(b["expired"] for b in batches):
        recommendation = "Remove the expired stock and record it as waste, then use the remaining batches first."
    elif undated_quantity > 0:
        recommendation += " Check the stock without an expiry date by hand before using it."

    public_batches = [{k: v for k, v in b.items() if not k.startswith("_")} for b in batches]
    return {
        "id": ingredient.id,
        "name": ingredient.name,
        "unit": unit,
        "expected_weekly_usage": as_float(weekly),
        "stock": as_float(stock),
        "unit_cost": as_float(unit_cost),
        "earliest_expiry_date": earliest["expiry_date"] if earliest else None,
        "days_to_expiry": earliest["days_to_expiry"] if earliest else None,
        "expected_use_before_expiry": as_float(expected_total),
        "waste_last_30_days": as_float(waste_quantity),
        "risk_score": score,
        "risk_level": level,
        "status": status_text,
        "flags": flags,
        "factors": factors,
        "recommendation": recommendation,
        "at_risk_quantity": as_float(at_risk_quantity),
        "value_at_risk": as_float(value_at_risk),
        "undated_quantity": as_float(undated_quantity),
        "days_of_cover": as_float(days_of_cover) if days_of_cover is not None else None,
        "slow_moving": slow_moving,
        "slow_moving_quantity": as_float(excess_quantity),
        "slow_moving_value": as_float(excess_value),
        "batches": public_batches,
    }


def _active_ingredients(db: Session, restaurant: Restaurant) -> list[Ingredient]:
    return list(
        db.scalars(
            select(Ingredient)
            .where(Ingredient.restaurant_id == restaurant.id, Ingredient.is_active.is_(True))
            .options(selectinload(Ingredient.batches))
            .order_by(Ingredient.id)
            .execution_options(populate_existing=True)
        )
    )


def build_overview(db: Session, restaurant: Restaurant, today: date) -> dict:
    waste = _waste_totals(db, restaurant.id, today)
    items = [assess_ingredient(ingredient, waste.get(ingredient.id, ZERO), today) for ingredient in _active_ingredients(db, restaurant)]
    return {
        "as_of": today,
        "restaurant": {"id": restaurant.id, "name": restaurant.name, "currency_code": restaurant.currency_code},
        "summary": {
            "high_count": sum(1 for item in items if item["risk_level"] == "High"),
            "medium_count": sum(1 for item in items if item["risk_level"] == "Medium"),
            "low_count": sum(1 for item in items if item["risk_level"] == "Low"),
            "understock_count": sum(1 for item in items if "Understock" in item["flags"] or "Out of stock" in item["flags"]),
            "slow_moving_count": sum(1 for item in items if item["slow_moving"]),
            "value_at_risk": round(sum(item["value_at_risk"] for item in items), 4),
        },
        "items": items,
    }


def build_item(db: Session, restaurant: Restaurant, ingredient_id: int, today: date) -> dict:
    ingredient = _get_ingredient(db, restaurant, ingredient_id)
    db.refresh(ingredient, attribute_names=["batches"])
    waste = _waste_totals(db, restaurant.id, today).get(ingredient.id, ZERO)
    return assess_ingredient(ingredient, waste, today)


# ----------------------------------------------------------------- items and batches
def _check_name_free(db: Session, restaurant: Restaurant, name: str, *, except_id: int | None = None) -> None:
    clash = db.scalars(
        select(Ingredient).where(
            Ingredient.restaurant_id == restaurant.id,
            func.lower(Ingredient.name) == name.lower(),
            Ingredient.id != (except_id or 0),
        )
    ).first()
    if clash is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, f"An inventory item named '{clash.name}' already exists.")


def _new_batch(db: Session, restaurant: Restaurant, ingredient: Ingredient, delivery, today: date) -> InventoryBatch:
    unit = delivery.unit or ingredient.standard_unit
    factor = convert_quantity(Decimal("1"), unit, ingredient.standard_unit)
    quantity = quantize(Decimal(delivery.quantity) * factor)
    cost = quantize(Decimal(delivery.purchase_cost_per_unit) / factor)
    received = delivery.received_date or today
    if delivery.expiry_date is not None and delivery.expiry_date < received:
        raise HTTPException(422, "The expiry date cannot be before the received date.")
    if quantity <= 0:
        raise HTTPException(422, "The delivery quantity is too small.")
    batch = InventoryBatch(
        restaurant_id=restaurant.id,
        ingredient_id=ingredient.id,
        batch_reference=delivery.batch_reference or None,
        quantity_received=quantity,
        quantity_remaining=quantity,
        unit=ingredient.standard_unit,
        purchase_cost_per_unit=cost,
        received_date=received,
        expiry_date=delivery.expiry_date,
    )
    db.add(batch)
    return batch


def create_item(db: Session, restaurant: Restaurant, payload, today: date) -> int:
    existing = db.scalars(
        select(Ingredient).where(Ingredient.restaurant_id == restaurant.id, func.lower(Ingredient.name) == payload.name.lower())
    ).first()
    if existing is not None and existing.is_active:
        raise HTTPException(status.HTTP_409_CONFLICT, f"An inventory item named '{existing.name}' already exists.")
    if existing is not None:
        # A previously removed item comes back with its waste history; its old batches stay as they were.
        ingredient = existing
        ingredient.is_active = True
        ingredient.standard_unit = payload.unit if not ingredient.batches else ingredient.standard_unit
        ingredient.expected_weekly_usage = payload.expected_weekly_usage
    else:
        ingredient = Ingredient(
            restaurant_id=restaurant.id,
            name=payload.name,
            standard_unit=payload.unit,
            expected_weekly_usage=payload.expected_weekly_usage,
            is_active=True,
        )
        db.add(ingredient)
        db.flush()
    if payload.initial_delivery is not None:
        _new_batch(db, restaurant, ingredient, payload.initial_delivery, today)
    db.flush()
    return ingredient.id


def update_item(db: Session, restaurant: Restaurant, ingredient_id: int, payload) -> None:
    ingredient = _get_active_ingredient(db, restaurant, ingredient_id)
    if payload.name is not None and payload.name != ingredient.name:
        _check_name_free(db, restaurant, payload.name, except_id=ingredient.id)
        ingredient.name = payload.name
    if payload.unit is not None and payload.unit != ingredient.standard_unit:
        in_use = db.scalar(select(func.count()).select_from(InventoryBatch).where(InventoryBatch.ingredient_id == ingredient.id))
        recipes = db.scalar(select(func.count()).select_from(RecipeIngredient).where(RecipeIngredient.ingredient_id == ingredient.id))
        if in_use or recipes:
            raise HTTPException(
                status.HTTP_409_CONFLICT, "The unit cannot change once the item has stock batches or recipes."
            )
        ingredient.standard_unit = payload.unit
    if payload.expected_weekly_usage is not None:
        ingredient.expected_weekly_usage = payload.expected_weekly_usage


def hide_item(db: Session, restaurant: Restaurant, ingredient_id: int) -> None:
    ingredient = _get_active_ingredient(db, restaurant, ingredient_id)
    ingredient.is_active = False  # hidden, not deleted: waste history keeps pointing at it


def add_delivery(db: Session, restaurant: Restaurant, ingredient_id: int, payload, today: date) -> None:
    ingredient = _get_active_ingredient(db, restaurant, ingredient_id)
    _new_batch(db, restaurant, ingredient, payload, today)
    db.flush()


def update_batch(db: Session, restaurant: Restaurant, batch_id: int, payload, today: date) -> int:
    batch = db.scalars(
        select(InventoryBatch)
        .where(InventoryBatch.id == batch_id, InventoryBatch.restaurant_id == restaurant.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).first()
    if batch is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Stock batch not found.")
    if payload.quantity_remaining is not None:
        remaining = quantize(payload.quantity_remaining)
        if remaining > Decimal(batch.quantity_received):
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"Remaining stock cannot be more than the {_quantity_text(as_float(batch.quantity_received), batch.unit)} "
                "received. Add a delivery for new stock.",
            )
        batch.quantity_remaining = remaining
    if "expiry_date" in payload.model_fields_set:  # an explicit null removes the date
        if payload.expiry_date is not None and payload.expiry_date < batch.received_date:
            raise HTTPException(422, "The expiry date cannot be before the received date.")
        batch.expiry_date = payload.expiry_date
    if payload.purchase_cost_per_unit is not None:
        batch.purchase_cost_per_unit = quantize(payload.purchase_cost_per_unit)
    if payload.batch_reference is not None:
        batch.batch_reference = payload.batch_reference or None
    db.flush()
    return batch.ingredient_id


# ----------------------------------------------------------------- stock movements
def _lock_batches(db: Session, ingredient_id: int, today: date, *, include_expired: bool) -> list[InventoryBatch]:
    """Stocked batches in the order they are used, locked for the rest of the transaction."""
    statement = select(InventoryBatch).where(InventoryBatch.ingredient_id == ingredient_id, InventoryBatch.quantity_remaining > 0)
    if not include_expired:
        statement = statement.where(or_(InventoryBatch.expiry_date.is_(None), InventoryBatch.expiry_date >= today))
    statement = statement.order_by(InventoryBatch.expiry_date, InventoryBatch.id).with_for_update()
    return sorted(db.scalars(statement.execution_options(populate_existing=True)), key=use_order)


def _take_fifo(batches: list[InventoryBatch], quantity: Decimal) -> list[tuple[InventoryBatch, Decimal]]:
    """Deduct quantity from batches in order; the caller has already checked there is enough."""
    taken: list[tuple[InventoryBatch, Decimal]] = []
    left = quantity
    for batch in batches:
        if left <= 0:
            break
        take = min(Decimal(batch.quantity_remaining), left)
        batch.quantity_remaining = quantize(Decimal(batch.quantity_remaining) - take)
        taken.append((batch, take))
        left -= take
    return taken


def record_waste(db: Session, restaurant: Restaurant, payload, today: date) -> list[WasteRecord]:
    ingredient = _get_active_ingredient(db, restaurant, payload.ingredient_id)
    unit = payload.unit or ingredient.standard_unit
    quantity = quantize(convert_quantity(Decimal(payload.quantity), unit, ingredient.standard_unit))
    if quantity <= 0:
        raise HTTPException(422, "The wasted quantity is too small.")
    waste_date = payload.waste_date or today
    if waste_date > today:
        raise HTTPException(422, "The waste date cannot be in the future.")

    batches = _lock_batches(db, ingredient.id, today, include_expired=True)
    if payload.batch_id is not None:
        batches = [batch for batch in batches if batch.id == payload.batch_id]
        if not batches:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "That stock batch has no stock left for this item.")
    available = sum((Decimal(batch.quantity_remaining) for batch in batches), ZERO)
    if quantity > available:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Only {_quantity_text(as_float(available), ingredient.standard_unit)} of {ingredient.name} is in stock.",
        )

    records = []
    for batch, taken in _take_fifo(batches, quantity):
        record = WasteRecord(
            restaurant_id=restaurant.id,
            ingredient_id=ingredient.id,
            inventory_batch_id=batch.id,
            quantity_wasted=taken,
            unit=ingredient.standard_unit,
            purchase_cost_per_unit=batch.purchase_cost_per_unit,
            waste_reason=payload.reason,
            waste_date=waste_date,
            notes=payload.notes or None,
        )
        db.add(record)
        records.append(record)
    db.flush()
    return records


def update_waste(db: Session, restaurant: Restaurant, waste_id: int, payload, today: date) -> WasteRecord:
    record = db.scalars(
        select(WasteRecord)
        .where(WasteRecord.id == waste_id, WasteRecord.restaurant_id == restaurant.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).first()
    if record is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Waste record not found.")

    if payload.quantity is not None:
        new_quantity = quantize(payload.quantity)
        delta = new_quantity - Decimal(record.quantity_wasted)
        if delta != 0 and record.inventory_batch_id is not None:
            batch = db.scalars(
                select(InventoryBatch)
                .where(InventoryBatch.id == record.inventory_batch_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            ).first()
            if batch is not None:
                remaining = Decimal(batch.quantity_remaining) - delta
                if remaining < 0:
                    raise HTTPException(
                        status.HTTP_409_CONFLICT,
                        f"The batch only has {_quantity_text(as_float(batch.quantity_remaining), batch.unit)} left to take.",
                    )
                if remaining > Decimal(batch.quantity_received):
                    raise HTTPException(status.HTTP_409_CONFLICT, "That would put more stock back than the batch received.")
                batch.quantity_remaining = quantize(remaining)
        record.quantity_wasted = new_quantity
    if payload.reason is not None:
        record.waste_reason = payload.reason
    if payload.waste_date is not None:
        if payload.waste_date > today:
            raise HTTPException(422, "The waste date cannot be in the future.")
        record.waste_date = payload.waste_date
    if payload.purchase_cost_per_unit is not None:
        record.purchase_cost_per_unit = quantize(payload.purchase_cost_per_unit)
    if payload.notes is not None:
        record.notes = payload.notes or None
    db.flush()
    return record


def waste_view(record: WasteRecord, ingredient_names: dict[int, str]) -> dict:
    quantity = Decimal(record.quantity_wasted)
    cost = Decimal(record.purchase_cost_per_unit)
    return {
        "id": record.id,
        "ingredient_id": record.ingredient_id,
        "ingredient_name": ingredient_names.get(record.ingredient_id, "Unknown item") if record.ingredient_id else "Unlinked item",
        "inventory_batch_id": record.inventory_batch_id,
        "quantity": as_float(quantity),
        "unit": record.unit,
        "purchase_cost_per_unit": as_float(cost),
        "reason": record.waste_reason,
        "waste_date": record.waste_date,
        "notes": record.notes,
        "loss": as_float(quantity * cost),
    }


def _ingredient_names(db: Session, restaurant_id: int) -> dict[int, str]:
    return dict(db.execute(select(Ingredient.id, Ingredient.name).where(Ingredient.restaurant_id == restaurant_id)).all())


def waste_views(db: Session, restaurant: Restaurant, records: list[WasteRecord]) -> list[dict]:
    names = _ingredient_names(db, restaurant.id)
    return [waste_view(record, names) for record in records]


def list_waste(db: Session, restaurant: Restaurant, since: date | None = None, until: date | None = None) -> list[WasteRecord]:
    statement = select(WasteRecord).where(WasteRecord.restaurant_id == restaurant.id)
    if since is not None:
        statement = statement.where(WasteRecord.waste_date >= since)
    if until is not None:
        statement = statement.where(WasteRecord.waste_date <= until)
    return list(db.scalars(statement.order_by(WasteRecord.waste_date.desc(), WasteRecord.id.desc())))


# ----------------------------------------------------------------- dishes and cooking
def list_dishes(db: Session, restaurant: Restaurant) -> list[dict]:
    dishes = db.scalars(
        select(Dish)
        .where(Dish.restaurant_id == restaurant.id, Dish.is_active.is_(True))
        .options(selectinload(Dish.recipe).selectinload(RecipeIngredient.ingredient))
        .order_by(Dish.id)
    )
    return [
        {
            "id": dish.id,
            "name": dish.name,
            "recipe": [
                {
                    "ingredient_id": line.ingredient_id,
                    "ingredient_name": line.ingredient.name,
                    "quantity_per_portion": as_float(line.quantity_per_portion),
                    "unit": line.unit,
                    "ingredient_unit": line.ingredient.standard_unit,
                    "ingredient_active": line.ingredient.is_active,
                }
                for line in dish.recipe
            ],
        }
        for dish in dishes
    ]


def cook_dish(db: Session, restaurant: Restaurant, dish_id: int, payload, today: date) -> dict:
    """Deducts a dish's ingredients from unexpired stock, or changes nothing if any ingredient is short."""
    dish = db.scalars(
        select(Dish)
        .where(Dish.id == dish_id, Dish.restaurant_id == restaurant.id, Dish.is_active.is_(True))
        .options(selectinload(Dish.recipe).selectinload(RecipeIngredient.ingredient))
    ).first()
    if dish is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Dish not found.")
    if not dish.recipe:
        raise HTTPException(status.HTTP_409_CONFLICT, f"{dish.name} has no recipe lines to deduct.")

    portions = Decimal(payload.portions)
    overrides = {line.ingredient_id: Decimal(line.quantity) for line in (payload.quantities or [])}
    recipe_ids = {line.ingredient_id for line in dish.recipe}
    unknown = set(overrides) - recipe_ids
    if unknown:
        raise HTTPException(422, "A quantity was given for an ingredient that is not in the recipe.")

    needs: dict[int, tuple[Ingredient, Decimal]] = {}
    for line in dish.recipe:
        ingredient = line.ingredient
        if not ingredient.is_active:
            raise HTTPException(status.HTTP_409_CONFLICT, f"{ingredient.name} was removed from the inventory list. Add it again to cook {dish.name}.")
        if line.ingredient_id in overrides:
            needed = overrides[line.ingredient_id]
        else:
            needed = convert_quantity(Decimal(line.quantity_per_portion) * portions, line.unit, ingredient.standard_unit)
        needs[line.ingredient_id] = (ingredient, quantize(needed))

    # Lock in a fixed order (by ingredient id) so two cooks at once cannot deadlock.
    locked: dict[int, list[InventoryBatch]] = {}
    shortages: list[str] = []
    for ingredient_id in sorted(needs):
        ingredient, needed = needs[ingredient_id]
        locked[ingredient_id] = _lock_batches(db, ingredient_id, today, include_expired=False)
        available = sum((Decimal(batch.quantity_remaining) for batch in locked[ingredient_id]), ZERO)
        if needed > available:
            shortages.append(
                f"{ingredient.name} (needs {_quantity_text(as_float(needed), ingredient.standard_unit)}, "
                f"{_quantity_text(as_float(available), ingredient.standard_unit)} unexpired in stock)"
            )
    if shortages:
        raise HTTPException(status.HTTP_409_CONFLICT, "Not enough unexpired stock for " + "; ".join(shortages) + ". Nothing was deducted.")

    usage = []
    for ingredient_id in sorted(needs):
        ingredient, needed = needs[ingredient_id]
        before = sum((Decimal(batch.quantity_remaining) for batch in locked[ingredient_id]), ZERO)
        if needed > 0:
            _take_fifo(locked[ingredient_id], needed)
        usage.append(
            {
                "ingredient_id": ingredient_id,
                "ingredient_name": ingredient.name,
                "used": as_float(needed),
                "unit": ingredient.standard_unit,
                "stock_before": as_float(before),
                "stock_after": as_float(before - needed),
            }
        )
    db.flush()
    return {"dish_id": dish.id, "dish_name": dish.name, "portions": as_float(portions), "usage": usage}


# ----------------------------------------------------------------- cost and savings report
def period_range(period: str, today: date) -> tuple[date, date]:
    return today - timedelta(days=PERIOD_DAYS[period] - 1), today


def build_cost_savings_report(db: Session, restaurant: Restaurant, period: str, reduction_percent: Decimal, today: date) -> dict:
    start, end = period_range(period, today)
    records = list_waste(db, restaurant, start, end)
    views = waste_views(db, restaurant, records)
    total = sum((Decimal(str(view["loss"])) for view in views), ZERO)

    by_reason: dict[str, Decimal] = defaultdict(lambda: ZERO)
    by_ingredient: dict[tuple[int | None, str], list] = {}
    by_day: dict[date, Decimal] = defaultdict(lambda: ZERO)
    loss_by_ingredient: dict[int, Decimal] = defaultdict(lambda: ZERO)
    for view in views:
        loss = Decimal(str(view["loss"]))
        by_reason[view["reason"]] += loss
        key = (view["ingredient_id"], view["ingredient_name"])
        entry = by_ingredient.setdefault(key, [ZERO, 0])
        entry[0] += loss
        entry[1] += 1
        by_day[view["waste_date"]] += loss
        if view["ingredient_id"] is not None:
            loss_by_ingredient[view["ingredient_id"]] += loss

    overview = build_overview(db, restaurant, today)
    at_risk_rows = sorted(
        (
            {
                "ingredient_id": item["id"],
                "name": item["name"],
                "unit": item["unit"],
                "risk_level": item["risk_level"],
                "at_risk_quantity": item["at_risk_quantity"],
                "days_to_expiry": item["days_to_expiry"],
                "value_at_risk": item["value_at_risk"],
            }
            for item in overview["items"]
            if item["value_at_risk"] > 0
        ),
        key=lambda row: row["value_at_risk"],
        reverse=True,
    )
    priorities = []
    for item in overview["items"]:
        recorded = loss_by_ingredient.get(item["id"], ZERO)
        exposure = Decimal(str(item["value_at_risk"]))
        if recorded + exposure > 0:
            priorities.append((recorded + exposure, item, recorded, exposure))
    priorities.sort(key=lambda entry: entry[0], reverse=True)

    return {
        "period": period,
        "from_date": start,
        "to_date": end,
        "currency_code": restaurant.currency_code,
        "recorded_waste_cost": as_float(total),
        "record_count": len(views),
        "quantity_wasted": as_float(sum((Decimal(str(view["quantity"])) for view in views), ZERO)),
        "average_record_cost": as_float(total / len(views)) if views else 0.0,
        "reduction_percent": float(reduction_percent),
        "potential_savings": as_float(total * reduction_percent / Decimal(100)),
        "inventory_value_at_risk": overview["summary"]["value_at_risk"],
        "by_reason": [
            {"reason": reason, "cost": as_float(cost), "share_percent": as_float(cost / total * 100) if total else 0.0}
            for reason, cost in sorted(by_reason.items(), key=lambda pair: pair[1], reverse=True)
        ],
        "by_ingredient": [
            {"ingredient_id": key[0], "name": key[1], "cost": as_float(value[0]), "records": value[1]}
            for key, value in sorted(by_ingredient.items(), key=lambda pair: pair[1][0], reverse=True)
        ],
        "trend": [{"date": day, "cost": as_float(cost)} for day, cost in sorted(by_day.items())],
        "value_at_risk_items": at_risk_rows,
        "priorities": [
            {
                "ingredient_id": item["id"],
                "name": item["name"],
                "recorded_loss": as_float(recorded),
                "value_at_risk": as_float(exposure),
                "recommendation": item["recommendation"],
            }
            for _, item, recorded, exposure in priorities[:4]
        ],
        "records": views,
    }
