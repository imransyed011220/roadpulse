"""RoadPulse health scoring, Linear Regression deterioration forecasting, and
authority repair priority calculation.

Matches the verified formulas in `ml/verify_deterioration.py`.
"""

from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any

import numpy as np
from sklearn.linear_model import LinearRegression

TREND_SLOPE_THRESHOLD = 0.05  # health points per day

CONDITION_COLORS: dict[str, str] = {
    "Normal": "#16a34a",    # green-600
    "Mild": "#eab308",      # yellow-500
    "Moderate": "#f97316",  # orange-500
    "Severe": "#dc2626",    # red-600
}

CONDITION_SEVERITY_RANK: dict[str, int] = {
    "Normal": 0,
    "Mild": 1,
    "Moderate": 2,
    "Severe": 3,
}


def compute_window_health_score(
    class_probs: dict[str, float],
    spike_count: int,
) -> float:
    """Compute a 1..100 road health score from RF class probabilities and shocks."""
    base = (
        100.0 * float(class_probs.get("Normal", 0.0))
        + 70.0 * float(class_probs.get("Mild", 0.0))
        + 40.0 * float(class_probs.get("Moderate", 0.0))
        + 10.0 * float(class_probs.get("Severe", 0.0))
    )
    penalty = min(15.0, 5.0 * max(0, int(spike_count)))
    return round(float(np.clip(base - penalty, 1.0, 100.0)), 2)


def score_to_quality_and_color(health_score: float) -> tuple[str, str]:
    """Map a 0..100 health score to a human-readable quality label and hex color."""
    if health_score >= 80.0:
        return "Good", CONDITION_COLORS["Normal"]
    if health_score >= 60.0:
        return "Fair", CONDITION_COLORS["Mild"]
    if health_score >= 40.0:
        return "Poor", CONDITION_COLORS["Moderate"]
    return "Critical", CONDITION_COLORS["Severe"]


def condition_to_color(condition: str) -> str:
    return CONDITION_COLORS.get(condition, "#6b7280")


def compute_time_weighted_health(
    history_docs: list[dict[str, Any]],
    half_life_days: float = 30.0,
) -> float:
    """Compute a recency-weighted average health score across segment history."""
    if not history_docs:
        return 0.0

    def _to_utc(dt: datetime) -> datetime:
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)

    latest_dt = max(_to_utc(d["recorded_at"]) for d in history_docs)
    decay_lambda = math.log(2.0) / max(1.0, half_life_days)

    weighted_sum = 0.0
    total_weight = 0.0
    for doc in history_docs:
        rec_dt = _to_utc(doc["recorded_at"])
        age_days = max(0.0, (latest_dt - rec_dt).total_seconds() / 86400.0)
        weight = math.exp(-decay_lambda * age_days)
        weighted_sum += weight * float(doc["health_score"])
        total_weight += weight

    if total_weight <= 0.0:
        return round(float(history_docs[-1]["health_score"]), 2)
    return round(float(np.clip(weighted_sum / total_weight, 0.0, 100.0)), 2)


def _safe_float(value: Any, default: float = 0.0) -> float:
    try:
        f = float(value)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


def predict_deterioration(
    history_points: list[tuple[float, float]],
    forecast_days: int = 30,
) -> dict[str, float | str | None]:
    """Fit LinearRegression on (days_since_first, health_score) observations."""
    clean_points = [
        (float(x), float(y))
        for x, y in history_points
        if math.isfinite(float(x)) and math.isfinite(float(y))
    ]
    if len(clean_points) < 3:
        last_score = clean_points[-1][1] if clean_points else 0.0
        return {
            "slope_per_day": 0.0,
            "predicted_score_30d": float(round(max(0.0, min(100.0, last_score)), 2)),
            "trend_label": "Stable",
            "r2_score": None,
        }

    X = np.array([[pt[0]] for pt in clean_points], dtype=np.float64)
    y = np.array([pt[1] for pt in clean_points], dtype=np.float64)

    # Guard against identical timestamps (zero X variance)
    if float(np.std(X)) < 1e-9:
        avg_score = _safe_float(np.mean(y), 0.0)
        return {
            "slope_per_day": 0.0,
            "predicted_score_30d": float(round(max(0.0, min(100.0, avg_score)), 2)),
            "trend_label": "Stable",
            "r2_score": None,
        }

    model = LinearRegression()
    model.fit(X, y)

    slope = _safe_float(model.coef_[0], 0.0)
    last_day = _safe_float(np.max(X), 0.0)
    pred_future = _safe_float(
        model.predict(np.array([[last_day + forecast_days]], dtype=np.float64))[0],
        _safe_float(y[-1], 0.0),
    )
    pred_clipped = float(max(0.0, min(100.0, pred_future)))

    r2_score: float | None
    if float(np.std(y)) > 1e-9:
        r2_raw = float(model.score(X, y))
        r2_score = float(round(r2_raw, 4)) if math.isfinite(r2_raw) else None
    else:
        r2_score = 1.0

    if slope <= -TREND_SLOPE_THRESHOLD:
        trend_label = "Deteriorating"
    elif slope >= TREND_SLOPE_THRESHOLD:
        trend_label = "Improving"
    else:
        trend_label = "Stable"

    return {
        "slope_per_day": float(round(slope, 4)),
        "predicted_score_30d": float(round(pred_clipped, 2)),
        "trend_label": trend_label,
        "r2_score": r2_score,
    }


def compute_repair_priority(
    health_score: float,
    defect_frequency: float,
    slope_per_day: float,
) -> tuple[float, str]:
    """Compute a 0..100 repair priority score and urgency tier.

    Weights: 50% severity + 30% recurring defect frequency + 20% deterioration rate.
    """
    severity_component = float(np.clip(100.0 - float(health_score), 0.0, 100.0))
    freq_component = float(np.clip(float(defect_frequency) / 10.0, 0.0, 1.0)) * 100.0
    deterioration_rate = max(0.0, -float(slope_per_day))
    deterioration_component = float(np.clip(deterioration_rate / 2.0, 0.0, 1.0)) * 100.0

    priority = round(
        float(
            np.clip(
                0.50 * severity_component
                + 0.30 * freq_component
                + 0.20 * deterioration_component,
                0.0,
                100.0,
            )
        ),
        2,
    )

    if priority >= 75.0:
        tier = "Critical"
    elif priority >= 50.0:
        tier = "High"
    elif priority >= 25.0:
        tier = "Medium"
    else:
        tier = "Low"

    return priority, tier
