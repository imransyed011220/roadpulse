from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any, Optional

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pymongo import ASCENDING, DESCENDING

from app.database import get_db
from app.schemas.segment import (
    DefectFeatureCollection,
    PriorityListResponse,
    SegmentFeatureCollection,
    SegmentHistoryResponse,
    SegmentMaintenanceUpdateRequest,
)
from app.services.scoring import (
    build_score_timeline,
    generate_road_verdict,
    predict_deterioration,
    score_to_continuous_hex,
    score_to_quality_and_color,
)
from app.utils.auth import optional_current_user

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["segments"])


def _to_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _iso_str(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return _to_utc(value).isoformat()
    return str(value)


def _extract_centroid_lon_lat(segment: dict[str, Any]) -> tuple[float, float] | None:
    """Compute a valid GeoJSON Point centroid [lon, lat] for $near queries."""
    geom = segment.get("geometry") or {}
    gtype = geom.get("type")
    coords = geom.get("coordinates")

    if gtype == "Point" and isinstance(coords, list) and len(coords) == 2:
        return float(coords[0]), float(coords[1])
    if gtype == "LineString" and isinstance(coords, list) and len(coords) >= 1:
        lons = [float(pt[0]) for pt in coords if isinstance(pt, (list, tuple)) and len(pt) >= 2]
        lats = [float(pt[1]) for pt in coords if isinstance(pt, (list, tuple)) and len(pt) >= 2]
        if lons and lats:
            return sum(lons) / len(lons), sum(lats) / len(lats)

    if segment.get("center_lon") is not None and segment.get("center_lat") is not None:
        return float(segment["center_lon"]), float(segment["center_lat"])
    return None


def _serialize_segment(doc: dict[str, Any]) -> dict[str, Any]:
    health_score = float(doc.get("health_score", 0.0))
    default_quality, _ = score_to_quality_and_color(health_score)
    continuous_color = score_to_continuous_hex(health_score)
    condition = str(doc.get("latest_condition") or doc.get("condition", "Normal"))
    timeline = doc.get("score_timeline")
    if not isinstance(timeline, list):
        timeline = [
            {
                "t": _iso_str(doc.get("last_updated")) or "",
                "score": round(health_score, 1),
            }
        ]
    status_tag = str(doc.get("status_tag") or "").strip()
    plain_english = str(doc.get("plain_english") or "").strip()
    if not status_tag or not plain_english:
        fallback_verdict = generate_road_verdict(
            health_score,
            timeline,
            {
                "trend_label": doc.get("trend_label", "Stable"),
                "predicted_score_30d": doc.get("predicted_score_30d", health_score),
            },
            int(doc.get("defect_count", 0)),
        )
        status_tag = status_tag or fallback_verdict["status_tag"]
        plain_english = plain_english or fallback_verdict["plain_english"]

    return {
        "id": str(doc["_id"]),
        "segment_id": str(doc["_id"]),
        "segment_key": doc["segment_key"],
        "geometry": doc["geometry"],
        "center_lat": float(doc["center_lat"]),
        "center_lon": float(doc["center_lon"]),
        "health_score": health_score,
        "condition": condition,
        "latest_condition": condition,
        "quality_label": str(doc.get("quality_label", default_quality)),
        "color_hex": str(doc.get("color_hex") or continuous_color),
        "score_timeline": timeline,
        "status_tag": status_tag,
        "plain_english": plain_english,
        "pass_count": int(doc.get("pass_count", 0)),
        "defect_count": int(doc.get("defect_count", 0)),
        "priority_score": float(doc.get("priority_score", round(max(0.0, 100.0 - health_score), 2))),
        "priority_tier": str(doc.get("priority_tier", "Low")),
        "trend_label": str(doc.get("trend_label", "Stable")),
        "slope_per_day": float(doc.get("slope_per_day", 0.0)),
        "predicted_score_30d": float(doc.get("predicted_score_30d", health_score)),
        "r2_score": doc.get("r2_score"),
        "maintenance_status": str(doc.get("maintenance_status") or "Pending"),
        "scheduled_date": doc.get("scheduled_date"),
        "authority_notes": doc.get("authority_notes"),
        "maintenance_updated_at": _iso_str(doc.get("maintenance_updated_at")),
        "scoring_source": str(doc.get("scoring_source", "ml_rf_kmeans_v1")),
        "last_updated": doc["last_updated"],
    }


def _serialize_history(doc: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": str(doc["_id"]),
        "segment_id": doc["segment_id"],
        "journey_id": doc["journey_id"],
        "window_id": doc.get("window_id"),
        "recorded_at": doc["recorded_at"],
        "health_score": float(doc["health_score"]),
        "condition": doc["condition"],
        "cluster_pattern": str(doc.get("cluster_pattern", "Unknown")),
        "spike_count": int(doc.get("spike_count", 0)),
        "avg_speed_kmh": float(doc.get("avg_speed_kmh", 0.0)),
        "acc_std": float(doc.get("acc_std", 0.0)),
        "acc_rms": float(doc.get("acc_rms", 0.0)),
        "gyro_std": float(doc.get("gyro_std", 0.0)),
        "scoring_source": str(doc.get("scoring_source", "ml_rf_kmeans_v1")),
    }


def _serialize_defect(doc: dict[str, Any]) -> dict[str, Any]:
    loc = doc.get("location") or {"type": "Point", "coordinates": [0.0, 0.0]}
    coords = loc.get("coordinates") or [0.0, 0.0]
    return {
        "defect_id": str(doc["_id"]),
        "segment_id": str(doc.get("segment_id", "")),
        "journey_id": str(doc["journey_id"]) if doc.get("journey_id") is not None else None,
        "location": {
            "type": "Point",
            "coordinates": [float(coords[0]), float(coords[1])],
        },
        "latitude": float(doc.get("latitude", coords[1])),
        "longitude": float(doc.get("longitude", coords[0])),
        "condition": str(doc.get("condition", "Moderate")),
        "cluster_pattern": str(doc.get("cluster_pattern", "Unknown")),
        "occurrence_count": int(doc.get("occurrence_count", 1)),
        "is_recurring": bool(doc.get("is_recurring", False)),
        "avg_severity_score": float(doc.get("avg_severity_score", 0.0)),
        "first_seen_at": _iso_str(doc.get("first_seen_at")),
        "last_seen_at": _iso_str(doc.get("last_seen_at")),
    }


@router.get("/segments", response_model=SegmentFeatureCollection)
async def list_segments(
    min_lat: Optional[float] = Query(default=None, ge=-90.0, le=90.0),
    max_lat: Optional[float] = Query(default=None, ge=-90.0, le=90.0),
    min_lon: Optional[float] = Query(default=None, ge=-180.0, le=180.0),
    max_lon: Optional[float] = Query(default=None, ge=-180.0, le=180.0),
    min_score: Optional[float] = Query(default=None, ge=0.0, le=100.0),
    max_score: Optional[float] = Query(default=None, ge=0.0, le=100.0),
    condition: Optional[str] = Query(default=None),
    priority_tier: Optional[str] = Query(default=None),
    date_from: Optional[datetime] = Query(default=None),
    date_to: Optional[datetime] = Query(default=None),
    limit: int = Query(default=1000, ge=1, le=5000),
) -> dict[str, Any]:
    """Return a valid GeoJSON FeatureCollection of road segments for MapLibre."""
    query: dict[str, Any] = {}

    if min_lat is not None or max_lat is not None:
        lat_filter: dict[str, float] = {}
        if min_lat is not None:
            lat_filter["$gte"] = min_lat
        if max_lat is not None:
            lat_filter["$lte"] = max_lat
        query["center_lat"] = lat_filter

    if min_lon is not None or max_lon is not None:
        lon_filter: dict[str, float] = {}
        if min_lon is not None:
            lon_filter["$gte"] = min_lon
        if max_lon is not None:
            lon_filter["$lte"] = max_lon
        query["center_lon"] = lon_filter

    if min_score is not None or max_score is not None:
        score_filter: dict[str, float] = {}
        if min_score is not None:
            score_filter["$gte"] = min_score
        if max_score is not None:
            score_filter["$lte"] = max_score
        query["health_score"] = score_filter

    if condition is not None:
        query["condition"] = condition

    if priority_tier is not None:
        query["priority_tier"] = priority_tier

    if date_from is not None or date_to is not None:
        date_filter: dict[str, datetime] = {}
        if date_from is not None:
            date_filter["$gte"] = _to_utc(date_from)
        if date_to is not None:
            date_filter["$lte"] = _to_utc(date_to)
        query["last_updated"] = date_filter

    db = get_db()
    cursor = db["road_segments"].find(query).limit(limit)
    docs = await cursor.to_list(length=None)

    features = []
    for doc in docs:
        seg = _serialize_segment(doc)
        features.append(
            {
                "type": "Feature",
                "geometry": seg["geometry"],
                "properties": {
                    "segment_id": seg["segment_id"],
                    "segment_key": seg["segment_key"],
                    "health_score": seg["health_score"],
                    "condition": seg["condition"],
                    "quality_label": seg["quality_label"],
                    "color_hex": seg["color_hex"],
                    "score_timeline": seg["score_timeline"],
                    "status_tag": seg["status_tag"],
                    "plain_english": seg["plain_english"],
                    "pass_count": seg["pass_count"],
                    "defect_count": seg["defect_count"],
                    "priority_score": seg["priority_score"],
                    "priority_tier": seg["priority_tier"],
                    "trend_label": seg["trend_label"],
                    "slope_per_day": seg["slope_per_day"],
                    "predicted_score_30d": seg["predicted_score_30d"],
                    "maintenance_status": seg["maintenance_status"],
                    "scheduled_date": seg["scheduled_date"],
                    "last_updated": seg["last_updated"],
                },
            }
        )
    return {
        "type": "FeatureCollection",
        "features": features,
    }


@router.get("/segments/{segment_id}/history", response_model=SegmentHistoryResponse)
async def get_segment_history(segment_id: str) -> dict[str, Any]:
    """Return full segment doc, chronological health history, LR forecast, and defects."""
    db = get_db()
    segment: dict[str, Any] | None = None

    if ObjectId.is_valid(segment_id):
        segment = await db["road_segments"].find_one({"_id": ObjectId(segment_id)})
    if segment is None:
        # Support lookup by segment_key as well as ObjectId
        segment = await db["road_segments"].find_one({"segment_key": segment_id})
    if segment is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Segment '{segment_id}' not found",
        )

    canonical_segment_id = str(segment["_id"])

    hist_cursor = (
        db["health_history"]
        .find({"segment_id": canonical_segment_id})
        .sort("recorded_at", ASCENDING)
    )
    history_docs = await hist_cursor.to_list(length=None)

    if history_docs:
        first_dt = _to_utc(history_docs[0]["recorded_at"])
        points = [
            (
                (_to_utc(h["recorded_at"]) - first_dt).total_seconds() / 86400.0,
                float(h["health_score"]),
            )
            for h in history_docs
        ]
        forecast = predict_deterioration(points, forecast_days=30)
    else:
        forecast = {
            "slope_per_day": float(segment.get("slope_per_day", 0.0)),
            "predicted_score_30d": float(
                segment.get("predicted_score_30d", segment.get("health_score", 0.0))
            ),
            "trend_label": str(segment.get("trend_label", "Stable")),
            "r2_score": segment.get("r2_score"),
        }

    # MongoDB forbids $near inside $or; run two separate queries and deduplicate by _id.
    defects_by_id: dict[str, dict[str, Any]] = {}

    exact_cursor = db["defects"].find({"segment_id": canonical_segment_id})
    for d in await exact_cursor.to_list(length=None):
        defects_by_id[str(d["_id"])] = d

    centroid = _extract_centroid_lon_lat(segment)
    if centroid is not None:
        c_lon, c_lat = centroid
        try:
            near_cursor = db["defects"].find(
                {
                    "location": {
                        "$near": {
                            "$geometry": {
                                "type": "Point",
                                "coordinates": [c_lon, c_lat],
                            },
                            "$maxDistance": 60,
                        }
                    }
                }
            )
            for d in await near_cursor.to_list(length=None):
                defects_by_id[str(d["_id"])] = d
        except Exception as exc:
            logger.warning(
                "Nearby defect $near query failed for segment %s: %s",
                canonical_segment_id,
                exc,
            )

    defect_docs = sorted(
        defects_by_id.values(),
        key=lambda d: int(d.get("occurrence_count", 1)),
        reverse=True,
    )

    serialized_seg = _serialize_segment(segment)
    if history_docs:
        serialized_seg["score_timeline"] = build_score_timeline(history_docs, max_points=24)
        verdict = generate_road_verdict(
            serialized_seg["health_score"],
            history_docs,
            forecast,
            serialized_seg["defect_count"],
        )
        serialized_seg["status_tag"] = verdict["status_tag"]
        serialized_seg["plain_english"] = verdict["plain_english"]
        serialized_seg["color_hex"] = score_to_continuous_hex(serialized_seg["health_score"])

    return {
        "segment": serialized_seg,
        "history": [_serialize_history(h) for h in history_docs],
        "forecast": forecast,
        "deterioration": forecast,
        "nearby_defects": [_serialize_defect(d) for d in defect_docs],
    }


@router.get("/defects", response_model=DefectFeatureCollection)
async def list_defects(
    recurring_only: bool = Query(default=False),
    min_occurrences: int = Query(default=1, ge=1),
    min_lat: Optional[float] = Query(default=None, ge=-90.0, le=90.0),
    max_lat: Optional[float] = Query(default=None, ge=-90.0, le=90.0),
    min_lon: Optional[float] = Query(default=None, ge=-180.0, le=180.0),
    max_lon: Optional[float] = Query(default=None, ge=-180.0, le=180.0),
) -> dict[str, Any]:
    """Return GeoJSON Point FeatureCollection of defect hotspots for markers & heatmap."""
    query: dict[str, Any] = {}

    if recurring_only:
        query["is_recurring"] = True
    if min_occurrences > 1:
        query["occurrence_count"] = {"$gte": min_occurrences}

    if min_lat is not None or max_lat is not None:
        lat_filter: dict[str, float] = {}
        if min_lat is not None:
            lat_filter["$gte"] = min_lat
        if max_lat is not None:
            lat_filter["$lte"] = max_lat
        query["latitude"] = lat_filter

    if min_lon is not None or max_lon is not None:
        lon_filter: dict[str, float] = {}
        if min_lon is not None:
            lon_filter["$gte"] = min_lon
        if max_lon is not None:
            lon_filter["$lte"] = max_lon
        query["longitude"] = lon_filter

    db = get_db()
    cursor = db["defects"].find(query).sort("occurrence_count", DESCENDING)
    docs = await cursor.to_list(length=None)

    features = []
    for doc in docs:
        serialized = _serialize_defect(doc)
        features.append(
            {
                "type": "Feature",
                "geometry": serialized["location"],
                "properties": {
                    "defect_id": serialized["defect_id"],
                    "segment_id": serialized["segment_id"],
                    "journey_id": serialized["journey_id"],
                    "condition": serialized["condition"],
                    "cluster_pattern": serialized["cluster_pattern"],
                    "occurrence_count": serialized["occurrence_count"],
                    "is_recurring": serialized["is_recurring"],
                    "avg_severity_score": serialized["avg_severity_score"],
                    "first_seen_at": serialized["first_seen_at"],
                    "last_seen_at": serialized["last_seen_at"],
                },
            }
        )
    return {
        "type": "FeatureCollection",
        "features": features,
    }


@router.get("/priority", response_model=PriorityListResponse)
async def get_priority_segments(
    tier: Optional[str] = Query(default=None),
    limit: int = Query(default=50, ge=1, le=500),
) -> dict[str, Any]:
    """Return road segments ranked by priority_score descending for authorities."""
    query: dict[str, Any] = {}
    if tier is not None:
        query["priority_tier"] = tier

    db = get_db()
    cursor = db["road_segments"].find(query)
    docs = await cursor.to_list(length=None)

    items = [_serialize_segment(doc) for doc in docs]
    items.sort(
        key=lambda item: (-item["priority_score"], item["health_score"], -item["defect_count"])
    )
    items = items[:limit]
    for rank, item in enumerate(items, start=1):
        item["rank"] = rank

    return {
        "count": len(items),
        "segments": items,
    }


@router.patch("/segments/{segment_id}/maintenance")
async def update_segment_maintenance(
    segment_id: str,
    payload: SegmentMaintenanceUpdateRequest,
    current_user: dict[str, Any] | None = Depends(optional_current_user),
) -> dict[str, Any]:
    """Update maintenance workflow status for a road segment (ObjectId or segment_key)."""
    db = get_db()
    segment: dict[str, Any] | None = None

    if ObjectId.is_valid(segment_id):
        segment = await db["road_segments"].find_one({"_id": ObjectId(segment_id)})
    if segment is None:
        segment = await db["road_segments"].find_one({"segment_key": segment_id})
    if segment is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Segment '{segment_id}' not found",
        )

    now_utc = datetime.now(timezone.utc)
    update_fields: dict[str, Any] = {
        "maintenance_status": payload.maintenance_status,
        "scheduled_date": payload.scheduled_date,
        "authority_notes": payload.authority_notes,
        "maintenance_updated_at": now_utc,
    }
    if current_user is not None:
        update_fields["maintenance_updated_by"] = current_user.get("email")

    await db["road_segments"].update_one(
        {"_id": segment["_id"]},
        {"$set": update_fields},
    )
    segment.update(update_fields)
    return _serialize_segment(segment)
