"""Recommends the starting price of a surplus auction (Component 03).

Two gradient boosting models look at a listing before it opens. For each allowed starting price, one
gives the chance that the meal is sold and the other the winning bid if it is sold. The recommended
price is the one with the highest expected recovery (chance x winning bid), but only among prices that
lower the chance of selling by at most 3 points compared with 20%, because an unsold meal is wasted food.

There is no real bidding history yet. Every auction used for training was made by a computer
simulation (see train_price_model.py), so the results are not real-world accuracy.

The feature list lives here once and is used by both the training script and the API.
"""

from __future__ import annotations

import json
from datetime import datetime
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd

MODEL_DIR = Path(__file__).resolve().parents[2] / "model" / "pricing"
MODEL_PATH = MODEL_DIR / "price_model.joblib"
METRICS_PATH = MODEL_DIR / "price_metrics.json"
DATA_PATH = MODEL_DIR / "simulated_auctions.csv.gz"

MODEL_NAME = "Gradient Boosting"
DATA_NOTE = "Trained on simulated auctions, not real bids. The numbers are estimates and do not prove real-world accuracy."

CATEGORIES = ("Kottu", "Fried rice", "Biryani", "Burger", "Submarine", "Hot dog", "Other")
FEATURE_COLUMNS = [
    "start_share",
    "portions",
    "price_per_portion",
    "minutes_open",
    "minutes_to_collect",
    "opening_hour",
    "is_weekend",
    "recent_bidders",
    "recent_start_share",
    "recent_winning_share",
    *(f"category_{name.lower().replace(' ', '_')}" for name in CATEGORIES),
]

HISTORY_COLUMNS = ("recent_bidders", "recent_start_share", "recent_winning_share")

# Starting prices that are compared, as a share of the normal price. The auction rules allow 20% to just under 70%.
CANDIDATE_SHARES = tuple(round(0.20 + 0.05 * step, 2) for step in range(10))
MAX_CHANCE_DROP = 0.03

HISTORY_LISTINGS = 10  # the recent_ inputs are averages over this many finished auctions of the restaurant
MIN_HISTORY = 3  # with fewer than this they are left empty

# What the simulation covered. Outside it the answer is a guess, and the API says so.
TRAINED_RANGE = {
    "portions": (1, 20),
    "price_per_portion": (200, 3000),
    "minutes_open": (5, 360),
    "minutes_to_collect": (30, 360),
    "opening_hour": (8, 23.99),
}


def category_of(name: str) -> str:
    """The menu group, from the words in the dish name."""
    words = name.lower()
    for category in CATEGORIES[:-1]:
        if category.lower() in words:
            return category
    return "Other"


def listing_features(
    *, name: str, portions: int, price_per_portion: float, opens: datetime, closes: datetime, collect_by: datetime, history: dict | None
) -> dict:
    """Everything known before the auction opens, except the starting price. Times must be local."""
    category = category_of(name)
    history = history or {}
    return {
        "portions": portions,
        "price_per_portion": float(price_per_portion),
        "minutes_open": (closes - opens).total_seconds() / 60,
        "minutes_to_collect": (collect_by - closes).total_seconds() / 60,
        "opening_hour": opens.hour + opens.minute / 60,
        "is_weekend": int(opens.weekday() >= 5),
        **{key: float(history[key]) if history.get(key) is not None else np.nan for key in HISTORY_COLUMNS},
        **{f"category_{entry.lower().replace(' ', '_')}": int(entry == category) for entry in CATEGORIES},
    }


def outside_training(features: dict) -> list[str]:
    """The inputs the simulation never covered. Half a minute of slack, because the clock keeps running."""
    return [key for key, (low, high) in TRAINED_RANGE.items() if not low - 0.5 <= features[key] <= high + 0.5]


def score_prices(models: dict, listings: pd.DataFrame, shares=CANDIDATE_SHARES) -> tuple[np.ndarray, np.ndarray]:
    """Chance of a sale and winning share if sold: one row per listing, one column per starting price."""
    table = listings.loc[listings.index.repeat(len(shares))].copy()
    table["start_share"] = np.tile(shares, len(listings))
    table = table[FEATURE_COLUMNS]
    chance = models["sale"].predict_proba(table)[:, 1].reshape(len(listings), len(shares))
    winning = models["winning_share"].predict(table).reshape(len(listings), len(shares))
    return chance, np.maximum(winning, np.asarray(shares))  # nobody can win below the starting price


def choose(chance: np.ndarray, winning: np.ndarray, max_drop: float = MAX_CHANCE_DROP) -> np.ndarray:
    """The column of the recommended price for every row. Column 0 is the usual 20%."""
    allowed = chance >= chance[:, :1] - max_drop
    return np.where(allowed, chance * winning, -1.0).argmax(axis=1)


@lru_cache(maxsize=1)
def get_models():
    """The two fitted models and their saved test results, loaded once."""
    if not MODEL_PATH.exists() or not METRICS_PATH.exists():
        raise FileNotFoundError("The price model files are missing. Run backend/train_price_model.py to create them.")
    import joblib

    return joblib.load(MODEL_PATH), json.loads(METRICS_PATH.read_text(encoding="utf-8"))


def reset_model_cache() -> None:
    get_models.cache_clear()


def recommend(features: dict) -> dict:
    """Every candidate price with its estimates, and the position of the recommended one."""
    models, _ = get_models()
    chance, winning = score_prices(models, pd.DataFrame([features]))
    return {
        "best": int(choose(chance, winning)[0]),
        "options": [
            {"share": share, "sale_chance": float(chance[0, index]), "winning_share": float(winning[0, index])}
            for index, share in enumerate(CANDIDATE_SHARES)
        ],
        "outside_training": outside_training(features),
    }
