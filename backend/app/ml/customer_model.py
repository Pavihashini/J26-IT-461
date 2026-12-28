"""Suggests how many customers to expect, with a Ridge Regression trained on daily customer counts.

The feature code lives here once and is used by both the training script and the API.
It does not need the ingredient usage table.
"""

from __future__ import annotations

import json
import math
from datetime import date
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer, TransformedTargetRegressor
from sklearn.linear_model import Ridge
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder

MODEL_DIR = Path(__file__).resolve().parents[2] / "model" / "customers"
MODEL_PATH = MODEL_DIR / "customer_ridge.joblib"
METRICS_PATH = MODEL_DIR / "customer_metrics.json"
DATA_PATH = MODEL_DIR / "customers_daily.csv"

MODEL_NAME = "Ridge Regression"
WARNING = "Based on Kalpana's Hotel menu data. Daily figures are estimates, not recorded sales. Results do not prove real-world accuracy."

CATEGORY_COLUMNS = ["restaurant_name", "day_of_week", "weather"]
NUMBER_COLUMNS = ["season_sin", "season_cos", "is_holiday"]
FEATURE_COLUMNS = CATEGORY_COLUMNS + NUMBER_COLUMNS
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def build_features(restaurants, days, weathers, holidays) -> pd.DataFrame:
    """One row per (restaurant, date, weather, holiday). The arguments are equal-length sequences."""
    days = list(days)
    angle = [2 * math.pi * day.timetuple().tm_yday / 365.25 for day in days]
    return pd.DataFrame(
        {
            "restaurant_name": [str(name) for name in restaurants],
            "day_of_week": [WEEKDAYS[day.weekday()] for day in days],
            "weather": [str(value) for value in weathers],
            "season_sin": [math.sin(value) for value in angle],
            "season_cos": [math.cos(value) for value in angle],
            "is_holiday": [int(bool(value)) for value in holidays],
        },
        columns=FEATURE_COLUMNS,
    )


def make_pipeline() -> TransformedTargetRegressor:
    """Ridge on one-hot categories and the season, predicting log(customers)."""
    columns = ColumnTransformer(
        [
            ("categories", OneHotEncoder(handle_unknown="ignore"), CATEGORY_COLUMNS),
            ("numbers", "passthrough", NUMBER_COLUMNS),
        ]
    )
    return TransformedTargetRegressor(
        regressor=Pipeline([("features", columns), ("ridge", Ridge(alpha=1.0))]),
        func=np.log,
        inverse_func=np.exp,
    )


@lru_cache(maxsize=1)
def get_model():
    if not MODEL_PATH.exists():
        raise FileNotFoundError("The customer prediction model file is missing. Run backend/train_customer_model.py to create it.")
    import joblib

    return joblib.load(MODEL_PATH)


def reset_model_cache() -> None:
    get_model.cache_clear()


def average_error_percent() -> float | None:
    """Average percent error on the latest test window, from the saved training results."""
    try:
        metrics = json.loads(METRICS_PATH.read_text(encoding="utf-8"))
        return round(float(metrics["windows"]["A"]["ridge"]["mape_percent"]), 1)
    except (OSError, ValueError, KeyError, TypeError):
        return None


def predict_customers(restaurant: str, forecast_date: date, weather: str, is_holiday: bool) -> int:
    features = build_features([restaurant], [forecast_date], [weather], [is_holiday])
    value = float(get_model().predict(features)[0])
    return max(0, int(round(value)))
