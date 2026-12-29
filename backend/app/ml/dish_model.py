"""Dish forecast: a Poisson Regression predicts the portions of five menu groups, a fixed table splits them into dishes.

Only the group forecast is machine learning. The split into single dishes, the biryani numbers and the
recipes are sample assumptions (see dish_shares.json); they are not predicted by the model. The daily
sales behind the model are estimates, not recorded sales.

group portions = base[restaurant][group] x exp(weekday + weather + holiday
                 + season_sin x sin(a) + season_cos x cos(a) - season_mean),  a = 2 pi x day of year / 365.25

The numbers are saved by train_dish_model.py in model/dishes/*.json; nothing is typed in here.
"""

from __future__ import annotations

import json
import logging
import math
from datetime import date
from functools import lru_cache
from pathlib import Path

DISH_DIR = Path(__file__).resolve().parents[2] / "model" / "dishes"
MODEL_PATH = DISH_DIR / "dish_model.json"
METRICS_PATH = DISH_DIR / "dish_metrics.json"
SHARES_PATH = DISH_DIR / "dish_shares.json"

# The kitchen prepares this much more than the exact forecast of a dish. Kept here, once.
SUGGESTED_BUFFER_PERCENT = 8

logger = logging.getLogger(__name__)

WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
NUMBER_KEYS = ["holiday", "season_sin", "season_cos", "season_mean"]


def _read(path: Path) -> dict:
    if not path.exists():
        raise FileNotFoundError(f"Dish forecast file not found: {path}")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ValueError(f"{path.name} could not be read.") from error
    if not isinstance(data, dict):
        raise ValueError(f"{path.name} is not valid.")
    return data


def _is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


@lru_cache(maxsize=1)
def get_model() -> dict:
    """The saved Poisson Regression, read once. FileNotFoundError when missing, ValueError when broken."""
    model = _read(MODEL_PATH)
    try:
        base, rng = model["base"], model["range"]
        if not base or not all(isinstance(groups, dict) and groups for groups in base.values()):
            raise ValueError("The dish model has no restaurants or groups.")
        names = {tuple(sorted(groups)) for groups in base.values()}
        if len(names) != 1:
            raise ValueError("Every restaurant needs the same menu groups.")
        if not all(_is_number(value) and value >= 0 for groups in base.values() for value in groups.values()):
            raise ValueError("The dish model has invalid base numbers.")
        if set(model["weekday"]) != set(WEEKDAYS) or not model["weather"]:
            raise ValueError("The dish model lacks weekday or weather effects.")
        effects = [*model["weekday"].values(), *model["weather"].values(), *(model[key] for key in NUMBER_KEYS)]
        spread = [rng["per_portion"], rng["per_square"], rng["low"], rng["high"]]
        if not all(_is_number(value) for value in [*effects, *spread]) or rng["per_portion"] < 0 or rng["per_square"] < 0 or rng["low"] > rng["high"]:
            raise ValueError("The dish model has invalid numbers.")
    except (KeyError, TypeError) as error:
        raise ValueError("The dish model file is incomplete.") from error
    return model


@lru_cache(maxsize=1)
def get_shares() -> dict:
    """How the groups are split into dishes (sample assumptions), read once."""
    shares = _read(SHARES_PATH)
    try:
        groups = set(next(iter(get_model()["base"].values())))
        dishes = shares["dishes"]
        for dish in dishes.values():
            if dish["group"] not in groups or not _is_number(dish["share"]) or dish["share"] < 0 or not isinstance(dish["in_data"], bool):
                raise ValueError("The dish shares file has an invalid dish.")
        if not dishes or not set(shares["not_split"]) <= groups:
            raise ValueError("The dish shares file does not match the model groups.")
    except (KeyError, TypeError, StopIteration) as error:
        raise ValueError("The dish shares file is incomplete.") from error
    return shares


def load() -> None:
    """Loads (and so checks) both files; the API calls this first."""
    get_model()
    get_shares()


def restaurants() -> list[str]:
    return sorted(get_model()["base"])


def weather_options() -> list[str]:
    return sorted(get_model()["weather"])


def metrics() -> dict | None:
    """Saved test results; None when the file is missing or unreadable (the page still works)."""
    try:
        return _read(METRICS_PATH)
    except (FileNotFoundError, ValueError):
        logger.warning("Could not read %s.", METRICS_PATH.name)
        return None


def note() -> str | None:
    note_text = get_shares().get("note")
    return note_text if isinstance(note_text, str) else None


def effects(day: date, weather: str, is_holiday: bool) -> dict[str, float]:
    """The factors that turn an average day into this day. 1.0 means no change."""
    model = get_model()
    angle = 2 * math.pi * day.timetuple().tm_yday / 365.25
    season = model["season_sin"] * math.sin(angle) + model["season_cos"] * math.cos(angle) - model["season_mean"]
    return {
        "weekday": math.exp(model["weekday"][WEEKDAYS[day.weekday()]]),
        "weather": math.exp(model["weather"][weather]),
        "holiday": math.exp(model["holiday"]) if is_holiday else 1.0,
        "season": math.exp(season),
    }


def group_forecast(restaurant: str, day: date, weather: str, is_holiday: bool) -> dict[str, float]:
    """Exact (not rounded) portions of every menu group."""
    factor = math.prod(effects(day, weather, is_holiday).values())
    return {group: base * factor for group, base in get_model()["base"][restaurant].items()}


def likely_range(forecast: float) -> tuple[int, int]:
    """Likely low and high portions: the forecast plus or minus its typical spread, which grows with the size."""
    rng = get_model()["range"]
    spread = math.sqrt(rng["per_portion"] * forecast + rng["per_square"] * forecast * forecast)
    return max(0, math.floor(forecast + rng["low"] * spread)), math.ceil(forecast + rng["high"] * spread)


def predicted(forecast: float) -> int:
    return math.floor(forecast + 0.5)


def _whole(exact: dict[str, float]) -> dict[str, int]:
    """Whole portions that add up to the rounded total: round every one down, then give the missing
    portions to the largest remainders (ties by id)."""
    total = predicted(sum(exact.values()))
    result = {key: math.floor(value) for key, value in exact.items()}
    order = sorted(exact, key=lambda key: (-(exact[key] - result[key]), key))
    for key in order[: max(0, total - sum(result.values()))]:
        result[key] += 1
    return result


def dish_forecast(groups: dict[str, float]) -> list[dict]:
    """Dishes with expected (whole) and suggested portions. Blocks add up to their group:
    the dishes that are in the sales data of each group, and the biryanis together."""
    dishes = get_shares()["dishes"]
    exact = {dish_id: groups[info["group"]] * info["share"] for dish_id, info in dishes.items()}
    blocks: dict[tuple[str, bool], list[str]] = {}
    for dish_id, info in dishes.items():
        blocks.setdefault((info["group"], info["in_data"]), []).append(dish_id)
    expected: dict[str, int] = {}
    for members in blocks.values():
        expected.update(_whole({dish_id: exact[dish_id] for dish_id in members}))
    factor = 1 + SUGGESTED_BUFFER_PERCENT / 100
    return [
        {
            "id": dish_id,
            "group": info["group"],
            "expected": expected[dish_id],
            "suggested": max(expected[dish_id], math.ceil(exact[dish_id] * factor - 1e-9)),
            "in_data": info["in_data"],
        }
        for dish_id, info in dishes.items()
    ]


def day_forecast(restaurant: str, day: date, weather: str, is_holiday: bool) -> dict:
    exact = group_forecast(restaurant, day, weather, is_holiday)
    not_split = set(get_shares()["not_split"])
    groups = []
    for name in sorted(exact):
        low, high = likely_range(exact[name])
        groups.append({"name": name, "predicted": predicted(exact[name]), "low": low, "high": high, "split": name not in not_split})
    return {
        "date": day,
        "weekday": WEEKDAYS[day.weekday()],
        "groups": groups,
        "dishes": dish_forecast(exact),
        "effects": {key: round(value, 4) for key, value in effects(day, weather, is_holiday).items()},
    }
