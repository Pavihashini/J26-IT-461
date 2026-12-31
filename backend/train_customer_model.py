"""Trains the expected-customers model (Ridge Regression) and tests it in time order.

Usage (from the backend folder, with the virtual environment active):
    python train_customer_model.py                         # train from model/customers/customers_daily.csv
    python train_customer_model.py path/to/datasets.zip    # rebuild the CSV from the 15 Excel files first
                                                           # (needs openpyxl: pip install -r requirements-train.txt)

The zip is only read, never copied into the project.
"""

from __future__ import annotations

import io
import json
import sys
import zipfile
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import RandomForestRegressor
from sklearn.metrics import mean_absolute_error, r2_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder

from app.ml import customer_model as cm

SHEET = "Daily_Ingredient_Usage"
COLUMNS = ["date", "restaurant_name", "estimated_customers", "weather_simulated", "holiday_or_festival_proxy"]
EXPECTED = {"rows": 5475, "restaurants": 15, "first": "2025-10-20", "last": "2026-10-19"}

# Three test windows of 65 days. Each model only sees days before its window.
WINDOWS = {
    "A": ("2026-08-15", "2026-08-16", "2026-10-19"),
    "B": ("2026-06-11", "2026-06-12", "2026-08-15"),
    "C": ("2026-04-07", "2026-04-08", "2026-06-11"),
}


def fail(message: str) -> None:
    raise SystemExit(f"STOP: {message}")


def build_csv(zip_path: Path) -> pd.DataFrame:
    try:
        import openpyxl
    except ImportError:
        fail("openpyxl is missing. Run: pip install -r requirements-train.txt")
    frames = []
    with zipfile.ZipFile(zip_path) as archive:
        names = sorted(name for name in archive.namelist() if name.lower().endswith(".xlsx"))
        for name in names:
            book = openpyxl.load_workbook(io.BytesIO(archive.read(name)), read_only=True, data_only=True)
            rows = book[SHEET].iter_rows(values_only=True)
            header = list(next(rows))
            frame = pd.DataFrame(list(rows), columns=header)[COLUMNS]
            book.close()
            # The ingredient sheet repeats the day's customer number on every ingredient row.
            per_day = frame.groupby(["restaurant_name", "date"])[["estimated_customers", "weather_simulated", "holiday_or_festival_proxy"]].nunique()
            if (per_day > 1).any().any():
                fail(f"{name}: more than one customer number, weather or holiday value for one restaurant and date.")
            frames.append(frame.drop_duplicates(["restaurant_name", "date"]))
            print(f"read {name}: {len(frames[-1])} days")
    return pd.concat(frames, ignore_index=True).sort_values(["restaurant_name", "date"]).reset_index(drop=True)


def check(frame: pd.DataFrame) -> None:
    problems = []
    if len(frame) != EXPECTED["rows"]:
        problems.append(f"{len(frame)} rows instead of {EXPECTED['rows']}")
    if frame["restaurant_name"].nunique() != EXPECTED["restaurants"]:
        problems.append(f"{frame['restaurant_name'].nunique()} restaurants instead of {EXPECTED['restaurants']}")
    if frame["date"].min() != EXPECTED["first"] or frame["date"].max() != EXPECTED["last"]:
        problems.append(f"dates {frame['date'].min()} to {frame['date'].max()} instead of {EXPECTED['first']} to {EXPECTED['last']}")
    if frame[COLUMNS].isna().any().any():
        problems.append("missing values")
    if frame.duplicated(["restaurant_name", "date"]).any():
        problems.append("more than one row for a restaurant and date")
    if (frame["estimated_customers"] <= 0).any():
        problems.append("customer numbers that are not above zero")
    if problems:
        fail("the data is not what was expected: " + "; ".join(problems))


def features_of(frame: pd.DataFrame) -> pd.DataFrame:
    return cm.build_features(frame["restaurant_name"], pd.to_datetime(frame["date"]).dt.date, frame["weather_simulated"], frame["holiday_or_festival_proxy"])


def forest() -> Pipeline:
    columns = ColumnTransformer([("categories", OneHotEncoder(handle_unknown="ignore"), cm.CATEGORY_COLUMNS), ("numbers", "passthrough", cm.NUMBER_COLUMNS)])
    return Pipeline([("features", columns), ("forest", RandomForestRegressor(n_estimators=400, min_samples_leaf=3, random_state=42, n_jobs=-1))])


def score(actual, predicted) -> dict:
    actual = np.asarray(actual, dtype=float)
    predicted = np.asarray(predicted, dtype=float)
    return {
        "mae": round(float(mean_absolute_error(actual, predicted)), 2),
        "mape_percent": round(float(np.mean(np.abs(actual - predicted) / actual) * 100), 2),
        "r2": round(float(r2_score(actual, predicted)), 3),
    }


def baseline_predict(train: pd.DataFrame, test: pd.DataFrame) -> np.ndarray:
    """Average customers per restaurant and weekday, from the training days only."""
    weekday = lambda frame: pd.to_datetime(frame["date"]).dt.dayofweek
    table = train.assign(day=weekday(train)).groupby(["restaurant_name", "day"])["estimated_customers"].mean()
    by_restaurant = train.groupby("restaurant_name")["estimated_customers"].mean()
    keys = list(zip(test["restaurant_name"], weekday(test)))
    return np.array([table.get(key, by_restaurant[key[0]]) for key in keys])


def evaluate(frame: pd.DataFrame) -> dict:
    results = {}
    for label, (train_end, test_start, test_end) in WINDOWS.items():
        train = frame[frame["date"] <= train_end]
        test = frame[(frame["date"] >= test_start) & (frame["date"] <= test_end)]
        ridge = cm.make_pipeline().fit(features_of(train), train["estimated_customers"])
        trees = forest().fit(features_of(train), train["estimated_customers"])
        results[label] = {
            "train_until": train_end,
            "test_from": test_start,
            "test_to": test_end,
            "train_rows": int(len(train)),
            "test_rows": int(len(test)),
            "test_days": int(test["date"].nunique()),
            "ridge": score(test["estimated_customers"], ridge.predict(features_of(test))),
            "random_forest": score(test["estimated_customers"], trees.predict(features_of(test))),
            "baseline": score(test["estimated_customers"], baseline_predict(train, test)),
        }
    return results


def main() -> None:
    if len(sys.argv) > 1:
        zip_path = Path(sys.argv[1])
        if not zip_path.exists():
            fail(f"{zip_path} does not exist.")
        frame = build_csv(zip_path)
        check(frame)
        cm.DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        frame.to_csv(cm.DATA_PATH, index=False)
        print(f"saved {len(frame)} rows to {cm.DATA_PATH}")
    if not cm.DATA_PATH.exists():
        fail(f"{cm.DATA_PATH} is missing. Run again with the path of the datasets zip.")
    frame = pd.read_csv(cm.DATA_PATH, dtype={"date": str})
    check(frame)

    windows = evaluate(frame)
    print(f"\n{'window':<8}{'method':<15}{'MAE':>8}{'error %':>10}{'R2':>8}")
    for label, result in windows.items():
        for method in ("ridge", "random_forest", "baseline"):
            row = result[method]
            print(f"{label:<8}{method:<15}{row['mae']:>8.2f}{row['mape_percent']:>10.2f}{row['r2']:>8.3f}")

    model = cm.make_pipeline().fit(features_of(frame), frame["estimated_customers"])
    cm.MODEL_DIR.mkdir(parents=True, exist_ok=True)
    import joblib

    joblib.dump(model, cm.MODEL_PATH, compress=3)
    metrics = {
        "model": cm.MODEL_NAME,
        "target": "estimated_customers",
        "rows": int(len(frame)),
        "restaurants": int(frame["restaurant_name"].nunique()),
        "first_date": str(frame["date"].min()),
        "last_date": str(frame["date"].max()),
        "windows": windows,
        "warning": cm.WARNING,
    }
    cm.METRICS_PATH.write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
    print(f"\nsaved {cm.MODEL_PATH.name} ({cm.MODEL_PATH.stat().st_size} bytes) and {cm.METRICS_PATH.name}")


if __name__ == "__main__":
    main()
