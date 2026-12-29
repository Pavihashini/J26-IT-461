"""Trains the waste risk model (Random Forest) and tests it in time order.

Every delivery, expiry date and waste outcome used here was made by a computer program with fixed
rules. None was recorded in a restaurant. The model learns that program's rules, so the scores
below show that the method works on this data. They are not real-world accuracy.

Usage (from the backend folder, with the virtual environment active):
    python train_waste_model.py                         # train from model/waste_risk/waste_risk_training.csv.gz
    python train_waste_model.py path/to/datasets.zip    # rebuild that file from the 15 Excel files first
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
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, brier_score_loss, confusion_matrix, f1_score, precision_recall_curve, precision_score, recall_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from app.ml import waste_risk_model as wm

SHEET = "Batch_Daily"
TARGET = "waste_outcome"
COLUMNS = ["batch_id", *wm.FEATURE_COLUMNS, "rule_score", TARGET, "data_split"]
EXPECTED = {"files": 15, "rows": 116017, "batches": 33453, "waste_share": 0.0915}
PARTS = ["train", "validation", "test"]
EXPECTED_PART_ROWS = {"train": 72568, "validation": 19979, "test": 21020}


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
        if len(names) != EXPECTED["files"]:
            fail(f"{len(names)} Excel files instead of {EXPECTED['files']}.")
        for name in names:
            book = openpyxl.load_workbook(io.BytesIO(archive.read(name)), read_only=True, data_only=True)
            rows = book[SHEET].iter_rows(values_only=True)
            header = list(next(rows))
            frame = pd.DataFrame(list(rows), columns=header)[COLUMNS]
            book.close()
            frame = frame[frame["batch_age_days"].notna() & frame[TARGET].notna()]
            frames.append(frame)
            print(f"read {name}: {len(frame)} training rows")
    return pd.concat(frames, ignore_index=True)


def check(frame: pd.DataFrame) -> None:
    problems = []
    if len(frame) != EXPECTED["rows"]:
        problems.append(f"{len(frame)} rows instead of {EXPECTED['rows']}")
    if frame["batch_id"].nunique() != EXPECTED["batches"]:
        problems.append(f"{frame['batch_id'].nunique()} batches instead of {EXPECTED['batches']}")
    if round(float(frame[TARGET].mean()), 4) != EXPECTED["waste_share"]:
        problems.append(f"waste share {frame[TARGET].mean():.4f} instead of {EXPECTED['waste_share']}")
    if frame[COLUMNS].isna().any().any():
        problems.append("missing values")
    for part, count in EXPECTED_PART_ROWS.items():
        found = int((frame["data_split"] == part).sum())
        if found != count:
            problems.append(f"{found} {part} rows instead of {count}")
    used = frame[frame["data_split"].isin(PARTS)]
    if (used.groupby("batch_id")["data_split"].nunique() > 1).any():
        problems.append("a batch is in more than one part")
    if problems:
        fail("the data is not what was expected: " + "; ".join(problems))


def best_limit(actual: np.ndarray, score: np.ndarray) -> float:
    """The alert limit with the best F1. Only ever given the validation part."""
    precision, recall, limits = precision_recall_curve(actual, score)
    f1 = 2 * precision[:-1] * recall[:-1] / np.maximum(precision[:-1] + recall[:-1], 1e-12)
    return float(limits[int(np.argmax(f1))])


def evaluate(actual: np.ndarray, score: np.ndarray, limit: float, *, probability: bool) -> dict:
    alert = score >= limit
    (true_no, false_alarm), (missed, caught) = confusion_matrix(actual, alert, labels=[0, 1])
    return {
        "limit": round(limit, 4),
        "average_precision": round(float(average_precision_score(actual, score)), 4),
        "precision": round(float(precision_score(actual, alert, zero_division=0)), 4),
        "recall": round(float(recall_score(actual, alert)), 4),
        "f1": round(float(f1_score(actual, alert)), 4),
        "brier": round(float(brier_score_loss(actual, score)), 4) if probability else None,
        "confusion_matrix": {
            "no_alert_not_wasted": int(true_no),
            "alert_not_wasted": int(false_alarm),
            "no_alert_wasted": int(missed),
            "alert_wasted": int(caught),
        },
    }


def calibration(actual: np.ndarray, chance: np.ndarray) -> list[dict]:
    """Five equal-width groups of predicted chance against the share that was really wasted."""
    group = np.minimum((chance * 5).astype(int), 4)
    table = []
    for index in range(5):
        inside = group == index
        table.append(
            {
                "group": f"{index * 20}-{(index + 1) * 20}%",
                "rows": int(inside.sum()),
                "average_predicted": round(float(chance[inside].mean()), 4) if inside.any() else None,
                "share_wasted": round(float(actual[inside].mean()), 4) if inside.any() else None,
            }
        )
    return table


def first_alerts(test: pd.DataFrame, chance: np.ndarray, limit: float) -> dict:
    wasted = test[test[TARGET] == 1]
    alerted = test[(test[TARGET] == 1) & (chance >= limit)]
    # The first alert of a batch is the one with the most days left.
    first = alerted.groupby("batch_id")["days_to_expiry"].max()
    return {
        "wasted_batches": int(wasted["batch_id"].nunique()),
        "wasted_batches_alerted": int(len(first)),
        "median_days_before_expiry_of_first_alert": float(first.median()) if len(first) else None,
    }


def main() -> None:
    if len(sys.argv) > 1:
        zip_path = Path(sys.argv[1])
        if not zip_path.exists():
            fail(f"{zip_path} does not exist.")
        frame = build_csv(zip_path)
        check(frame)
        wm.MODEL_DIR.mkdir(parents=True, exist_ok=True)
        frame.to_csv(wm.DATA_PATH, index=False, compression={"method": "gzip", "mtime": 0})
        print(f"saved {len(frame)} rows to {wm.DATA_PATH}")
    if not wm.DATA_PATH.exists():
        fail(f"{wm.DATA_PATH} is missing. Run again with the path of the datasets zip.")
    frame = pd.read_csv(wm.DATA_PATH)
    check(frame)

    parts = {name: frame[frame["data_split"] == name] for name in PARTS}
    train, validation, test = (parts[name] for name in PARTS)
    features = wm.FEATURE_COLUMNS
    y_validation = validation[TARGET].to_numpy(int)
    y_test = test[TARGET].to_numpy(int)

    forest = RandomForestClassifier(n_estimators=200, max_depth=8, min_samples_leaf=20, random_state=42, n_jobs=-1)
    forest.fit(train[features], train[TARGET].astype(int))
    forest.n_jobs = None  # one batch of stock is scored at a time in the API
    logistic = Pipeline([("scale", StandardScaler()), ("logistic", LogisticRegression(max_iter=1000))])
    logistic.fit(train[features], train[TARGET].astype(int))

    try:
        from xgboost import XGBClassifier
    except ImportError:
        fail("xgboost is missing. Run: pip install -r requirements-train.txt")
    # For comparison only: the app keeps using the Random Forest, so this model is not saved.
    boosted = XGBClassifier(n_estimators=300, max_depth=4, learning_rate=0.05, subsample=0.8, colsample_bytree=0.8, random_state=42, eval_metric="logloss")
    boosted.fit(train[features], train[TARGET].astype(int))

    # name -> (validation score, test score, is the score a probability)
    methods = {
        "days_to_expiry_only": (-validation["days_to_expiry"].to_numpy(float), -test["days_to_expiry"].to_numpy(float), False),
        "rule_score_best_limit": (validation["rule_score"].to_numpy(float), test["rule_score"].to_numpy(float), False),
        "logistic_regression": (logistic.predict_proba(validation[features])[:, 1], logistic.predict_proba(test[features])[:, 1], True),
        "xgboost": (boosted.predict_proba(validation[features])[:, 1], boosted.predict_proba(test[features])[:, 1], True),
        "random_forest": (forest.predict_proba(validation[features])[:, 1], forest.predict_proba(test[features])[:, 1], True),
    }
    limits = {name: best_limit(y_validation, validation_score) for name, (validation_score, _, _) in methods.items()}
    results = {name: evaluate(y_test, test_score, limits[name], probability=probability) for name, (_, test_score, probability) in methods.items()}
    results["rule_score_at_70"] = evaluate(y_test, test["rule_score"].to_numpy(float), 70.0, probability=False)
    # The "days" limit is on -days_to_expiry; report it as days.
    results["days_to_expiry_only"]["limit"] = f"alert when days_to_expiry <= {int(-limits['days_to_expiry_only'])}"

    chance = methods["random_forest"][1]
    limit = limits["random_forest"]
    importance = sorted(zip(features, forest.feature_importances_), key=lambda pair: pair[1], reverse=True)

    import joblib

    wm.MODEL_DIR.mkdir(parents=True, exist_ok=True)
    joblib.dump(forest, wm.MODEL_PATH, compress=3)
    metrics = {
        "model": wm.MODEL_NAME,
        "target": TARGET,
        "features": features,
        "alert_limit": limit,
        "data_note": wm.DATA_NOTE,
        "warning": (
            "Every delivery, expiry date and waste outcome used for training was made by a computer program with "
            "fixed rules. None was recorded in a restaurant. The model learns that program's rules, so these "
            "scores are not real-world accuracy."
        ),
        "parts": {
            name: {"rows": int(len(part)), "batches": int(part["batch_id"].nunique()), "waste_share": round(float(part[TARGET].mean()), 4)}
            for name, part in parts.items()
        },
        "limits_chosen_on": "validation",
        "scores_measured_on": "test",
        "results": results,
        "calibration": calibration(y_test, chance),
        "feature_importance": {name: round(float(value), 4) for name, value in importance},
        "test_alerts": first_alerts(test, chance, limit),
    }
    wm.METRICS_PATH.write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")

    print(json.dumps({key: metrics[key] for key in ("parts", "results", "calibration", "feature_importance", "test_alerts", "alert_limit")}, indent=1))
    print(f"\nsaved {wm.MODEL_PATH.name} ({wm.MODEL_PATH.stat().st_size} bytes) and {wm.METRICS_PATH.name}")


if __name__ == "__main__":
    main()
