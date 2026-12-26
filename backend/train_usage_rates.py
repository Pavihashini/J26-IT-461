"""Builds the per-customer ingredient forecast and tests it in time order.

forecast = (average use per customer of one ingredient at one restaurant) x (expected customers)

Usage (from the backend folder, with the virtual environment active; needs openpyxl, see requirements-train.txt):
    python train_usage_rates.py path/to/datasets.zip             # usage_rates.csv and usage_rate_metrics.json (about 1 minute)
    python train_usage_rates.py path/to/datasets.zip --compare   # also model_comparison.json (slow: trains Random Forests)

The daily figures in the dataset are estimates, not recorded sales. The results show how the methods
compare on this dataset; they do not prove real-world accuracy. The zip is only read.
"""

from __future__ import annotations

import argparse
import io
import json
import zipfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

from app.ml import customer_model
from train_customer_model import WINDOWS

OUT = Path(__file__).resolve().parent / "model" / "consumption"
KEYS = ["restaurant_name", "ingredient_name"]
TARGET, CUSTOMERS = "consumed_qty", "estimated_customers"
BUFFERS = [0, 5, 10, 15, 20]
WARNING = "Daily figures are estimates, not recorded sales. These results do not prove real-world accuracy."


def read_book(content: bytes) -> pd.DataFrame:
    return pd.read_excel(io.BytesIO(content), sheet_name="Daily_Ingredient_Usage")


def load(zip_path: Path) -> pd.DataFrame:
    with zipfile.ZipFile(zip_path) as archive:
        books = [archive.read(name) for name in sorted(archive.namelist()) if name.lower().endswith(".xlsx")]
    with ProcessPoolExecutor() as pool:
        data = pd.concat(pool.map(read_book, books), ignore_index=True)
    data["date"] = pd.to_datetime(data["date"])
    data = data.sort_values([*KEYS, "date"]).reset_index(drop=True)
    if len(data) != 175200 or data[TARGET].isna().any() or data.duplicated([*KEYS, "date"]).any():
        raise SystemExit("STOP: the dataset is not the expected 15 restaurants x 32 ingredients x 365 days.")
    use = data.groupby(KEYS)[TARGET]
    data["previous_day_consumed_qty"] = use.shift(1)
    data["previous_7day_avg_consumed_qty"] = use.transform(lambda s: s.shift(1).rolling(7, min_periods=1).mean())
    data["month"], data["day_of_month"], data["day_of_year"] = data["date"].dt.month, data["date"].dt.day, data["date"].dt.dayofyear
    return data


def rates_of(train: pd.DataFrame) -> pd.Series:
    """Total use divided by total customers, so busy days count for more than quiet ones."""
    totals = train.groupby(KEYS)[[TARGET, CUSTOMERS]].sum()
    return (totals[TARGET] / totals[CUSTOMERS]).rename("qty_per_customer")


def predicted_customers(train: pd.DataFrame, test: pd.DataFrame) -> np.ndarray:
    """Customers from a Ridge model that only saw the training days, as in the app."""
    def features(days):
        return customer_model.build_features(days["restaurant_name"], days["date"].dt.date, days["weather_simulated"], days["holiday_or_festival_proxy"])

    seen, new = (part.drop_duplicates(["restaurant_name", "date"]).copy() for part in (train, test))
    ridge = customer_model.make_pipeline().fit(features(seen), seen[CUSTOMERS])
    new["predicted"] = np.rint(ridge.predict(features(new)))
    return test[["restaurant_name", "date"]].merge(new[["restaurant_name", "date", "predicted"]], how="left")["predicted"].to_numpy()


def score(actual: np.ndarray, forecast: np.ndarray) -> dict:
    error = actual - forecast
    return {
        "mae": round(float(np.abs(error).mean()), 3),
        "wape_percent": round(float(100 * np.abs(error).sum() / actual.sum()), 1),
        "r2": round(float(1 - (error**2).sum() / ((actual - actual.mean()) ** 2).sum()), 3),
    }


def split(data: pd.DataFrame, name: str) -> tuple[pd.DataFrame, pd.DataFrame]:
    train_until, start, end = WINDOWS[name]
    return data[data["date"] <= train_until], data[(data["date"] >= start) & (data["date"] <= end)]


def build(data: pd.DataFrame) -> None:
    windows, ratios, latest = {}, [], None
    for name in WINDOWS:
        train, test = split(data, name)
        rate = test.join(rates_of(train), on=KEYS)["qty_per_customer"].to_numpy()
        actual, forecast = test[TARGET].to_numpy(), rate * predicted_customers(train, test)
        windows[name] = {"with_known_customers": score(actual, rate * test[CUSTOMERS].to_numpy()), "with_predicted_customers": score(actual, forecast)}
        if name == "A":
            latest = (actual, forecast)
        else:
            ratios.append(actual / forecast)
    # The range is set on windows B and C and checked on A, which it has not seen.
    low, high = (round(float(q), 3) for q in np.quantile(np.concatenate(ratios), [0.1, 0.9]))
    actual, forecast = latest
    buffers = []
    for percent in BUFFERS:
        prepared = forecast * (1 + percent / 100)
        buffers.append({
            "percent": percent,
            "short_percent": round(float(100 * (actual > prepared).mean()), 1),
            "left_over_percent": round(float(100 * np.maximum(prepared - actual, 0).sum() / actual.sum()), 1),
        })
    train, test = split(data, "A")
    units = train.groupby(KEYS)["unit"].first()
    OUT.mkdir(parents=True, exist_ok=True)
    table = rates_of(train).round(6).to_frame().join(units).reset_index()[[*KEYS, "unit", "qty_per_customer"]]
    table.to_csv(OUT / "usage_rates.csv", index=False, lineterminator="\n")
    metrics = {
        "model": "Per-customer use",
        "target": TARGET,
        "trained_until": WINDOWS["A"][0],
        "training_rows": len(train),
        "testing_rows": len(test),
        "windows": windows,
        "range": {"low": low, "high": high, "target_percent": 80, "test_coverage_percent": round(float(100 * ((actual >= forecast * low) & (actual <= forecast * high)).mean()), 1)},
        "buffers": buffers,
        "warning": WARNING,
    }
    (OUT / "usage_rate_metrics.json").write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(metrics, indent=2))


def compare(data: pd.DataFrame, trees: int) -> None:
    from sklearn.compose import ColumnTransformer
    from sklearn.ensemble import HistGradientBoostingRegressor, RandomForestRegressor
    from sklearn.impute import SimpleImputer
    from sklearn.pipeline import Pipeline
    from sklearn.preprocessing import OneHotEncoder

    words = ["restaurant_name", "district", "ingredient_name", "unit", "day_of_week", "weather_simulated"]
    numbers = [CUSTOMERS, "is_weekend", "holiday_or_festival_proxy", "month", "day_of_month", "day_of_year", "previous_day_consumed_qty", "previous_7day_avg_consumed_qty"]
    boost_words = ["restaurant_name", "ingredient_name", "day_of_week", "weather_simulated"]
    boost_numbers = [CUSTOMERS, "is_weekend", "holiday_or_festival_proxy", "month", "previous_day_consumed_qty", "previous_7day_avg_consumed_qty"]
    levels = {name: sorted(data[name].unique()) for name in boost_words}

    def coded(part):
        frame = part[boost_numbers].astype(float)
        for name in boost_words:
            frame[name] = pd.Categorical(part[name], categories=levels[name]).codes
        return frame

    result = {"note": "Average error (MAE) with the real customer number of each day. Lower is better.", "warning": WARNING, "windows": {}}
    for name in WINDOWS:
        train, test = split(data, name)
        actual = test[TARGET].to_numpy()
        rate = test.join(rates_of(train), on=KEYS)["qty_per_customer"].to_numpy()
        forest = Pipeline([
            ("features", ColumnTransformer([("words", OneHotEncoder(handle_unknown="ignore"), words), ("numbers", SimpleImputer(strategy="median"), numbers)])),
            ("forest", RandomForestRegressor(n_estimators=trees, min_samples_leaf=2, n_jobs=-1, random_state=42)),
        ]).fit(train[words + numbers], train[TARGET])
        boosting = HistGradientBoostingRegressor(max_iter=300, learning_rate=0.06, random_state=0, categorical_features=boost_words).fit(coded(train), train[TARGET])
        result["windows"][name] = {
            "from": WINDOWS[name][1],
            "to": WINDOWS[name][2],
            "Per-customer use": score(actual, rate * test[CUSTOMERS].to_numpy()),
            "Gradient Boosting": score(actual, boosting.predict(coded(test))),
            "Random Forest": score(actual, forest.predict(test[words + numbers])),
            "7-day average": score(actual, test["previous_7day_avg_consumed_qty"].to_numpy()),
        }
        print(name, json.dumps(result["windows"][name], indent=2), flush=True)
    (OUT / "model_comparison.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("zip_path", type=Path)
    parser.add_argument("--compare", action="store_true")
    parser.add_argument("--trees", type=int, default=100, help="trees in the Random Forest")
    options = parser.parse_args()
    dataset = load(options.zip_path)
    build(dataset)
    if options.compare:
        compare(dataset, options.trees)
