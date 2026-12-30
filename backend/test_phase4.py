"""End-to-end verification script for the Phase 4 ML-powered RoadPulse backend.

Tests the live FastAPI server at http://127.0.0.1:8000 (override via --base-url):
  1. GET /api/health confirms database == 'connected' AND ml_models_loaded == True
  2. Journey 1: smooth -> rough (shocks/spikes) -> smooth 5s @ 25 Hz batches,
     verifying scoring_source == 'ml_rf_kmeans_v1' and real RF/K-Means outputs
  3. Journey 2: second pass over exact same rough coordinates to verify recurring
     defect detection (is_recurring == True, occurrence_count >= 2) and multi-point
     health_history
  4. Stop both journeys & verify /api/segments (LineString GeoJSON),
     /api/segments/{id}/history (deterioration object), /api/defects, /api/priority,
     and /api/analytics/overview
  5. Cleanup synthetic test documents in MongoDB Atlas unless --keep is passed

Usage:
    python backend/test_phase4.py
    python backend/test_phase4.py --keep
"""

from __future__ import annotations

import argparse
import math
import os
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import certifi
import httpx
from dotenv import load_dotenv
from pymongo import MongoClient

BACKEND_DIR = Path(__file__).resolve().parent
ENV_FILE = BACKEND_DIR / ".env"
DEFAULT_BASE_URL = "http://127.0.0.1:8000"

# Isolated synthetic coordinates (unused area near Hyderabad outskirts)
BASE_LAT = 17.5021
BASE_LON = 78.7921
SPEED_MPS = 9.0  # 32.4 km/h (> 5 km/h stationary filter)
LAT_STEP_PER_SAMPLE = (SPEED_MPS / 110_670.0) * 0.04  # 25 Hz (40 ms)


class Runner:
    def __init__(self) -> None:
        self.passed = 0
        self.failed = 0

    def ok(self, name: str, detail: str = "") -> None:
        self.passed += 1
        suffix = f" ({detail})" if detail else ""
        print(f"[PASS] {name}{suffix}")

    def fail(self, name: str, detail: str = "") -> None:
        self.failed += 1
        suffix = f" ({detail})" if detail else ""
        print(f"[FAIL] {name}{suffix}")


def _build_batch(
    batch_id: str,
    start_time: datetime,
    start_sample_idx: int,
    rough: bool,
    n_samples: int = 125,
) -> dict[str, Any]:
    """Generate a 5-second, 25 Hz (125-sample) batch in Expo units (g, rad/s, m/s)."""
    samples: list[dict[str, Any]] = []
    for i in range(n_samples):
        g_idx = start_sample_idx + i
        t = start_time + timedelta(milliseconds=i * 40)
        lat = round(BASE_LAT + g_idx * LAT_STEP_PER_SAMPLE, 7)
        lon = round(BASE_LON, 7)

        if rough:
            # Strong pothole / speed-bump waveform matching Severe/High-Shock profile
            shock = 0.95 * math.sin(i * 0.85) + 0.55 * math.cos(i * 1.9)
            if i % 15 in (3, 4, 5):
                shock += 1.25
            acc_x = round(0.32 * math.sin(i * 1.3), 5)
            acc_y = round(0.36 * math.cos(i * 1.1), 5)
            acc_z = round(1.0 + shock, 5)
            gyro_x = round(0.65 * math.sin(i * 0.95), 5)
            gyro_y = round(0.58 * math.cos(i * 1.2), 5)
            gyro_z = round(0.25 * math.sin(i * 0.6), 5)
        else:
            # Smooth asphalt road (~1.0 g resting, tiny vibration)
            acc_x = round(0.015 * math.sin(i * 0.35), 5)
            acc_y = round(0.012 * math.cos(i * 0.25), 5)
            acc_z = round(1.0 + 0.025 * math.sin(i * 0.4), 5)
            gyro_x = round(0.01 * math.sin(i * 0.3), 5)
            gyro_y = round(0.008 * math.cos(i * 0.25), 5)
            gyro_z = round(0.005 * math.sin(i * 0.2), 5)

        samples.append(
            {
                "timestamp": t.isoformat(),
                "latitude": lat,
                "longitude": lon,
                "accuracy_m": 5.0,
                "speed_mps": SPEED_MPS,
                "acc_x": acc_x,
                "acc_y": acc_y,
                "acc_z": acc_z,
                "gyro_x": gyro_x,
                "gyro_y": gyro_y,
                "gyro_z": gyro_z,
            }
        )

    return {
        "batch_id": batch_id,
        "label": "Severe" if rough else "Normal",
        "samples": samples,
    }


def _cleanup_atlas(journey_ids: list[str]) -> tuple[int, int, int]:
    """Delete test segments, health_history, and defects associated with test journeys."""
    if not ENV_FILE.exists():
        return 0, 0, 0
    load_dotenv(ENV_FILE)
    uri = os.getenv("MONGODB_URI")
    db_name = os.getenv("MONGODB_DB_NAME", "roadpulse")
    if not uri:
        return 0, 0, 0

    client = MongoClient(uri, tlsCAFile=certifi.where(), serverSelectionTimeoutMS=8000)
    try:
        db = client[db_name]
        hist_docs = list(
            db["health_history"].find(
                {"journey_id": {"$in": journey_ids}},
                {"segment_id": 1},
            )
        )
        segment_ids = sorted({str(d["segment_id"]) for d in hist_docs if d.get("segment_id")})

        hist_res = db["health_history"].delete_many({"journey_id": {"$in": journey_ids}})
        def_res = db["defects"].delete_many(
            {
                "$or": [
                    {"journey_id": {"$in": journey_ids}},
                    {"segment_id": {"$in": segment_ids}},
                ]
            }
        )

        # Remove segments that now have no remaining health_history
        deleted_segments = 0
        from bson import ObjectId

        for sid in segment_ids:
            remaining = db["health_history"].count_documents({"segment_id": sid})
            if remaining == 0 and ObjectId.is_valid(sid):
                res = db["road_segments"].delete_one({"_id": ObjectId(sid)})
                deleted_segments += res.deleted_count

        return deleted_segments, hist_res.deleted_count, def_res.deleted_count
    finally:
        client.close()


def _read_json_or_fail(runner: Runner, step: str, response: httpx.Response) -> dict[str, Any] | None:
    if response.status_code != 200:
        snippet = response.text[:300].replace("\n", " ")
        runner.fail(step, f"HTTP {response.status_code}: {snippet}")
        return None
    try:
        return response.json()
    except Exception:
        snippet = response.text[:300].replace("\n", " ")
        runner.fail(step, f"Invalid JSON (HTTP {response.status_code}): {snippet}")
        return None


def run_tests(base_url: str, keep: bool) -> int:
    runner = Runner()
    journey_ids: list[str] = []

    with httpx.Client(base_url=base_url, timeout=20.0) as client:
        # 1. GET /api/health
        try:
            r = client.get("/api/health")
            body = r.json()
            if (
                r.status_code == 200
                and body.get("database") == "connected"
                and body.get("ml_models_loaded") is True
            ):
                runner.ok(
                    "1. GET /api/health",
                    f"db={body.get('db_name')}, ml_models_loaded=True, source={body.get('scoring_source')}",
                )
            else:
                runner.fail("1. GET /api/health", f"status={r.status_code}, body={body}")
                print("\nAborting: ensure uvicorn is restarted with updated Phase 4 code.")
                return 1
        except Exception as exc:
            runner.fail("1. GET /api/health", str(exc))
            return 1

        # 2. Journey 1: smooth -> rough -> smooth (3 x 5s @ 25 Hz)
        j1_id: str | None = None
        try:
            r = client.post(
                "/api/journeys/start",
                json={
                    "device_id": "phase4-test-device",
                    "vehicle_type": "2-wheeler",
                    "label_mode": False,
                    "notes": "Phase 4 automated test journey 1",
                },
            )
            j1_id = r.json()["journey_id"]
            journey_ids.append(j1_id)

            t0 = datetime.now(timezone.utc) - timedelta(days=1, minutes=2)
            plan = [("smooth", False, 0), ("rough", True, 125), ("smooth", False, 250)]
            batch_scores: list[float] = []
            all_ml = True
            for idx, (tag, is_rough, start_idx) in enumerate(plan):
                payload = _build_batch(
                    batch_id=str(uuid.uuid4()),
                    start_time=t0 + timedelta(seconds=idx * 5),
                    start_sample_idx=start_idx,
                    rough=is_rough,
                )
                br = client.post(f"/api/journeys/{j1_id}/batches", json=payload)
                bbody = br.json()
                if br.status_code != 200 or bbody.get("scoring_source") != "ml_rf_kmeans_v1":
                    all_ml = False
                if bbody.get("avg_health_score") is not None:
                    batch_scores.append(float(bbody["avg_health_score"]))

            # Inspect Journey 1 windows to verify RF condition & K-Means cluster patterns
            detail = client.get(f"/api/journeys/{j1_id}").json()
            windows = detail.get("windows", [])
            conditions = sorted({w.get("condition") for w in windows})
            clusters = sorted({w.get("cluster_pattern") for w in windows})
            if all_ml and len(windows) >= 3 and len(batch_scores) == 3:
                runner.ok(
                    "2. Journey 1 ML batches (smooth->rough->smooth)",
                    f"scores={batch_scores}, conditions={conditions}, clusters={clusters}",
                )
            else:
                runner.fail(
                    "2. Journey 1 ML batches",
                    f"all_ml={all_ml}, windows={len(windows)}, scores={batch_scores}",
                )
        except Exception as exc:
            runner.fail("2. Journey 1 ML batches", str(exc))

        # 3. Journey 2: repeat pass over exact same rough coordinates
        j2_id: str | None = None
        try:
            r = client.post(
                "/api/journeys/start",
                json={
                    "device_id": "phase4-test-device",
                    "vehicle_type": "2-wheeler",
                    "label_mode": False,
                    "notes": "Phase 4 automated test journey 2 (recurring pass)",
                },
            )
            j2_id = r.json()["journey_id"]
            journey_ids.append(j2_id)

            t1 = datetime.now(timezone.utc) - timedelta(minutes=1)
            rough_payload = _build_batch(
                batch_id=str(uuid.uuid4()),
                start_time=t1,
                start_sample_idx=125,  # Exact same rough coordinates as Journey 1
                rough=True,
            )
            br = client.post(f"/api/journeys/{j2_id}/batches", json=rough_payload)
            bbody = br.json()
            if (
                br.status_code == 200
                and bbody.get("scoring_source") == "ml_rf_kmeans_v1"
                and bbody.get("defects_detected", 0) >= 1
            ):
                runner.ok(
                    "3. Journey 2 repeat rough pass",
                    f"defects_detected={bbody.get('defects_detected')}, avg_score={bbody.get('avg_health_score')}",
                )
            else:
                runner.fail("3. Journey 2 repeat rough pass", f"status={br.status_code}, body={bbody}")
        except Exception as exc:
            runner.fail("3. Journey 2 repeat rough pass", str(exc))

        # 4. Stop both journeys
        try:
            stop_summaries = []
            for jid in journey_ids:
                sr = client.post(f"/api/journeys/{jid}/stop", json={})
                if sr.status_code == 200:
                    stop_summaries.append(sr.json())
            if len(stop_summaries) == 2 and all(
                s.get("status") == "completed"
                and s.get("scoring_source") == "ml_rf_kmeans_v1"
                and s.get("condition_breakdown")
                for s in stop_summaries
            ):
                s0 = stop_summaries[0]
                runner.ok(
                    "4. POST /api/journeys/{id}/stop",
                    f"j1 avg={s0.get('avg_health_score')}, min={s0.get('min_health_score')}, breakdown={s0.get('condition_breakdown')}",
                )
            else:
                runner.fail("4. POST /api/journeys/{id}/stop", f"summaries={stop_summaries}")
        except Exception as exc:
            runner.fail("4. POST /api/journeys/{id}/stop", str(exc))

        # 5. GET /api/segments (valid GeoJSON LineString FeatureCollection)
        test_segment_id: str | None = None
        try:
            r = client.get(
                "/api/segments",
                params={
                    "min_lat": BASE_LAT - 0.002,
                    "max_lat": BASE_LAT + 0.005,
                    "min_lon": BASE_LON - 0.002,
                    "max_lon": BASE_LON + 0.002,
                },
            )
            body = r.json()
            features = body.get("features", [])
            all_lines = all(
                f.get("geometry", {}).get("type") == "LineString"
                and len(f.get("geometry", {}).get("coordinates", [])) >= 2
                for f in features
            )
            if (
                r.status_code == 200
                and body.get("type") == "FeatureCollection"
                and len(features) >= 1
                and all_lines
            ):
                # Prefer a multi-pass segment for history check
                features.sort(key=lambda f: f["properties"]["pass_count"], reverse=True)
                test_segment_id = features[0]["properties"]["segment_id"]
                runner.ok(
                    "5. GET /api/segments (LineString GeoJSON)",
                    f"features={len(features)}, max_pass_count={features[0]['properties']['pass_count']}",
                )
            else:
                runner.fail("5. GET /api/segments", f"status={r.status_code}, count={len(features)}, all_lines={all_lines}")
        except Exception as exc:
            runner.fail("5. GET /api/segments", str(exc))

        # 6. GET /api/segments/{id}/history (multi-obs + deterioration object)
        try:
            if not test_segment_id:
                runner.fail("6. GET /api/segments/{id}/history", "no test segment found")
            else:
                r = client.get(f"/api/segments/{test_segment_id}/history")
                body = _read_json_or_fail(runner, "6. GET /api/segments/{id}/history", r)
                if body is not None:
                    det = body.get("deterioration")
                    hist = body.get("history", [])
                    if (
                        isinstance(det, dict)
                        and "trend_label" in det
                        and "predicted_score_30d" in det
                        and len(hist) >= 2
                    ):
                        runner.ok(
                            "6. GET /api/segments/{id}/history",
                            f"history_len={len(hist)}, trend={det['trend_label']}, slope={det['slope_per_day']}",
                        )
                    else:
                        runner.fail("6. GET /api/segments/{id}/history", f"hist_len={len(hist)}, det={det}")
        except Exception as exc:
            runner.fail("6. GET /api/segments/{id}/history", str(exc))

        # 7. GET /api/defects (recurring_only=true)
        try:
            r = client.get(
                "/api/defects",
                params={
                    "recurring_only": "true",
                    "min_lat": BASE_LAT - 0.002,
                    "max_lat": BASE_LAT + 0.005,
                    "min_lon": BASE_LON - 0.002,
                    "max_lon": BASE_LON + 0.002,
                },
            )
            body = _read_json_or_fail(runner, "7. GET /api/defects", r)
            if body is not None:
                features = body.get("features", [])
                if (
                    body.get("type") == "FeatureCollection"
                    and len(features) >= 1
                    and any(
                        f["properties"].get("is_recurring") is True
                        and f["properties"].get("occurrence_count", 0) >= 2
                        for f in features
                    )
                ):
                    top = features[0]["properties"]
                    runner.ok(
                        "7. GET /api/defects (recurring verified)",
                        f"recurring_count={len(features)}, top_occurrences={top['occurrence_count']}",
                    )
                else:
                    runner.fail("7. GET /api/defects", f"features={len(features)}, body={str(body)[:300]}")
        except Exception as exc:
            runner.fail("7. GET /api/defects", str(exc))

        # 8. GET /api/priority
        try:
            r = client.get("/api/priority", params={"limit": 10})
            body = r.json()
            segs = body.get("segments", [])
            if r.status_code == 200 and len(segs) >= 1 and "priority_tier" in segs[0]:
                runner.ok(
                    "8. GET /api/priority",
                    f"count={body.get('count')}, top_score={segs[0]['priority_score']}, tier={segs[0]['priority_tier']}",
                )
            else:
                runner.fail("8. GET /api/priority", f"status={r.status_code}, body={body}")
        except Exception as exc:
            runner.fail("8. GET /api/priority", str(exc))

        # 9. GET /api/analytics/overview
        try:
            r = client.get("/api/analytics/overview")
            body = r.json()
            if (
                r.status_code == 200
                and body.get("total_segments", 0) >= 1
                and body.get("recurring_defects", 0) >= 1
                and body.get("model_info", {}).get("rf_loaded") is True
            ):
                runner.ok(
                    "9. GET /api/analytics/overview",
                    f"journeys={body['total_journeys']}, segs={body['total_segments']}, avg_health={body['avg_network_health']}, recurring={body['recurring_defects']}",
                )
            else:
                runner.fail("9. GET /api/analytics/overview", f"status={r.status_code}, body={body}")
        except Exception as exc:
            runner.fail("9. GET /api/analytics/overview", str(exc))

        # 10. Cleanup
        if keep:
            runner.ok("10. Cleanup skipped (--keep)", f"journey_ids={journey_ids}")
        else:
            try:
                for jid in journey_ids:
                    client.delete(f"/api/journeys/{jid}")
                del_segs, del_hist, del_defs = _cleanup_atlas(journey_ids)
                runner.ok(
                    "10. Cleanup synthetic records",
                    f"journeys={len(journey_ids)}, segments={del_segs}, history={del_hist}, defects={del_defs}",
                )
            except Exception as exc:
                runner.fail("10. Cleanup synthetic records", str(exc))

    print(f"\nSummary: {runner.passed} PASSED, {runner.failed} FAILED")
    return 0 if runner.failed == 0 else 1


def main() -> int:
    parser = argparse.ArgumentParser(description="End-to-end verification for RoadPulse Phase 4 ML backend.")
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL)
    parser.add_argument("--keep", action="store_true", help="Keep synthetic test records in MongoDB Atlas.")
    args = parser.parse_args()
    return run_tests(args.base_url.rstrip("/"), keep=args.keep)


if __name__ == "__main__":
    sys.exit(main())
