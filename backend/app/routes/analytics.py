from __future__ import annotations

import logging
import platform
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter

from app.config import get_settings
from app.database import get_db
from app.services.ml_engine import get_model_info

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/analytics", tags=["analytics"])
admin_router = APIRouter(prefix="/api/admin", tags=["admin"])

ATLAS_FREE_LIMIT_MB = 512.0
TRACKED_COLLECTIONS = [
    "road_segments",
    "health_history",
    "defects",
    "journeys",
    "sensor_windows",
    "raw_batches",
    "users",
]


@router.get("/overview")
async def get_analytics_overview() -> dict[str, Any]:
    """Return public road-health KPI summary (no internal infra/storage metrics)."""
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


async def _inspect_ttl_policies(db: Any) -> list[dict[str, Any]]:
    """Inspect active TTL indexes on raw_batches and sensor_windows."""
    expected = [
        ("raw_batches", "created_at", 7),
        ("sensor_windows", "created_at", 30),
    ]
    policies: list[dict[str, Any]] = []

    for coll_name, field, default_days in expected:
        active = False
        expire_seconds: int | None = None
        index_name: str | None = None
        try:
            idx_info = await db[coll_name].index_information()
            for name, meta in idx_info.items():
                if "expireAfterSeconds" in meta:
                    keys = meta.get("key", [])
                    if any(k[0] == field for k in keys):
                        active = True
                        expire_seconds = int(meta["expireAfterSeconds"])
                        index_name = name
                        break
        except Exception as exc:
            logger.warning("Could not inspect indexes for %s: %s", coll_name, exc)

        retention_days = (
            round(expire_seconds / 86400.0, 1)
            if expire_seconds is not None
            else float(default_days)
        )
        policies.append(
            {
                "collection": coll_name,
                "field": field,
                "expected_days": default_days,
                "expire_after_seconds": expire_seconds,
                "retention_days": retention_days,
                "index_name": index_name,
                "active": active,
            }
        )

    return policies


@admin_router.get("/system-status")
async def get_admin_system_status() -> dict[str, Any]:
    """Return internal MongoDB storage, collection counts, TTL policies, ML, and server health."""
    db = get_db()
    settings = get_settings()

    # 1. Storage stats
    storage: dict[str, Any] = {
        "used_mb": 0.0,
        "data_mb": 0.0,
        "index_mb": 0.0,
        "limit_mb": ATLAS_FREE_LIMIT_MB,
        "usage_percent": 0.0,
    }
    db_status = "connected"
    try:
        stats = await db.command("dbStats")
        data_mb = float(stats.get("dataSize", 0)) / (1024.0 * 1024.0)
        index_mb = float(stats.get("indexSize", 0)) / (1024.0 * 1024.0)
        used_mb = data_mb + index_mb
        storage = {
            "used_mb": round(used_mb, 3),
            "data_mb": round(data_mb, 3),
            "index_mb": round(index_mb, 3),
            "limit_mb": ATLAS_FREE_LIMIT_MB,
            "usage_percent": round((used_mb / ATLAS_FREE_LIMIT_MB) * 100.0, 2),
        }
    except Exception as exc:
        logger.warning("dbStats failed in admin status: %s", exc)
        db_status = f"degraded: {type(exc).__name__}"

    # 2. Document counts for all 7 collections
    collections: dict[str, int] = {}
    for coll_name in TRACKED_COLLECTIONS:
        try:
            collections[coll_name] = int(await db[coll_name].count_documents({}))
        except Exception as exc:
            logger.warning("count_documents failed for %s: %s", coll_name, exc)
            collections[coll_name] = 0

    # 3. TTL policies verified from index_information()
    ttl_policies = await _inspect_ttl_policies(db)

    # 4. ML pipeline details
    model_info = get_model_info()
    ml_pipeline = {
        **model_info,
        "feature_count": len(model_info.get("feature_columns") or []),
        "cv_accuracy": model_info.get("cv_accuracy"),
    }

    # 5. Server metadata
    server = {
        "utc_time": datetime.now(timezone.utc).isoformat(),
        "database_status": db_status,
        "db_name": settings.MONGODB_DB_NAME,
        "cors_origins": settings.cors_origins_list,
        "python_version": platform.python_version(),
    }

    return {
        "storage": storage,
        "collections": collections,
        "ttl_policies": ttl_policies,
        "ml_pipeline": ml_pipeline,
        "server": server,
    }


@admin_router.post("/cleanup-raw")
async def cleanup_raw_batches() -> dict[str, Any]:
    """Manually delete all documents from raw_batches to reclaim Atlas storage."""
    db = get_db()
    result = await db["raw_batches"].delete_many({})
    return {
        "collection": "raw_batches",
        "deleted_count": int(result.deleted_count),
    }
