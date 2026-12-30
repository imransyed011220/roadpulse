from __future__ import annotations

import logging
import math
from datetime import datetime, timezone
from typing import Any

from pymongo import DESCENDING
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import DuplicateKeyError

from app.schemas.sensor import SensorBatchRequest
from app.services.ml_engine import SCORING_SOURCE, predict_window
from app.services.preprocessing import extract_windows_from_batch, parse_timestamp
from app.services.scoring import (
    CONDITION_SEVERITY_RANK,
    build_score_timeline,
    compute_repair_priority,
    compute_time_weighted_health,
    compute_window_health_score,
    generate_road_verdict,
    predict_deterioration,
    score_to_continuous_hex,
    score_to_quality_and_color,
)
from app.utils.geo import compute_segment_grid, haversine_km

logger = logging.getLogger(__name__)

DEFECT_CLUSTER_RADIUS_M = 20
HISTORY_RECOMPUTE_LIMIT = 500
SHORT_SEGMENT_HALF_LEN_M = 12.5  # ~25 m total vector length for visible MapLibre lines


def _build_segment_linestring(window_doc: dict[str, Any]) -> dict[str, Any]:
    """Build a valid GeoJSON LineString geometry (~25m minimum visible length)."""
    center_lat = float(window_doc["center_lat"])
    center_lon = float(window_doc["center_lon"])
    start_lat = window_doc.get("start_lat")
    start_lon = window_doc.get("start_lon")
    end_lat = window_doc.get("end_lat")
    end_lon = window_doc.get("end_lon")

    if (
        start_lat is not None
        and start_lon is not None
        and end_lat is not None
        and end_lon is not None
    ):
        dist_m = haversine_km(start_lat, start_lon, end_lat, end_lon) * 1000.0
        if dist_m >= 2.0:
            return {
                "type": "LineString",
                "coordinates": [
                    [round(float(start_lon), 7), round(float(start_lat), 7)],
                    [round(float(end_lon), 7), round(float(end_lat), 7)],
                ],
            }

    cos_lat = max(0.1, math.cos(math.radians(center_lat)))
    d_lon = SHORT_SEGMENT_HALF_LEN_M / (111_320.0 * cos_lat)
    return {
        "type": "LineString",
        "coordinates": [
            [round(center_lon - d_lon, 7), round(center_lat, 7)],
            [round(center_lon + d_lon, 7), round(center_lat, 7)],
        ],
    }


def _to_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


async def _track_recurring_defect(
    db: AsyncDatabase,
    *,
    segment_id: str,
    journey_id: str,
    window_doc: dict[str, Any],
) -> None:
    """Upsert a defect hotspot using MongoDB $near (2dsphere, 20m radius)."""
    lat = float(window_doc["center_lat"])
    lon = float(window_doc["center_lon"])
    recorded_at = _to_utc(window_doc["window_end"])
    severity_score = round(max(0.0, 100.0 - float(window_doc["health_score"])), 2)
    condition = str(window_doc["condition"])
    cluster_pattern = str(window_doc.get("cluster_pattern", "Unknown"))

    point_geojson = {
        "type": "Point",
        "coordinates": [round(lon, 7), round(lat, 7)],
    }

    existing = await db["defects"].find_one(
        {
            "location": {
                "$near": {
                    "$geometry": point_geojson,
                    "$maxDistance": DEFECT_CLUSTER_RADIUS_M,
                }
            }
        }
    )

    if existing is not None:
        old_occ = int(existing.get("occurrence_count", 1))
        new_occ = old_occ + 1
        old_avg_sev = float(existing.get("avg_severity_score", severity_score))
        new_avg_sev = round(((old_avg_sev * old_occ) + severity_score) / new_occ, 2)

        old_cond = str(existing.get("condition", condition))
        worst_cond = (
            condition
            if CONDITION_SEVERITY_RANK.get(condition, 0)
            >= CONDITION_SEVERITY_RANK.get(old_cond, 0)
            else old_cond
        )

        await db["defects"].update_one(
            {"_id": existing["_id"]},
            {
                "$set": {
                    "occurrence_count": new_occ,
                    "is_recurring": new_occ >= 2,
                    "last_seen_at": recorded_at,
                    "avg_severity_score": new_avg_sev,
                    "condition": worst_cond,
                    "cluster_pattern": cluster_pattern,
                    "segment_id": segment_id,
                }
            },
        )
    else:
        await db["defects"].insert_one(
            {
                "location": point_geojson,
                "latitude": round(lat, 7),
                "longitude": round(lon, 7),
                "segment_id": segment_id,
                "journey_id": journey_id,
                "condition": condition,
                "cluster_pattern": cluster_pattern,
                "occurrence_count": 1,
                "is_recurring": False,
                "avg_severity_score": severity_score,
                "first_seen_at": recorded_at,
                "last_seen_at": recorded_at,
                "scoring_source": SCORING_SOURCE,
            }
        )


async def _upsert_segment_and_log_history(
    db: AsyncDatabase,
    *,
    journey_id: str,
    window_id: str,
    window_doc: dict[str, Any],
) -> None:
    """Upsert a ~40m road segment, append health_history, recompute trends & defects."""
    segment_key, cell_lat, cell_lon = compute_segment_grid(
        window_doc["center_lat"],
        window_doc["center_lon"],
    )
    geometry = _build_segment_linestring(window_doc)
    score = float(window_doc["health_score"])
    condition = str(window_doc["condition"])
    recorded_at = _to_utc(window_doc["window_end"])
    is_defect = bool(window_doc.get("is_defect_window", False))

    existing = await db["road_segments"].find_one({"segment_key": segment_key})
    if existing is None:
        quality_label, _ = score_to_quality_and_color(score)
        color_hex = score_to_continuous_hex(score)
        init_defect_count = 1 if is_defect else 0
        init_priority, init_tier = compute_repair_priority(
            health_score=score,
            defect_frequency=init_defect_count,
            slope_per_day=0.0,
        )
        init_verdict = generate_road_verdict(
            score,
            [{"recorded_at": recorded_at, "health_score": score}],
            {"trend_label": "Stable", "predicted_score_30d": score},
            init_defect_count,
        )
        segment_doc = {
            "segment_key": segment_key,
            "geometry": geometry,
            "center_lat": cell_lat,
            "center_lon": cell_lon,
            "health_score": score,
            "condition": condition,
            "latest_condition": condition,
            "quality_label": quality_label,
            "color_hex": color_hex,
            "score_timeline": [{"t": recorded_at.isoformat(), "score": round(score, 1)}],
            "status_tag": init_verdict["status_tag"],
            "plain_english": init_verdict["plain_english"],
            "pass_count": 1,
            "defect_count": init_defect_count,
            "priority_score": init_priority,
            "priority_tier": init_tier,
            "trend_label": "Stable",
            "slope_per_day": 0.0,
            "predicted_score_30d": score,
            "r2_score": None,
            "scoring_source": SCORING_SOURCE,
            "created_at": recorded_at,
            "last_updated": recorded_at,
        }
        try:
            insert_res = await db["road_segments"].insert_one(segment_doc)
            segment_id = str(insert_res.inserted_id)
            segment_oid = insert_res.inserted_id
            old_pass_count = 0
            old_defect_count = 0
        except DuplicateKeyError:
            existing = await db["road_segments"].find_one({"segment_key": segment_key})
            if existing is None:
                raise
            segment_id = str(existing["_id"])
            segment_oid = existing["_id"]
            old_pass_count = int(existing.get("pass_count", 0))
            old_defect_count = int(existing.get("defect_count", 0))
    else:
        segment_id = str(existing["_id"])
        segment_oid = existing["_id"]
        old_pass_count = int(existing.get("pass_count", 0))
        old_defect_count = int(existing.get("defect_count", 0))

    # Append health history snapshot
    await db["health_history"].insert_one(
        {
            "segment_id": segment_id,
            "journey_id": journey_id,
            "window_id": window_id,
            "recorded_at": recorded_at,
            "health_score": score,
            "condition": condition,
            "cluster_pattern": window_doc.get("cluster_pattern", "Unknown"),
            "spike_count": int(window_doc.get("spike_count", 0)),
            "avg_speed_kmh": float(window_doc.get("avg_speed_kmh", 0.0)),
            "acc_std": float(window_doc.get("acc_std", 0.0)),
            "acc_rms": float(window_doc.get("acc_rms", 0.0)),
            "gyro_std": float(window_doc.get("gyro_std", 0.0)),
            "scoring_source": SCORING_SOURCE,
        }
    )

    # Recompute live segment health (time-weighted), deterioration forecast, and priority
    hist_cursor = (
        db["health_history"]
        .find({"segment_id": segment_id})
        .sort("recorded_at", DESCENDING)
        .limit(HISTORY_RECOMPUTE_LIMIT)
    )
    recent_history = await hist_cursor.to_list(length=None)
    recent_history.sort(key=lambda h: _to_utc(h["recorded_at"]))

    live_score = compute_time_weighted_health(recent_history)
    quality_label, _ = score_to_quality_and_color(live_score)
    color_hex = score_to_continuous_hex(live_score)

    first_dt = _to_utc(recent_history[0]["recorded_at"])
    history_points = [
        (
            (_to_utc(h["recorded_at"]) - first_dt).total_seconds() / 86400.0,
            float(h["health_score"]),
        )
        for h in recent_history
    ]
    deterioration = predict_deterioration(history_points, forecast_days=30)

    new_pass_count = old_pass_count + 1
    new_defect_count = old_defect_count + (1 if is_defect else 0)
    priority_score, priority_tier = compute_repair_priority(
        health_score=live_score,
        defect_frequency=new_defect_count,
        slope_per_day=float(deterioration["slope_per_day"] or 0.0),
    )
    score_timeline = build_score_timeline(recent_history, max_points=24)
    verdict = generate_road_verdict(
        live_score,
        recent_history,
        deterioration,
        new_defect_count,
    )

    await db["road_segments"].update_one(
        {"_id": segment_oid},
        {
            "$set": {
                "geometry": geometry,
                "health_score": live_score,
                "condition": condition,
                "latest_condition": condition,
                "quality_label": quality_label,
                "color_hex": color_hex,
                "score_timeline": score_timeline,
                "status_tag": verdict["status_tag"],
                "plain_english": verdict["plain_english"],
                "pass_count": new_pass_count,
                "defect_count": new_defect_count,
                "priority_score": priority_score,
                "priority_tier": priority_tier,
                "trend_label": deterioration["trend_label"],
                "slope_per_day": deterioration["slope_per_day"],
                "predicted_score_30d": deterioration["predicted_score_30d"],
                "r2_score": deterioration["r2_score"],
                "scoring_source": SCORING_SOURCE,
                "last_updated": recorded_at,
            }
        },
    )

    # Recurring defect hotspot tracking
    if is_defect:
        await _track_recurring_defect(
            db,
            segment_id=segment_id,
            journey_id=journey_id,
            window_doc=window_doc,
        )


async def process_sensor_batch(
    db: AsyncDatabase,
    *,
    journey: dict[str, Any],
    batch: SensorBatchRequest,
) -> dict[str, Any]:
    """Process a sensor batch idempotently through preprocessing -> ML -> scoring."""
    journey_id = str(journey["_id"])
    batch_id = batch.batch_id
    label_mode = bool(journey.get("label_mode", False))

    existing_window = await db["sensor_windows"].find_one(
        {"journey_id": journey_id, "batch_id": batch_id},
        {"_id": 1},
    )
    existing_raw = await db["raw_batches"].find_one(
        {"journey_id": journey_id, "batch_id": batch_id},
        {"_id": 1},
    )
    if existing_window is not None or existing_raw is not None:
        return {
            "journey_id": journey_id,
            "batch_id": batch_id,
            "duplicate": True,
            "sample_count": len(batch.samples),
            "window_count": 0,
            "geolocated_window_count": 0,
            "segments_updated": 0,
            "defects_detected": 0,
            "raw_batch_saved": existing_raw is not None,
            "avg_health_score": None,
            "avg_provisional_score": None,
            "scoring_source": SCORING_SOURCE,
        }

    # Preserve raw samples for labeled training exports
    raw_batch_saved = False
    if label_mode:
        parsed_raw = sorted(
            ((parse_timestamp(s.timestamp), s) for s in batch.samples),
            key=lambda pair: pair[0],
        )
        raw_now = datetime.now(timezone.utc)
        raw_doc = {
            "journey_id": journey_id,
            "batch_id": batch_id,
            "label": batch.label,
            "sample_count": len(parsed_raw),
            "created_at": raw_now,
            "received_at": raw_now,
            "samples": [
                {
                    "timestamp": dt,
                    "latitude": s.latitude,
                    "longitude": s.longitude,
                    "accuracy_m": s.accuracy_m,
                    "speed_mps": s.speed_mps,
                    "acc_x": s.acc_x,
                    "acc_y": s.acc_y,
                    "acc_z": s.acc_z,
                    "gyro_x": s.gyro_x,
                    "gyro_y": s.gyro_y,
                    "gyro_z": s.gyro_z,
                }
                for dt, s in parsed_raw
            ],
        }
        try:
            await db["raw_batches"].insert_one(raw_doc)
            raw_batch_saved = True
        except DuplicateKeyError:
            return {
                "journey_id": journey_id,
                "batch_id": batch_id,
                "duplicate": True,
                "sample_count": len(batch.samples),
                "window_count": 0,
                "geolocated_window_count": 0,
                "segments_updated": 0,
                "defects_detected": 0,
                "raw_batch_saved": True,
                "avg_health_score": None,
                "avg_provisional_score": None,
                "scoring_source": SCORING_SOURCE,
            }

    # Phase 4 pipeline: preprocessing -> ML inference -> health scoring
    extracted_windows = extract_windows_from_batch(batch.samples)
    window_docs: list[dict[str, Any]] = []
    now_utc = datetime.now(timezone.utc)

    for win in extracted_windows:
        prediction = predict_window(win)
        health_score = compute_window_health_score(
            class_probs=prediction["class_probs"],
            spike_count=int(win["spike_count"]),
        )
        quality_label, color_hex = score_to_quality_and_color(health_score)

        window_docs.append(
            {
                "journey_id": journey_id,
                "batch_id": batch_id,
                "window_index": win["window_index"],
                "window_start": win["window_start"],
                "window_end": win["window_end"],
                "sample_count": win["sample_count"],
                "acc_mean": win["acc_mean"],
                "acc_std": win["acc_std"],
                "acc_rms": win["acc_rms"],
                "acc_max": win["acc_max"],
                "acc_p2p": win["acc_p2p"],
                "acc_kurtosis": win["acc_kurtosis"],
                "acc_energy": win["acc_energy"],
                "spike_count": win["spike_count"],
                "gyro_mean": win["gyro_mean"],
                "gyro_std": win["gyro_std"],
                "gyro_rms": win["gyro_rms"],
                "gyro_max": win["gyro_max"],
                "avg_speed_kmh": win["avg_speed_kmh"],
                "is_stationary": win["is_stationary"],
                "center_lat": win["center_lat"],
                "center_lon": win["center_lon"],
                "start_lat": win["start_lat"],
                "start_lon": win["start_lon"],
                "end_lat": win["end_lat"],
                "end_lon": win["end_lon"],
                "label": batch.label,
                "health_score": health_score,
                "provisional_score": health_score,  # compatibility alias
                "condition": prediction["condition"],
                "confidence": prediction["confidence"],
                "class_probs": prediction["class_probs"],
                "cluster_id": prediction["cluster_id"],
                "cluster_pattern": prediction["cluster_pattern"],
                "is_defect_window": prediction["is_defect_window"],
                "quality_label": quality_label,
                "color_hex": color_hex,
                "scoring_source": SCORING_SOURCE,
                "created_at": now_utc,
            }
        )

    try:
        insert_result = await db["sensor_windows"].insert_many(window_docs)
    except DuplicateKeyError:
        return {
            "journey_id": journey_id,
            "batch_id": batch_id,
            "duplicate": True,
            "sample_count": len(batch.samples),
            "window_count": 0,
            "geolocated_window_count": 0,
            "segments_updated": 0,
            "defects_detected": 0,
            "raw_batch_saved": raw_batch_saved,
            "avg_health_score": None,
            "avg_provisional_score": None,
            "scoring_source": SCORING_SOURCE,
        }

    geolocated_window_count = 0
    segments_updated = 0
    defects_detected = 0

    for inserted_id, window_doc in zip(insert_result.inserted_ids, window_docs):
        if window_doc["is_defect_window"]:
            defects_detected += 1

        has_gps = (
            window_doc["center_lat"] is not None
            and window_doc["center_lon"] is not None
        )
        if has_gps:
            geolocated_window_count += 1
        if has_gps and not window_doc["is_stationary"]:
            await _upsert_segment_and_log_history(
                db,
                journey_id=journey_id,
                window_id=str(inserted_id),
                window_doc=window_doc,
            )
            segments_updated += 1

    await db["journeys"].update_one(
        {"_id": journey["_id"]},
        {
            "$inc": {
                "batch_count": 1,
                "sample_count": len(batch.samples),
                "window_count": len(window_docs),
            }
        },
    )

    scores = [float(w["health_score"]) for w in window_docs]
    avg_score = round(sum(scores) / len(scores), 2) if scores else None

    return {
        "journey_id": journey_id,
        "batch_id": batch_id,
        "duplicate": False,
        "sample_count": len(batch.samples),
        "window_count": len(window_docs),
        "geolocated_window_count": geolocated_window_count,
        "segments_updated": segments_updated,
        "defects_detected": defects_detected,
        "raw_batch_saved": raw_batch_saved,
        "avg_health_score": avg_score,
        "avg_provisional_score": avg_score,
        "scoring_source": SCORING_SOURCE,
    }
