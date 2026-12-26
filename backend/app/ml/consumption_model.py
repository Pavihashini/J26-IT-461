"""Loads the ingredient consumption Random Forest and turns requests into predictions."""

from __future__ import annotations

import csv
import logging
import warnings
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Any

import pandas as pd

MODEL_PATH = (
    Path(__file__).resolve().parents[2]
    / "model"
    / "EXPIRY AWARE"
    / "ingredient_consumption_random_forest.joblib"
)
METRICS_PATH = MODEL_PATH.with_name("training_metrics.json")

# Typical daily use per restaurant and ingredient: the average daily use from the model's
# training period (before 16 August 2026), based on Kalpana's Hotel menu data. Daily figures
# are estimates, not recorded sales. The model leans on yesterday's use and the 7-day average,
# so when those are empty this table fills them instead of one median number for everybody.
# If the models are retrained on real records, rebuild this table from the same records.
TYPICAL_USE_PATH = Path(__file__).resolve().parents[2] / "model" / "consumption" / "typical_use.csv"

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

# The model was trained with one unit per ingredient; kg is the default.
INGREDIENT_UNITS = {
    "Bread": "loaf_450g",
    "Coconut": "piece",
    "Coconut milk": "litre",
    "Coconut oil": "litre",
    "Egg": "piece",
    "Fresh milk": "litre",
}

FEATURE_COLUMNS = [
    "restaurant_name",
    "district",
    "ingredient_name",
    "unit",
    "day_of_week",
    "weather_simulated",
    "estimated_customers",
    "is_weekend",
    "holiday_or_festival_proxy",
    "month",
    "day_of_month",
    "day_of_year",
    "previous_day_consumed_qty",
    "previous_7day_avg_consumed_qty",
]


@lru_cache(maxsize=1)
def get_model() -> Any:
    """Load the pipeline once; the file is large, so it is read lazily."""
    import joblib

    if not MODEL_PATH.exists():
        raise FileNotFoundError(f"Model file not found: {MODEL_PATH}")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        return joblib.load(MODEL_PATH)


@lru_cache(maxsize=1)
def typical_use_table() -> dict[tuple[str, str], float]:
    """(restaurant, ingredient) -> typical daily use; read once. Empty when the file cannot be read."""
    try:
        with TYPICAL_USE_PATH.open(encoding="utf-8-sig", newline="") as handle:
            return {
                (row["restaurant_name"], row["ingredient_name"]): float(row["typical_daily_qty"])
                for row in csv.DictReader(handle)
            }
    except (OSError, KeyError, ValueError) as error:
        logger.warning("Typical use table could not be read (%s); empty history uses the model's own fill.", error)
        return {}


@lru_cache(maxsize=None)
def _warn_missing_typical(restaurant: str, ingredient: str) -> None:
    logger.warning("No typical use for %s / %s; empty history uses the model's own fill.", restaurant, ingredient)


def typical_use(restaurant: str, ingredient: str) -> float | None:
    value = typical_use_table().get((restaurant, ingredient))
    if value is None and typical_use_table():
        _warn_missing_typical(restaurant, ingredient)
    return value


def ingredient_names() -> list[str]:
    encoder = get_model().named_steps["preprocessor"].named_transformers_["categorical"].named_steps["encoder"]
    return [str(name) for name in encoder.categories_[2]]


def unit_for(ingredient: str) -> str:
    return INGREDIENT_UNITS.get(ingredient, "kg")


def build_features(
    *,
    restaurant: str,
    forecast_date: date,
    customers: int,
    weather: str,
    is_holiday: bool,
    ingredients: list[str],
    previous_day: dict[str, float],
    avg_7day: dict[str, float],
) -> pd.DataFrame:
    is_weekend = forecast_date.weekday() >= 5

    def lag(typed: dict[str, float], name: str) -> float:
        # A typed number always wins, also 0. Otherwise the typical use of this restaurant and
        # ingredient. If that is missing too, NaN: the pipeline's median imputer fills it as before.
        if name in typed:
            return typed[name]
        typical = typical_use(restaurant, name)
        return float("nan") if typical is None else typical

    rows = [
        {
            "restaurant_name": restaurant,
            "district": RESTAURANT_DISTRICTS[restaurant],
            "ingredient_name": name,
            "unit": unit_for(name),
            "day_of_week": forecast_date.strftime("%A"),
            "weather_simulated": weather,
            "estimated_customers": customers,
            "is_weekend": int(is_weekend),
            "holiday_or_festival_proxy": int(is_holiday),
            "month": forecast_date.month,
            "day_of_month": forecast_date.day,
            "day_of_year": forecast_date.timetuple().tm_yday,
            "previous_day_consumed_qty": lag(previous_day, name),
            "previous_7day_avg_consumed_qty": lag(avg_7day, name),
        }
        for name in ingredients
    ]
    return pd.DataFrame(rows, columns=FEATURE_COLUMNS)


def predict_consumption(features: pd.DataFrame) -> list[float]:
    predictions = get_model().predict(features)
    return [max(0.0, float(value)) for value in predictions]
