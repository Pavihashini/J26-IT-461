"""Shows which inputs the waste risk model uses most, with SHAP, on the test part of its data.

Usage (from the backend folder, with the virtual environment active):
    pip install -r requirements-train.txt
    python explain_waste_model.py

Writes model/waste_risk/waste_risk_explanation.json and ../docs/waste-risk-shap.png.
It reads the saved model and never changes it. The data was made by a computer program, so the
result says how the model reasons, not what causes waste in a real restaurant.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

from app.ml import waste_risk_model as wm

ROWS = 3000
SEED = 42
JSON_PATH = wm.MODEL_DIR / "waste_risk_explanation.json"
CHART_PATH = Path(__file__).resolve().parents[1] / "docs" / "waste-risk-shap.png"
NOTE = "Average size of each input's SHAP share, in percentage points of the chance. It describes the model, not proven causes of waste."

LABELS = {
    "days_to_expiry": "Days to expiry",
    "batch_age_days": "Days since it arrived",
    "remaining_share": "Share of delivery left",
    "days_of_cover": "Days of use it covers",
    "cover_ahead_days": "Stock to use before it",
    "projected_unused_share": "Expected unused share",
    "recent_waste_share": "Waste in last 30 days",
    "weekend_days_left": "Weekend days left",
}


def draw(points: pd.Series) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    points = points.sort_values()
    figure, axes = plt.subplots(figsize=(8, 4.4), dpi=160)
    bars = axes.barh([LABELS[name] for name in points.index], points.to_numpy(), color="#1f6b45", height=0.62)
    axes.bar_label(bars, fmt="%.1f", padding=4, fontsize=10)
    axes.set_xlabel("Average change of the chance (percentage points)")
    axes.set_title("What the waste risk model looks at most (SHAP)", loc="left", fontweight="bold")
    axes.spines[["top", "right", "left"]].set_visible(False)
    axes.tick_params(axis="y", length=0)
    axes.margins(x=0.1)
    figure.text(0.01, 0.01, "Test batches made by a computer program. Shows how the model reasons, not proven causes.", fontsize=8, color="#555555")
    figure.tight_layout(rect=(0, 0.04, 1, 1))
    CHART_PATH.parent.mkdir(exist_ok=True)
    figure.savefig(CHART_PATH)


def main() -> None:
    model, _ = wm.get_model()
    data = pd.read_csv(wm.DATA_PATH)
    rows = data.loc[data["data_split"] == "test", wm.FEATURE_COLUMNS].sample(ROWS, random_state=SEED).astype(float)
    explainer = wm.get_explainer()
    effects = explainer.shap_values(rows)[:, :, 1]
    base = float(explainer.expected_value[1])
    gap = float(np.abs(base + effects.sum(axis=1) - model.predict_proba(rows)[:, 1]).max())
    if gap > 1e-6:
        raise SystemExit(f"STOP: the shares do not add up to the model's chance (largest gap {gap}).")

    points = pd.Series(np.abs(effects).mean(axis=0) * 100, index=wm.FEATURE_COLUMNS).sort_values(ascending=False)
    result = {
        "method": "SHAP TreeExplainer",
        "model": wm.MODEL_NAME,
        "rows": ROWS,
        "part": "test",
        "average_chance_percent": round(base * 100, 1),
        "average_effect_points": {name: round(float(value), 2) for name, value in points.items()},
        "note": NOTE,
        "data_note": wm.DATA_NOTE,
    }
    JSON_PATH.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8", newline="\n")
    draw(points)
    print(f"Average chance {base * 100:.1f}%")
    print(points.round(2).to_string())


if __name__ == "__main__":
    main()
