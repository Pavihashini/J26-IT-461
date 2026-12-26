"""Ingredient forecast from the average use per customer.

forecast = (average use per customer of one ingredient at one restaurant) x (expected customers)

This is a calculation, not a trained model. The table of averages is built by train_usage_rates.py
from the training period (before 16 August 2026). The daily figures behind it are estimates, not
recorded sales. If the table is rebuilt from real records, the test results in the JSON files change
with it. The expected customers come from the Ridge Regression in customer_model.py, or are typed.
"""

from __future__ import annotations

import csv
import json
import logging
from functools import lru_cache
from pathlib import Path

USAGE_DIR = Path(__file__).resolve().parents[2] / "model" / "consumption"
USAGE_RATES_PATH = USAGE_DIR / "usage_rates.csv"
METRICS_PATH = USAGE_DIR / "usage_rate_metrics.json"
COMPARISON_PATH = USAGE_DIR / "model_comparison.json"

logger = logging.getLogger(__name__)

WEATHER_OPTIONS = ["Sunny", "Cloudy", "Rainy"]

# Each restaurant in the training data sits in its own district.
RESTAURANT_DISTRICTS = {
    "Anuradhapura Rest House": "Anuradhapura",
    "Badulla Green Cafe": "Badulla",
    "Batticaloa Family Restaurant": "Batticaloa",
    "Colombo City Restaurant": "Colombo",
    "Galle Coast Kitchen": "Galle",
    "Hambantota Coastal Hotel": "Hambantota",
    "Jaffna Spice House": "Jaffna",
    "Kalpana's Hotel": "Kegalle",
    "Kandy Hill Foods": "Kandy",
    "Kurunegala Family Hotel": "Kurunegala",
    "Matara Southern Kitchen": "Matara",
    "Negombo Lagoon Restaurant": "Negombo",
    "Nuwara Eliya Hill Cafe": "Nuwara Eliya",
    "Ratnapura Food Corner": "Ratnapura",
    "Trincomalee Harbour Foods": "Trincomalee",
}


@lru_cache(maxsize=1)
def get_table() -> dict[tuple[str, str], tuple[str, float]]:
    """(restaurant, ingredient) -> (unit, average use per customer). Read once.

    Raises FileNotFoundError when the file is missing and ValueError when it is broken, so the
    API can answer 503 in both cases.
    """
    if not USAGE_RATES_PATH.exists():
        raise FileNotFoundError(f"Usage table not found: {USAGE_RATES_PATH}")
    try:
        with USAGE_RATES_PATH.open(encoding="utf-8-sig", newline="") as handle:
            table = {
                (row["restaurant_name"], row["ingredient_name"]): (row["unit"], float(row["qty_per_customer"]))
                for row in csv.DictReader(handle)
            }
    except (OSError, KeyError, TypeError, ValueError) as error:
        raise ValueError("The usage table could not be read.") from error
    if not table or any(not rate >= 0 for _, rate in table.values()):
        raise ValueError("The usage table is empty or has invalid amounts.")
    ingredients = {ingredient for _, ingredient in table}
    if any((restaurant, ingredient) not in table for restaurant in RESTAURANT_DISTRICTS for ingredient in ingredients):
        raise ValueError("The usage table does not cover every restaurant and ingredient.")
    return table


def ingredient_names() -> list[str]:
    return sorted({ingredient for _, ingredient in get_table()})


def unit_for(ingredient: str) -> str:
    for (_, name), (unit, _) in get_table().items():
        if name == ingredient:
            return unit
    return "kg"


def forecast_amounts(restaurant: str, customers: int, ingredients: list[str] | None = None) -> dict[str, float]:
    """Expected use per ingredient for one day: average use per customer x customers, never below 0.

    Date, weather and holidays change the amounts only through the customer number.
    """
    table = get_table()
    names = ingredient_names() if ingredients is None else ingredients
    return {name: max(0.0, table[(restaurant, name)][1] * customers) for name in names}


def _read_json(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        logger.warning("Could not read %s.", path.name)
        return None
    return data if isinstance(data, dict) else None


def usage_metrics() -> dict | None:
    """Saved test results of the per-customer method; None when the file is missing."""
    return _read_json(METRICS_PATH)


def comparison() -> dict | None:
    """Saved comparison with other methods; None when the file is missing."""
    return _read_json(COMPARISON_PATH)


def likely_range() -> tuple[float, float] | None:
    """Factors that turn a forecast into a likely low and high use (before any safety buffer)."""
    metrics = usage_metrics()
    try:
        low, high = float(metrics["range"]["low"]), float(metrics["range"]["high"])
    except (TypeError, KeyError, ValueError):
        return None
    return (low, high) if 0 <= low <= high else None
