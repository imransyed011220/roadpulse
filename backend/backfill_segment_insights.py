"""One-time backfill script computing continuous color_hex, score_timeline,
status_tag, plain_english, and deterioration fields for all existing
`road_segments` in MongoDB Atlas.

Usage:
    python backend/backfill_segment_insights.py
"""

from __future__ import annotations

import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import certifi
from dotenv import load_dotenv
from pymongo import ASCENDING, MongoClient

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services.scoring import (
    build_score_timeline,
    compute_repair_priority,
    compute_time_weighted_health,
    generate_road_verdict,
    predict_deterioration,
    score_to_continuous_hex,
    score_to_quality_and_color,
)

ENV_FILE = BACKEND_DIR / ".env"


def _to_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def main() -> int:
    if not ENV_FILE.exists():
        print(f"ERROR: {ENV_FILE} not found")
        return 1

    load_dotenv(ENV_FILE)
    uri = os.getenv("MONGODB_URI")
    db_name = os.getenv("MONGODB_DB_NAME", "roadpulse")
    if not uri:
        print("ERROR: MONGODB_URI missing")
        return 1

    client = MongoClient(uri, tlsCAFile=certifi.where(), serverSelectionTimeoutMS=10000)
    try:
        db = client[db_name]
        db.command("ping")

        segments = list(db["road_segments"].find({}))
        print(f"Found {len(segments)} road segments to backfill in '{db_name}'...")

        updated = 0
        for seg in segments:
            seg_id = str(seg["_id"])
            history = list(
                db["health_history"]
                .find({"segment_id": seg_id})
                .sort("recorded_at", ASCENDING)
            )

            if history:
                live_score = compute_time_weighted_health(history)
                first_dt = _to_utc(history[0]["recorded_at"])
                pts = [
                    (
                        (_to_utc(h["recorded_at"]) - first_dt).total_seconds() / 86400.0,
                        float(h["health_score"]),
                    )
                    for h in history
                ]
                deterioration = predict_deterioration(pts, forecast_days=30)
                timeline = build_score_timeline(history, max_points=24)
            else:
                live_score = float(seg.get("health_score", 0.0))
                deterioration = {
                    "slope_per_day": float(seg.get("slope_per_day", 0.0)),
                    "predicted_score_30d": float(seg.get("predicted_score_30d", live_score)),
                    "trend_label": str(seg.get("trend_label", "Stable")),
                    "r2_score": seg.get("r2_score"),
                }
                last_ts = seg.get("last_updated")
                timeline = [
                    {
                        "t": _to_utc(last_ts).isoformat() if isinstance(last_ts, datetime) else "",
                        "score": round(live_score, 1),
                    }
                ]

            defect_count = int(seg.get("defect_count", 0))
            verdict = generate_road_verdict(live_score, history, deterioration, defect_count)
            quality_label, _ = score_to_quality_and_color(live_score)
            color_hex = score_to_continuous_hex(live_score)
            priority_score, priority_tier = compute_repair_priority(
                health_score=live_score,
                defect_frequency=defect_count,
                slope_per_day=float(deterioration["slope_per_day"] or 0.0),
            )

            db["road_segments"].update_one(
                {"_id": seg["_id"]},
                {
                    "$set": {
                        "health_score": live_score,
                        "quality_label": quality_label,
                        "color_hex": color_hex,
                        "score_timeline": timeline,
                        "status_tag": verdict["status_tag"],
                        "plain_english": verdict["plain_english"],
                        "trend_label": deterioration["trend_label"],
                        "slope_per_day": deterioration["slope_per_day"],
                        "predicted_score_30d": deterioration["predicted_score_30d"],
                        "r2_score": deterioration["r2_score"],
                        "priority_score": priority_score,
                        "priority_tier": priority_tier,
                    }
                },
            )
            updated += 1

        print(f"Backfilled {updated}/{len(segments)} segments successfully.")

        # Also backfill created_at on any legacy raw_batches lacking it so 7d TTL applies
        raw_res = db["raw_batches"].update_many(
            {"created_at": {"$exists": False}},
            {"$set": {"created_at": datetime.now(timezone.utc)}},
        )
        if raw_res.modified_count:
            print(f"Backfilled created_at on {raw_res.modified_count} legacy raw_batches doc(s).")
        return 0
    finally:
        client.close()


if __name__ == "__main__":
    sys.exit(main())
