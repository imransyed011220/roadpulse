from __future__ import annotations

import csv
import io
from datetime import datetime, timezone
from typing import Any

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from pymongo import ASCENDING, DESCENDING

from app.database import get_db
from app.schemas.journey import (
    JourneyListResponse,
    JourneyStartRequest,
    JourneyStartResponse,
    JourneyStopRequest,
    JourneySummaryResponse,
)
from app.schemas.sensor import BatchIngestionResponse, SensorBatchRequest
from app.services.ingestion import process_sensor_batch
from app.services.ml_engine import SCORING_SOURCE
from app.services.scoring import CONDITION_SEVERITY_RANK
from app.utils.auth import optional_current_user
from app.utils.geo import haversine_km

router = APIRouter(prefix="/api/journeys", tags=["journeys"])


def _parse_object_id(value: str, label: str = "journey_id") -> ObjectId:
    if not ObjectId.is_valid(value):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid {label}: '{value}'",
        )
    return ObjectId(value)


def _serialize_journey(doc: dict[str, Any]) -> dict[str, Any]:
    duration = doc.get("duration_sec", doc.get("duration_seconds"))
    return {
        "id": str(doc["_id"]),
        "user_id": doc.get("user_id"),
        "device_id": doc["device_id"],
        "vehicle_type": doc.get("vehicle_type", "2-wheeler"),
        "label_mode": bool(doc.get("label_mode", False)),
        "status": doc.get("status", "active"),
        "notes": doc.get("notes"),
        "started_at": doc["started_at"],
        "ended_at": doc.get("ended_at"),
        "duration_sec": duration,
        "duration_seconds": duration,
        "distance_km": doc.get("distance_km"),
        "avg_health_score": doc.get("avg_health_score"),
        "min_health_score": doc.get("min_health_score"),
        "worst_condition": doc.get("worst_condition"),
        "condition_breakdown": doc.get("condition_breakdown") or {},
        "defects_detected": int(doc.get("defects_detected", 0)),
        "scoring_source": doc.get("scoring_source"),
        "batch_count": int(doc.get("batch_count", 0)),
        "sample_count": int(doc.get("sample_count", 0)),
        "window_count": int(doc.get("window_count", 0)),
    }


def _serialize_window(doc: dict[str, Any]) -> dict[str, Any]:
    out = dict(doc)
    out["id"] = str(out.pop("_id"))
    return out


async def _get_journey_or_404(journey_id: str) -> dict[str, Any]:
    oid = _parse_object_id(journey_id, "journey_id")
    db = get_db()
    journey = await db["journeys"].find_one({"_id": oid})
    if journey is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Journey '{journey_id}' not found",
        )
    return journey


@router.post(
    "/start",
    response_model=JourneyStartResponse,
    status_code=status.HTTP_201_CREATED,
)
async def start_journey(
    payload: JourneyStartRequest,
    current_user: dict[str, Any] | None = Depends(optional_current_user),
) -> dict[str, Any]:
    """Create a new active journey document."""
    db = get_db()
    started_at = datetime.now(timezone.utc)

    journey_doc = {
        "user_id": str(current_user["_id"]) if current_user is not None else None,
        "device_id": payload.device_id.strip(),
        "vehicle_type": payload.vehicle_type,
        "label_mode": payload.label_mode,
        "notes": payload.notes,
        "status": "active",
        "started_at": started_at,
        "ended_at": None,
        "duration_seconds": None,
        "distance_km": None,
        "avg_health_score": None,
        "worst_condition": None,
        "batch_count": 0,
        "sample_count": 0,
        "window_count": 0,
    }
    result = await db["journeys"].insert_one(journey_doc)
    return {
        "journey_id": str(result.inserted_id),
        "status": "active",
        "device_id": journey_doc["device_id"],
        "vehicle_type": journey_doc["vehicle_type"],
        "label_mode": journey_doc["label_mode"],
        "started_at": started_at,
    }


@router.post("/{journey_id}/batches", response_model=BatchIngestionResponse)
async def ingest_batch(
    journey_id: str,
    payload: SensorBatchRequest,
) -> dict[str, Any]:
    """Validate and process an idempotent batch of sensor samples for a journey."""
    journey = await _get_journey_or_404(journey_id)
    if journey.get("status") == "completed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot ingest batches into a completed journey",
        )

    db = get_db()
    return await process_sensor_batch(db, journey=journey, batch=payload)


@router.post("/{journey_id}/stop", response_model=JourneySummaryResponse)
async def stop_journey(
    journey_id: str,
    payload: JourneyStopRequest | None = None,
) -> dict[str, Any]:
    """Mark a journey completed and compute summary duration, distance, and health stats."""
    journey = await _get_journey_or_404(journey_id)
    db = get_db()

    ended_at = datetime.now(timezone.utc)
    started_at: datetime = journey["started_at"]
    if started_at.tzinfo is None:
        started_at = started_at.replace(tzinfo=timezone.utc)

    duration_seconds = round(max(0.0, (ended_at - started_at).total_seconds()), 2)

    cursor = (
        db["sensor_windows"]
        .find({"journey_id": journey_id})
        .sort("window_start", ASCENDING)
    )
    windows = await cursor.to_list(length=None)

    # Approximate Haversine distance across ordered geolocated windows
    coords = [
        (w["center_lat"], w["center_lon"])
        for w in windows
        if w.get("center_lat") is not None and w.get("center_lon") is not None
    ]
    distance_km = 0.0
    for idx in range(1, len(coords)):
        lat1, lon1 = coords[idx - 1]
        lat2, lon2 = coords[idx]
        distance_km += haversine_km(lat1, lon1, lat2, lon2)
    distance_km = round(distance_km, 4)

    # Aggregate health score, min score, condition breakdown, worst condition, defects
    scores = [
        float(w.get("health_score", w["provisional_score"]))
        for w in windows
        if w.get("health_score") is not None or w.get("provisional_score") is not None
    ]
    avg_health_score = round(sum(scores) / len(scores), 2) if scores else None
    min_health_score = round(min(scores), 2) if scores else None

    condition_breakdown = {"Normal": 0, "Mild": 0, "Moderate": 0, "Severe": 0}
    worst_condition: str | None = None
    worst_rank = -1
    defects_detected = 0

    for w in windows:
        if w.get("is_defect_window"):
            defects_detected += 1
        cond = w.get("condition")
        if cond in condition_breakdown:
            condition_breakdown[cond] += 1
        if cond is not None:
            rank = CONDITION_SEVERITY_RANK.get(cond, -1)
            if rank > worst_rank:
                worst_rank = rank
                worst_condition = cond

    scoring_source = windows[-1].get("scoring_source", SCORING_SOURCE) if windows else SCORING_SOURCE

    update_fields: dict[str, Any] = {
        "status": "completed",
        "ended_at": ended_at,
        "duration_sec": duration_seconds,
        "duration_seconds": duration_seconds,
        "distance_km": distance_km,
        "avg_health_score": avg_health_score,
        "min_health_score": min_health_score,
        "worst_condition": worst_condition,
        "condition_breakdown": condition_breakdown,
        "defects_detected": defects_detected,
        "scoring_source": scoring_source,
    }
    if payload is not None and payload.notes is not None:
        update_fields["notes"] = payload.notes

    await db["journeys"].update_one({"_id": journey["_id"]}, {"$set": update_fields})
    journey.update(update_fields)
    return _serialize_journey(journey)


@router.get("", response_model=JourneyListResponse)
async def list_journeys(
    limit: int = Query(default=20, ge=1, le=200),
    skip: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    """List recent journeys newest-first with pagination."""
    db = get_db()
    total = await db["journeys"].count_documents({})
    cursor = (
        db["journeys"]
        .find({})
        .sort("started_at", DESCENDING)
        .skip(skip)
        .limit(limit)
    )
    docs = await cursor.to_list(length=None)
    return {
        "total": total,
        "limit": limit,
        "skip": skip,
        "journeys": [_serialize_journey(d) for d in docs],
    }


@router.get("/{journey_id}")
async def get_journey_detail(journey_id: str) -> dict[str, Any]:
    """Return journey metadata and its ordered sensor windows for route replay."""
    journey = await _get_journey_or_404(journey_id)
    db = get_db()

    cursor = (
        db["sensor_windows"]
        .find({"journey_id": journey_id})
        .sort([("window_start", ASCENDING), ("window_index", ASCENDING)])
    )
    windows = await cursor.to_list(length=None)

    return {
        "journey": _serialize_journey(journey),
        "windows": [_serialize_window(w) for w in windows],
    }


@router.get("/{journey_id}/export-csv")
async def export_journey_csv(journey_id: str) -> StreamingResponse:
    """Stream raw sensor samples (with label column) from raw_batches as a CSV file."""
    await _get_journey_or_404(journey_id)
    db = get_db()

    cursor = (
        db["raw_batches"]
        .find({"journey_id": journey_id})
        .sort("received_at", ASCENDING)
    )
    batches = await cursor.to_list(length=None)
    if not batches:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No raw batches found for this journey (ensure label_mode=True when starting)",
        )

    columns = [
        "journey_id",
        "batch_id",
        "label",
        "timestamp",
        "latitude",
        "longitude",
        "accuracy_m",
        "speed_mps",
        "acc_x",
        "acc_y",
        "acc_z",
        "gyro_x",
        "gyro_y",
        "gyro_z",
    ]

    def _csv_generator():
        buffer = io.StringIO()
        writer = csv.DictWriter(buffer, fieldnames=columns)
        writer.writeheader()
        yield buffer.getvalue()
        buffer.seek(0)
        buffer.truncate(0)

        for batch_doc in batches:
            batch_id = batch_doc.get("batch_id", "")
            label = batch_doc.get("label") or ""
            for sample in batch_doc.get("samples", []):
                ts = sample.get("timestamp")
                ts_str = ts.isoformat() if isinstance(ts, datetime) else str(ts or "")
                writer.writerow(
                    {
                        "journey_id": journey_id,
                        "batch_id": batch_id,
                        "label": label,
                        "timestamp": ts_str,
                        "latitude": sample.get("latitude"),
                        "longitude": sample.get("longitude"),
                        "accuracy_m": sample.get("accuracy_m"),
                        "speed_mps": sample.get("speed_mps"),
                        "acc_x": sample.get("acc_x"),
                        "acc_y": sample.get("acc_y"),
                        "acc_z": sample.get("acc_z"),
                        "gyro_x": sample.get("gyro_x"),
                        "gyro_y": sample.get("gyro_y"),
                        "gyro_z": sample.get("gyro_z"),
                    }
                )
            yield buffer.getvalue()
            buffer.seek(0)
            buffer.truncate(0)

    filename = f"journey_{journey_id}_raw.csv"
    return StreamingResponse(
        _csv_generator(),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.delete("/{journey_id}")
async def delete_journey(journey_id: str) -> dict[str, Any]:
    """Delete a journey along with its associated sensor_windows and raw_batches."""
    journey = await _get_journey_or_404(journey_id)
    db = get_db()

    win_res = await db["sensor_windows"].delete_many({"journey_id": journey_id})
    raw_res = await db["raw_batches"].delete_many({"journey_id": journey_id})
    await db["journeys"].delete_one({"_id": journey["_id"]})

    return {
        "deleted": True,
        "journey_id": journey_id,
        "deleted_windows": win_res.deleted_count,
        "deleted_raw_batches": raw_res.deleted_count,
    }
