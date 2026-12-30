"""Standalone verification for RoadPulse Linear Regression deterioration
forecasting, 0-100 health score calculation, and repair priority ranking.

Phase 4 FastAPI will import these functions directly so backend behavior
matches offline verification identically.

Usage:
    python ml/verify_deterioration.py
"""

from __future__ import annotations

import math
import sys

import numpy as np
from sklearn.linear_model import LinearRegression

TREND_SLOPE_THRESHOLD = 0.05  # points per day


def compute_window_health_score(
    class_probs: dict[str, float],
    spike_count: int,
) -> float:
    """Compute a 1..100 road health score from classifier probabilities and shock spikes.

    Formula:
        base = 100*P(Normal) + 70*P(Mild) + 40*P(Moderate) + 10*P(Severe)
        score = clip(base - min(15.0, 5.0 * spike_count), 1.0, 100.0)
    """
    base = (
        100.0 * float(class_probs.get("Normal", 0.0))
        + 70.0 * float(class_probs.get("Mild", 0.0))
        + 40.0 * float(class_probs.get("Moderate", 0.0))
        + 10.0 * float(class_probs.get("Severe", 0.0))
    )
    penalty = min(15.0, 5.0 * max(0, int(spike_count)))
    return round(float(np.clip(base - penalty, 1.0, 100.0)), 2)


def predict_deterioration(
    history_points: list[tuple[float, float]],
    forecast_days: int = 30,
) -> dict[str, float | str | None]:
    """Fit LinearRegression on (days_since_first, health_score) observations.

    When fewer than 3 observations exist, returns a safe 'Stable' fallback without
    fitting a regression line.
    """
    if len(history_points) < 3:
        last_score = float(history_points[-1][1]) if history_points else 0.0
        return {
            "slope_per_day": 0.0,
            "predicted_score_30d": round(float(np.clip(last_score, 0.0, 100.0)), 2),
            "trend_label": "Stable",
            "r2_score": None,
        }

    X = np.array([[pt[0]] for pt in history_points], dtype=np.float64)
    y = np.array([pt[1] for pt in history_points], dtype=np.float64)

    model = LinearRegression()
    model.fit(X, y)

    slope = float(model.coef_[0])
    last_day = float(np.max(X))
    pred_future = float(model.predict(np.array([[last_day + forecast_days]]))[0])
    pred_clipped = float(np.clip(pred_future, 0.0, 100.0))

    r2_val = float(model.score(X, y)) if float(np.std(y)) > 1e-9 else 1.0
    if not math.isfinite(r2_val):
        r2_val = 0.0

    if slope <= -TREND_SLOPE_THRESHOLD:
        trend_label = "Deteriorating"
    elif slope >= TREND_SLOPE_THRESHOLD:
        trend_label = "Improving"
    else:
        trend_label = "Stable"

    return {
        "slope_per_day": round(slope, 4),
        "predicted_score_30d": round(pred_clipped, 2),
        "trend_label": trend_label,
        "r2_score": round(r2_val, 4),
    }


def get_urgency_tier(priority_score: float) -> str:
    """Map a 0..100 repair priority score into a human-readable urgency tier."""
    if priority_score >= 75.0:
        return "Critical"
    if priority_score >= 50.0:
        return "High"
    if priority_score >= 25.0:
        return "Medium"
    return "Low"


def compute_repair_priority(
    health_score: float,
    defect_frequency: float,
    slope_per_day: float,
) -> float:
    """Combine severity (50%), recurring defect frequency (30%), and deterioration
    rate (20%) into a normalized 0..100 repair priority score.

    Args:
        health_score: Current segment health score (0..100, higher is better).
        defect_frequency: Recurring defect count/frequency (normalized via saturating
            curve so >= 10 defects approaches 100).
        slope_per_day: Linear regression slope in health points/day (negative means
            deteriorating; -2.0 pts/day or worse maps to 100).
    """
    severity_component = float(np.clip(100.0 - float(health_score), 0.0, 100.0))

    freq_norm = float(np.clip(float(defect_frequency) / 10.0, 0.0, 1.0)) * 100.0

    deterioration_rate = max(0.0, -float(slope_per_day))
    deterioration_component = float(np.clip(deterioration_rate / 2.0, 0.0, 1.0)) * 100.0

    priority = (
        0.50 * severity_component
        + 0.30 * freq_norm
        + 0.20 * deterioration_component
    )
    return round(float(np.clip(priority, 0.0, 100.0)), 2)


def run_verification() -> int:
    passed = 0
    failed = 0

    def check(name: str, condition: bool, detail: str) -> None:
        nonlocal passed, failed
        if condition:
            passed += 1
            print(f"[PASS] {name} ({detail})")
        else:
            failed += 1
            print(f"[FAIL] {name} ({detail})")

    # 1. Smooth road
    smooth_score = compute_window_health_score(
        {"Normal": 0.92, "Mild": 0.08, "Moderate": 0.0, "Severe": 0.0},
        spike_count=0,
    )
    smooth_priority = compute_repair_priority(smooth_score, defect_frequency=0, slope_per_day=0.0)
    smooth_tier = get_urgency_tier(smooth_priority)
    check(
        "1. Smooth road health & priority",
        smooth_score >= 95.0 and smooth_tier == "Low",
        f"score={smooth_score}, priority={smooth_priority}, tier={smooth_tier}",
    )

    # 2. Pothole / severe shock road
    pothole_score = compute_window_health_score(
        {"Normal": 0.0, "Mild": 0.05, "Moderate": 0.20, "Severe": 0.75},
        spike_count=6,
    )
    pothole_priority = compute_repair_priority(pothole_score, defect_frequency=9, slope_per_day=-0.8)
    pothole_tier = get_urgency_tier(pothole_priority)
    check(
        "2. Pothole road health & priority",
        pothole_score <= 15.0 and pothole_tier == "Critical",
        f"score={pothole_score}, priority={pothole_priority}, tier={pothole_tier}",
    )

    # 3. Rapidly deteriorating segment
    deteriorating_history = [
        (0.0, 88.0),
        (7.0, 80.0),
        (14.0, 71.0),
        (21.0, 62.0),
        (28.0, 53.0),
    ]
    forecast = predict_deterioration(deteriorating_history, forecast_days=30)
    check(
        "3. Rapidly deteriorating segment forecast",
        forecast["trend_label"] == "Deteriorating"
        and float(forecast["slope_per_day"]) < -1.0
        and float(forecast["predicted_score_30d"]) < 30.0
        and float(forecast["r2_score"]) > 0.98,
        str(forecast),
    )

    # 4. Fewer than 3 observations fallback
    short_history = [(0.0, 72.5), (5.0, 70.0)]
    fallback = predict_deterioration(short_history, forecast_days=30)
    check(
        "4. < 3 observations fallback",
        fallback["trend_label"] == "Stable"
        and fallback["slope_per_day"] == 0.0
        and fallback["r2_score"] is None
        and fallback["predicted_score_30d"] == 70.0,
        str(fallback),
    )

    print(f"\nSummary: {passed} PASSED, {failed} FAILED")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(run_verification())
