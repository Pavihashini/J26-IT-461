"""Trains the dish sales model (Poisson Regression) and tests it in time order.

The model predicts the portions of five menu groups for one restaurant and day from the restaurant,
weekday, weather, holiday and time of year. It does not need the customer number.

Usage (from the backend folder, with the virtual environment active; needs openpyxl, see requirements-train.txt):
    python train_dish_model.py path/to/datasets.zip        # writes model/dishes/dish_model.json and dish_metrics.json

The daily sales in the dataset are estimates, not recorded sales. The results show how the methods
compare on this dataset; they do not prove real-world accuracy. The zip is only read.
"""

from __future__ import annotations

import io
import json
import sys
import zipfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import HistGradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import PoissonRegressor
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder

from app.ml import customer_model
from train_customer_model import WINDOWS

OUT = Path(__file__).resolve().parent / "model" / "dishes"
KEYS = ["restaurant_name", "menu_item"]
WORDS = ["restaurant_and_group", "day_of_week", "weather_simulated"]
NUMBERS = ["season_sin", "season_cos", "is_holiday"]
TREE_WORDS = [*KEYS, "day_of_week", "weather_simulated"]
TARGET, CUSTOMERS = "quantity_sold", "estimated_customers"
WARNING = "Daily figures are estimates, not recorded sales. These results do not prove real-world accuracy."


def read_book(content: bytes) -> pd.DataFrame:
    return pd.read_excel(io.BytesIO(content), sheet_name="Daily_Menu_Sales")


def load(zip_path: Path) -> pd.DataFrame:
    with zipfile.ZipFile(zip_path) as archive:
        books = [archive.read(name) for name in sorted(archive.namelist()) if name.lower().endswith(".xlsx")]
    with ProcessPoolExecutor() as pool:
        data = pd.concat(pool.map(read_book, books), ignore_index=True)
    data["date"] = pd.to_datetime(data["date"])
    data = data.sort_values([*KEYS, "date"]).reset_index(drop=True)
    if len(data) != 27375 or data[TARGET].isna().any() or data.duplicated([*KEYS, "date"]).any():
        raise SystemExit("STOP: the dataset is not the expected 15 restaurants x 5 menu groups x 365 days.")
    angle = 2 * np.pi * data["date"].dt.dayofyear / 365.25
    data["season_sin"], data["season_cos"] = np.sin(angle), np.cos(angle)
    data["is_holiday"] = data["public_holiday_or_festival_proxy"].astype(int)
    data["restaurant_and_group"] = data["restaurant_name"] + "|" + data["menu_item"]
    data["avg7"] = data.groupby(KEYS)[TARGET].transform(lambda s: s.shift(1).rolling(7, min_periods=1).mean())
    return data


def one_hot(words: list[str]) -> ColumnTransformer:
    return ColumnTransformer([("words", OneHotEncoder(), words), ("numbers", "passthrough", NUMBERS)])


def fit_model(train: pd.DataFrame) -> Pipeline:
    model = Pipeline([("features", one_hot(WORDS)), ("poisson", PoissonRegressor(alpha=1e-6, solver="newton-cholesky", max_iter=500))])
    return model.fit(train[WORDS + NUMBERS], train[TARGET])


def score(actual: np.ndarray, forecast) -> dict:
    forecast = np.asarray(forecast, dtype=float)
    error = actual - forecast
    return {
        "mae": round(float(np.abs(error).mean()), 2),
        "wape_percent": round(float(100 * np.abs(error).sum() / actual.sum()), 1),
        "r2": round(float(1 - (error**2).sum() / ((actual - actual.mean()) ** 2).sum()), 3),
    }


def per_customer(train: pd.DataFrame, test: pd.DataFrame) -> np.ndarray:
    """Average portions per customer x the customers predicted by the Ridge model."""
    def features(days):
        return customer_model.build_features(days["restaurant_name"], days["date"].dt.date, days["weather_simulated"], days["is_holiday"])

    seen, new = (part.drop_duplicates(["restaurant_name", "date"]).copy() for part in (train, test))
    new["customers"] = np.rint(customer_model.make_pipeline().fit(features(seen), seen[CUSTOMERS]).predict(features(new)))
    totals = train.groupby(KEYS)[[TARGET, CUSTOMERS]].sum()
    rate = test.join((totals[TARGET] / totals[CUSTOMERS]).rename("rate"), on=KEYS)["rate"].to_numpy()
    return rate * test[["restaurant_name", "date"]].merge(new[["restaurant_name", "date", "customers"]], how="left")["customers"].to_numpy()


def tree_forecasts(train: pd.DataFrame, test: pd.DataFrame) -> dict:
    def typed(part):
        return part[TREE_WORDS + NUMBERS].astype({name: "category" for name in TREE_WORDS})

    forest = Pipeline([("features", one_hot(TREE_WORDS)), ("forest", RandomForestRegressor(200, min_samples_leaf=3, n_jobs=-1, random_state=0))])
    boosting = HistGradientBoostingRegressor(loss="poisson", max_iter=300, learning_rate=0.05, categorical_features=TREE_WORDS, random_state=0)
    return {
        "Gradient Boosting": boosting.fit(typed(train), train[TARGET]).predict(typed(test)),
        "Random Forest": forest.fit(train[TREE_WORDS + NUMBERS], train[TARGET]).predict(test[TREE_WORDS + NUMBERS]),
    }


def spread(expected, noise: dict) -> np.ndarray:
    """Typical distance between forecast and sales: small numbers vary relatively more than large ones."""
    expected = np.asarray(expected, dtype=float)
    return np.sqrt(noise["per_portion"] * expected + noise["per_square"] * expected**2)


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    data = load(Path(sys.argv[1]))
    windows, tests = {}, {}
    for name, (train_until, start, end) in WINDOWS.items():
        train, test = data[data["date"] <= train_until], data[(data["date"] >= start) & (data["date"] <= end)]
        actual = test[TARGET].to_numpy(dtype=float)
        forecast = fit_model(train).predict(test[WORDS + NUMBERS])
        weekday = test.join(train.groupby([*KEYS, "day_of_week"])[TARGET].mean().rename("usual"), on=[*KEYS, "day_of_week"])["usual"]
        methods = {"Poisson Regression": forecast, "Customers x average per customer": per_customer(train, test), **tree_forecasts(train, test), "Average of the same weekday": weekday, "7-day average": test["avg7"]}
        windows[name] = {"from": start, "to": end, "methods": {method: score(actual, values) for method, values in methods.items()}}
        tests[name] = (test["menu_item"].to_numpy(), actual, forecast)
        print(name, json.dumps(windows[name]["methods"], indent=1), flush=True)

    # The range is set on windows B and C and checked on A, which it has not seen.
    actual, forecast = (np.concatenate([tests[name][index] for name in ("B", "C")]) for index in (1, 2))
    scaled = (actual - forecast) ** 2 / forecast  # = per_portion + per_square x forecast
    per_square, per_portion = np.polyfit(forecast, scaled, 1)
    noise = {"per_portion": round(max(0.0, float(per_portion)), 5), "per_square": round(max(0.0, float(per_square)), 6)}
    low, high = (round(float(q), 3) for q in np.quantile((actual - forecast) / spread(forecast, noise), [0.1, 0.9]))
    groups, actual, forecast = tests["A"]
    inside = (actual >= np.floor(forecast + low * spread(forecast, noise))) & (actual <= np.ceil(forecast + high * spread(forecast, noise)))
    checks = {"all": inside.mean(), "under_20_portions": inside[forecast < 20].mean(), "20_portions_or_more": inside[forecast >= 20].mean()}

    # The saved model learns from all days. Every effect is stored relative to an average day.
    model = fit_model(data)
    names = model.named_steps["features"].named_transformers_["words"].categories_
    weights = list(model.named_steps["poisson"].coef_)
    level = {word: {str(value): weights.pop(0) for value in values} for word, values in zip(WORDS, names)}
    season_sin, season_cos, holiday = weights
    mean = {word: float(data[word].map(level[word]).mean()) for word in WORDS[1:]}
    season_mean = float((season_sin * data["season_sin"] + season_cos * data["season_cos"]).mean())
    start = float(model.named_steps["poisson"].intercept_) + sum(mean.values()) + season_mean
    base: dict = {}
    for key, value in level["restaurant_and_group"].items():
        restaurant, group = key.split("|")
        base.setdefault(restaurant, {})[group] = round(float(np.exp(start + value)), 4)
    saved = {
        "model": "Poisson Regression",
        "formula": "portions = base x exp(weekday + weather + holiday + season_sin x sin(a) + season_cos x cos(a) - season_mean), a = 2 pi x day of year / 365.25",
        "base": base,
        "weekday": {k: round(float(v - mean["day_of_week"]), 6) for k, v in level["day_of_week"].items()},
        "weather": {k: round(float(v - mean["weather_simulated"]), 6) for k, v in level["weather_simulated"].items()},
        "holiday": round(float(holiday), 6),
        "season_sin": round(float(season_sin), 6),
        "season_cos": round(float(season_cos), 6),
        "season_mean": round(season_mean, 6),
        "range": {**noise, "low": low, "high": high},
    }
    by_hand = data["restaurant_name"].combine(data["menu_item"], lambda r, g: base[r][g]) * np.exp(
        data["day_of_week"].map(saved["weekday"]) + data["weather_simulated"].map(saved["weather"]) + saved["holiday"] * data["is_holiday"]
        + saved["season_sin"] * data["season_sin"] + saved["season_cos"] * data["season_cos"] - saved["season_mean"])
    if not np.allclose(by_hand, model.predict(data[WORDS + NUMBERS]), rtol=1e-4):
        raise SystemExit("STOP: the saved numbers do not give the same forecast as the trained model.")
    metrics = {
        "model": "Poisson Regression",
        "target": "portions sold per menu group and day",
        "rows": len(data),
        "testing_rows": len(actual),
        "first_date": str(data["date"].min().date()),
        "last_date": str(data["date"].max().date()),
        "windows": windows,
        "range": {"target_percent": 80, "test_coverage_percent": {k: round(float(100 * v), 1) for k, v in checks.items()}},
        "groups_test_a": {str(g): score(actual[groups == g], forecast[groups == g]) for g in sorted(set(groups))},
        "warning": WARNING,
    }
    OUT.mkdir(parents=True, exist_ok=True)
    for file, content in (("dish_model.json", saved), ("dish_metrics.json", metrics)):
        (OUT / file).write_text(json.dumps(content, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in saved.items() if k != "base"}, indent=1), metrics["range"], metrics["groups_test_a"])


if __name__ == "__main__":
    main()
