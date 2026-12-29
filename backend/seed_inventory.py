"""Loads the Component 02 demo data (the values from frontend/src/data/mockData.js).

Usage, from the backend folder:

    python seed_inventory.py

Run "alembic upgrade head" first. The script does nothing if the restaurant already has
ingredients, so it can never overwrite or duplicate real data. Dates are relative to today.
"""

from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.inventory import Dish, Ingredient, InventoryBatch, RecipeIngredient, Restaurant, WasteRecord

RESTAURANT_NAME = "Green Room Bistro"

# (key, name, unit, unit cost LKR, stock, days to expiry, expected use per 7 days)
INGREDIENTS = [
    ('rice', 'Raw rice', 'kg', 260, 40, 120, 32),
    ('chicken', 'Chicken breast', 'kg', 1200, 18, 1, 14),
    ('tomatoes', 'Tomatoes', 'kg', 450, 12, 2, 8),
    ('vegetables', 'Mixed vegetables', 'kg', 520, 26, 5, 22),
    ('coconut-milk', 'Coconut milk', 'L', 500, 10, 4, 9),
    ('carrots', 'Carrots', 'kg', 400, 7, 9, 4),
    ('eggs', 'Eggs', 'unit', 70, 40, 3, 48),
    ('roti', 'Kottu roti', 'kg', 650, 10, 3, 12),
    ('spices', 'Curry spices', 'kg', 1850, 3, 180, 0.8),
    ('oil', 'Cooking oil', 'L', 780, 8, 70, 5),
    ('beef', 'Beef', 'kg', 2200, 12, 2, 11),
    ('mutton', 'Mutton', 'kg', 3400, 6, 2, 5),
    ('seafood', 'Mixed seafood', 'kg', 2600, 8, 1, 7),
    ('cheese', 'Cheese', 'kg', 2400, 5, 5, 4),
    ('basmati-rice', 'Basmati rice', 'kg', 620, 40, 120, 28),
    ('onions', 'Onions', 'kg', 280, 14, 10, 10),
    ('soy-sauce', 'Soy sauce', 'L', 850, 8, 90, 3),
    ('sausages', 'Sausages', 'unit', 120, 40, 4, 27),
    ('hot-dog-buns', 'Hot dog buns', 'unit', 80, 30, 2, 27),
    ('burger-buns', 'Burger buns', 'unit', 95, 80, 2, 72),
    ('sub-rolls', 'Sub rolls', 'unit', 110, 60, 2, 55),
    ('pickles', 'Pickles', 'kg', 900, 4, 30, 2),
    ('condiments', 'Mustard, ketchup & chilli', 'kg', 800, 6, 60, 3),
]

# (dish name, [(ingredient key, quantity per portion, unit), ...])
DISHES = [
    ('Chicken kottu', [('roti', 0.24, 'kg'), ('vegetables', 0.1, 'kg'), ('carrots', 0.03, 'kg'), ('onions', 0.025, 'kg'), ('oil', 0.01, 'L'), ('spices', 0.01, 'kg'), ('soy-sauce', 0.008, 'L'), ('chicken', 0.1, 'kg'), ('eggs', 1, 'unit')]),
    ('Beef kottu', [('roti', 0.24, 'kg'), ('vegetables', 0.1, 'kg'), ('carrots', 0.03, 'kg'), ('onions', 0.025, 'kg'), ('oil', 0.01, 'L'), ('spices', 0.01, 'kg'), ('soy-sauce', 0.008, 'L'), ('beef', 0.1, 'kg'), ('eggs', 1, 'unit')]),
    ('Egg kottu', [('roti', 0.24, 'kg'), ('vegetables', 0.1, 'kg'), ('carrots', 0.03, 'kg'), ('onions', 0.025, 'kg'), ('oil', 0.01, 'L'), ('spices', 0.01, 'kg'), ('soy-sauce', 0.008, 'L'), ('eggs', 2, 'unit')]),
    ('Cheese kottu', [('roti', 0.24, 'kg'), ('vegetables', 0.1, 'kg'), ('carrots', 0.03, 'kg'), ('onions', 0.025, 'kg'), ('oil', 0.01, 'L'), ('spices', 0.01, 'kg'), ('soy-sauce', 0.008, 'L'), ('cheese', 0.06, 'kg')]),
    ('Vegetable kottu', [('roti', 0.24, 'kg'), ('vegetables', 0.1, 'kg'), ('carrots', 0.03, 'kg'), ('onions', 0.025, 'kg'), ('oil', 0.01, 'L'), ('spices', 0.01, 'kg'), ('soy-sauce', 0.008, 'L'), ('vegetables', 0.05, 'kg')]),
    ('Chicken fried rice', [('rice', 0.2, 'kg'), ('vegetables', 0.06, 'kg'), ('carrots', 0.03, 'kg'), ('onions', 0.02, 'kg'), ('eggs', 1, 'unit'), ('oil', 0.012, 'L'), ('soy-sauce', 0.01, 'L'), ('spices', 0.006, 'kg'), ('chicken', 0.1, 'kg')]),
    ('Beef fried rice', [('rice', 0.2, 'kg'), ('vegetables', 0.06, 'kg'), ('carrots', 0.03, 'kg'), ('onions', 0.02, 'kg'), ('eggs', 1, 'unit'), ('oil', 0.012, 'L'), ('soy-sauce', 0.01, 'L'), ('spices', 0.006, 'kg'), ('beef', 0.1, 'kg')]),
    ('Seafood fried rice', [('rice', 0.2, 'kg'), ('vegetables', 0.06, 'kg'), ('carrots', 0.03, 'kg'), ('onions', 0.02, 'kg'), ('eggs', 1, 'unit'), ('oil', 0.012, 'L'), ('soy-sauce', 0.01, 'L'), ('spices', 0.006, 'kg'), ('seafood', 0.12, 'kg')]),
    ('Egg fried rice', [('rice', 0.2, 'kg'), ('vegetables', 0.06, 'kg'), ('carrots', 0.03, 'kg'), ('onions', 0.02, 'kg'), ('eggs', 1, 'unit'), ('oil', 0.012, 'L'), ('soy-sauce', 0.01, 'L'), ('spices', 0.006, 'kg'), ('eggs', 1, 'unit')]),
    ('Chicken biryani', [('basmati-rice', 0.18, 'kg'), ('onions', 0.04, 'kg'), ('spices', 0.012, 'kg'), ('oil', 0.012, 'L'), ('chicken', 0.14, 'kg')]),
    ('Mutton biryani', [('basmati-rice', 0.18, 'kg'), ('onions', 0.04, 'kg'), ('spices', 0.012, 'kg'), ('oil', 0.012, 'L'), ('mutton', 0.14, 'kg')]),
    ('Egg biryani', [('basmati-rice', 0.18, 'kg'), ('onions', 0.04, 'kg'), ('spices', 0.012, 'kg'), ('oil', 0.012, 'L'), ('eggs', 2, 'unit')]),
    ('Vegetable biryani', [('basmati-rice', 0.18, 'kg'), ('onions', 0.04, 'kg'), ('spices', 0.012, 'kg'), ('oil', 0.012, 'L'), ('vegetables', 0.14, 'kg')]),
    ('Hot dog', [('sausages', 1, 'unit'), ('hot-dog-buns', 1, 'unit'), ('cheese', 0.02, 'kg'), ('onions', 0.02, 'kg'), ('pickles', 0.015, 'kg'), ('condiments', 0.025, 'kg')]),
    ('Beef burger', [('beef', 0.12, 'kg'), ('burger-buns', 1, 'unit'), ('cheese', 0.025, 'kg'), ('tomatoes', 0.025, 'kg'), ('onions', 0.02, 'kg'), ('pickles', 0.015, 'kg'), ('condiments', 0.025, 'kg')]),
    ('Chicken burger', [('chicken', 0.12, 'kg'), ('burger-buns', 1, 'unit'), ('cheese', 0.025, 'kg'), ('tomatoes', 0.025, 'kg'), ('onions', 0.02, 'kg'), ('pickles', 0.015, 'kg'), ('condiments', 0.025, 'kg')]),
    ('Beef submarine', [('beef', 0.14, 'kg'), ('sub-rolls', 1, 'unit'), ('cheese', 0.025, 'kg'), ('tomatoes', 0.025, 'kg'), ('onions', 0.02, 'kg'), ('pickles', 0.015, 'kg'), ('condiments', 0.025, 'kg')]),
    ('Chicken submarine', [('chicken', 0.14, 'kg'), ('sub-rolls', 1, 'unit'), ('cheese', 0.025, 'kg'), ('tomatoes', 0.025, 'kg'), ('onions', 0.02, 'kg'), ('pickles', 0.015, 'kg'), ('condiments', 0.025, 'kg')]),
]

# (ingredient key, label in the demo, quantity, unit cost LKR, reason label, days ago)
WASTE = [
    ('chicken', 'Chicken breast', 4, 1200, 'Expired stock', 0),
    ('prepared-rice', 'Cooked rice portions', 8, 280, 'Excess preparation', 0),
    ('tomatoes', 'Tomatoes', 3, 450, 'Spoilage', 2),
    ('carrots', 'Carrots', 5, 320, 'Overstocking', 3),
    ('vegetables', 'Leafy greens', 2.5, 600, 'Spoilage', 5),
    ('chicken', 'Chicken breast', 2, 1200, 'Excess preparation', 8),
    ('coconut-milk', 'Coconut milk', 6, 500, 'Expired stock', 12),
    ('carrots', 'Carrots', 2, 400, 'Overstocking', 16),
    ('rice', 'Raw rice', 4, 260, 'Excess preparation', 22),
    ('chicken', 'Chicken pieces', 3, 1450, 'Spoilage', 28),
]

REASON_CODES = {
    "Expired stock": "expired_stock",
    "Spoilage": "spoilage",
    "Overstocking": "overstocking",
    "Excess preparation": "excess_preparation",
}


def seed(db: Session, today: date | None = None) -> str:
    """Adds the demo data and returns a short summary. Does nothing if ingredients already exist."""
    today = today or date.today()
    restaurant = db.scalars(select(Restaurant).where(Restaurant.name == RESTAURANT_NAME)).first()
    if restaurant is None:
        restaurant = db.scalars(select(Restaurant).order_by(Restaurant.id)).first()
    if restaurant is None:
        return "No restaurant found. Run 'alembic upgrade head' first. Nothing was changed."
    existing = db.scalar(select(func.count()).select_from(Ingredient).where(Ingredient.restaurant_id == restaurant.id))
    if existing:
        return f"{existing} ingredients already exist. Nothing was changed."

    ingredients: dict[str, Ingredient] = {}
    batches: dict[str, InventoryBatch] = {}
    for key, name, unit, cost, stock, expiry_days, weekly_use in INGREDIENTS:
        ingredient = Ingredient(
            restaurant_id=restaurant.id, name=name, standard_unit=unit,
            expected_weekly_usage=Decimal(str(weekly_use)), is_active=True,
        )
        db.add(ingredient)
        ingredients[key] = ingredient
    db.flush()

    for key, name, unit, cost, stock, expiry_days, weekly_use in INGREDIENTS:
        batch = InventoryBatch(
            restaurant_id=restaurant.id, ingredient_id=ingredients[key].id, batch_reference="DEMO-" + key,
            quantity_received=Decimal(str(stock)), quantity_remaining=Decimal(str(stock)), unit=unit,
            purchase_cost_per_unit=Decimal(str(cost)), received_date=today,
            expiry_date=today + timedelta(days=expiry_days),
        )
        db.add(batch)
        batches[key] = batch

    for dish_name, lines in DISHES:
        dish = Dish(restaurant_id=restaurant.id, name=dish_name, is_active=True)
        merged: dict[str, tuple[Decimal, str]] = {}
        for key, amount, unit in lines:  # an ingredient listed twice is added up
            quantity, _ = merged.get(key, (Decimal("0"), unit))
            merged[key] = (quantity + Decimal(str(amount)), unit)
        for key, (quantity, unit) in merged.items():
            dish.recipe.append(RecipeIngredient(ingredient_id=ingredients[key].id, quantity_per_portion=quantity, unit=unit))
        db.add(dish)

    skipped = 0
    for key, label, quantity, unit_cost, reason, days_ago in WASTE:
        ingredient = ingredients.get(key)
        if ingredient is None:  # e.g. cooked rice portions are not a stocked ingredient
            skipped += 1
            continue
        db.add(WasteRecord(
            restaurant_id=restaurant.id, ingredient_id=ingredient.id, quantity_wasted=Decimal(str(quantity)),
            unit=ingredient.standard_unit, purchase_cost_per_unit=Decimal(str(unit_cost)),
            waste_reason=REASON_CODES[reason], waste_date=today - timedelta(days=days_ago or 0),
            notes=None if label == ingredient.name else label,
        ))
    db.commit()
    note = f" ({skipped} demo waste record(s) for non-stocked items were left out.)" if skipped else ""
    return f"Added {len(INGREDIENTS)} ingredients, {len(DISHES)} dishes and {len(WASTE) - skipped} waste records.{note}"


if __name__ == "__main__":
    from app.db.session import SessionLocal

    with SessionLocal() as session:
        print(seed(session))
