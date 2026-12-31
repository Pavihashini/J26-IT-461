"""Estimates the chance that a stock batch will be partly wasted, with a Random Forest classifier.

Every delivery, expiry date and waste outcome used for training was made by a computer program
with fixed rules. None was recorded in a restaurant. The model learns that program's rules, so
its test score is not real-world accuracy.

The feature list lives here once and is used by both the training script and the API.
"""

from __future__ import annotations

import json
from datetime import date, timedelta
from functools import lru_cache
from pathlib import Path

import pandas as pd

MODEL_DIR = Path(__file__).resolve().parents[2] / "model" / "waste_risk"
MODEL_PATH = MODEL_DIR / "waste_risk_rf.joblib"
METRICS_PATH = MODEL_DIR / "waste_risk_metrics.json"
DATA_PATH = MODEL_DIR / "waste_risk_training.csv.gz"

MODEL_NAME = "Random Forest"
DATA_NOTE = (
    "Based on Kalpana's Hotel menu data. Deliveries, expiry dates and waste were made by a computer program, "
    "not recorded. Results do not prove real-world accuracy."
)

FEATURE_COLUMNS = [
    "days_to_expiry",
    "batch_age_days",
    "remaining_share",
    "days_of_cover",
    "cover_ahead_days",
    "projected_unused_share",
    "recent_waste_share",
    "weekend_days_left",
]

MAX_DAYS_TO_EXPIRY = 7  # the model was trained only on batches that expire within this many days
WASTE_WINDOW_DAYS = 30


def _weekend_days(first: date, last: date) -> int:
    """Saturdays and Sundays from first to last, both included."""
    return sum(1 for offset in range((last - first).days + 1) if (first + timedelta(days=offset)).weekday() >= 5)


def build_features(item: dict, today: date) -> list[dict]:
    """One row per batch of an item made by build_overview, in the order the batches already have.

    Each row has batch_id, ingredient_id, reason and features. A batch that cannot be scored has
    a reason and features None.
    """
    daily = float(item["expected_weekly_usage"]) / 7
    rows = []
    ahead = 0.0  # unexpired stock in earlier batches, which is used first
    for batch in item["batches"]:
        remaining = float(batch["quantity_remaining"])
        days_left = (batch["expiry_date"] - today).days
        reason = None
        if remaining <= 0:
            reason = "no stock"
        elif days_left < 0:
            reason = "expired"
        elif days_left > MAX_DAYS_TO_EXPIRY:
            reason = "more than 7 days left"
        elif daily <= 0:
            reason = "no expected use"

        features = None
        if reason is None:
            features = {
                "days_to_expiry": days_left,
                "batch_age_days": (today - batch["received_date"]).days,
                "remaining_share": remaining / float(batch["quantity_received"]),
                "days_of_cover": remaining / daily,
                "cover_ahead_days": ahead / daily,
                "projected_unused_share": float(batch["unused_at_expiry"]) / remaining,
                "recent_waste_share": min(1.0, float(item["waste_last_30_days"]) / (daily * WASTE_WINDOW_DAYS)),
                "weekend_days_left": _weekend_days(today, batch["expiry_date"]),
            }
        rows.append({"batch_id": batch["id"], "ingredient_id": item["id"], "reason": reason, "features": features})
        if days_left >= 0:
            ahead += max(0.0, remaining)
    return rows


@lru_cache(maxsize=1)
def get_model():
    """The fitted model and its saved test results, loaded once."""
    if not MODEL_PATH.exists() or not METRICS_PATH.exists():
        raise FileNotFoundError("The waste model files are missing. Run backend/train_waste_model.py to create them.")
    import joblib

    return joblib.load(MODEL_PATH), json.loads(METRICS_PATH.read_text(encoding="utf-8"))


def reset_model_cache() -> None:
    get_model.cache_clear()


def assess(items: list[dict], today: date) -> dict:
    """The chance of waste for every batch of the given items."""
    model, metrics = get_model()
    rows = [row for item in items for row in build_features(item, today)]
    scored = [row for row in rows if row["features"] is not None]
    chances: dict[int, float] = {}
    if scored:
        table = pd.DataFrame([row["features"] for row in scored], columns=FEATURE_COLUMNS)
        chances = {row["batch_id"]: float(chance) for row, chance in zip(scored, model.predict_proba(table)[:, 1])}

    limit = float(metrics["alert_limit"])
    forest = metrics["results"]["random_forest"]
    return {
        "model": metrics["model"],
        "alert_limit": limit,
        "average_precision": forest["average_precision"],
        "precision": forest["precision"],
        "recall": forest["recall"],
        "rule_score_average_precision": metrics["results"]["rule_score_best_limit"]["average_precision"],
        "data_note": metrics["data_note"],
        "batches": [
            {
                "batch_id": row["batch_id"],
                "ingredient_id": row["ingredient_id"],
                "probability": chances.get(row["batch_id"]),
                "alert": row["batch_id"] in chances and chances[row["batch_id"]] >= limit,
                "reason": row["reason"],
            }
            for row in rows
        ],
    }
