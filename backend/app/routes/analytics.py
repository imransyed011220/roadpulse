from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from app.database import get_db
from app.services.ml_engine import get_model_info

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


@router.get("/overview")
async def get_analytics_overview() -> dict[str, Any]:
    """Return dashboard KPI summary and active ML model metadata."""
    db = get_db()

    total_journeys = await db["journeys"].count_documents({})
    total_defects = await db["defects"].count_documents({})
    recurring_defects = await db["defects"].count_documents({"is_recurring": True})

    segments_cursor = db["road_segments"].find(
        {},
        {"health_score": 1, "condition": 1, "latest_condition": 1, "priority_tier": 1},
    )
    segments = await segments_cursor.to_list(length=None)
    total_segments = len(segments)

    condition_distribution = {
        "Normal": 0,
        "Mild": 0,
        "Moderate": 0,
        "Severe": 0,
    }
    critical_segments_count = 0
    scores: list[float] = []

    for seg in segments:
        score = seg.get("health_score")
        if score is not None:
            scores.append(float(score))

        cond = str(seg.get("latest_condition") or seg.get("condition") or "")
        if cond in condition_distribution:
            condition_distribution[cond] += 1

        if seg.get("priority_tier") == "Critical":
            critical_segments_count += 1

    avg_network_health = round(sum(scores) / len(scores), 2) if scores else 0.0

    return {
        "total_journeys": total_journeys,
        "total_segments": total_segments,
        "avg_network_health": avg_network_health,
        "total_defects": total_defects,
        "recurring_defects": recurring_defects,
        "critical_segments_count": critical_segments_count,
        "condition_distribution": condition_distribution,
        "model_info": get_model_info(),
    }
