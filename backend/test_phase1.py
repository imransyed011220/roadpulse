from __future__ import annotations

import argparse
import csv
import io
import math
import sys
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

BASE_URL = "http://127.0.0.1:8000"
TEST_USER = {
    "name": "RoadPulse Test Driver",
    "email": "phase1-test@roadpulse.local",
    "password": "TestPassword123!",
    "role": "user",
}


class Runner:
    def __init__(self) -> None:
        self.passed = 0
        self.failed = 0

    def ok(self, step: str, detail: str = "") -> None:
        self.passed += 1
        suffix = f" ({detail})" if detail else ""
        print(f"[PASS] {step}{suffix}")

    def fail(self, step: str, detail: str = "") -> None:
        self.failed += 1
        suffix = f" ({detail})" if detail else ""
        print(f"[FAIL] {step}{suffix}")


def build_sample_batch(batch_id: str) -> dict[str, Any]:
    """Generate a realistic 5-second, 10 Hz (50-sample) batch around Hyderabad."""
    start = datetime.now(timezone.utc) - timedelta(seconds=6)
    base_lat = 17.4715
    base_lon = 78.7212
    speed_mps = 8.0

    # At latitude ~17.47°, 1° latitude ≈ 110,670 m; 8 m/s = ~0.0000723 deg/s.
    lat_step_per_sample = (speed_mps / 110_670.0) * 0.1

    samples: list[dict[str, Any]] = []
    for i in range(50):
        t = start + timedelta(milliseconds=i * 100)
        # Mild synthetic bump near samples 20..25 to trigger non-trivial acceleration.
        bump = 0.45 * math.sin((i - 20) * math.pi / 5.0) if 20 <= i <= 25 else 0.0
        jitter = 0.04 * math.sin(i * 0.7)
        samples.append(
            {
                "timestamp": t.isoformat(),
                "latitude": round(base_lat + i * lat_step_per_sample, 7),
                "longitude": round(base_lon + 0.000002 * math.sin(i * 0.2), 7),
                "accuracy_m": 6.5,
                "speed_mps": speed_mps,
                "acc_x": round(0.02 + jitter, 5),
                "acc_y": round(0.05 + jitter * 0.5, 5),
                "acc_z": round(1.0 + bump, 5),
                "gyro_x": round(0.01 + bump * 0.4, 5),
                "gyro_y": round(-0.01 + jitter * 0.3, 5),
                "gyro_z": round(0.005 * math.cos(i * 0.4), 5),
            }
        )

    return {
        "batch_id": batch_id,
        "label": "Mild",
        "samples": samples,
    }


def run_tests(base_url: str, keep: bool) -> int:
    runner = Runner()
    journey_id: str | None = None
    token: str | None = None

    with httpx.Client(base_url=base_url, timeout=15.0) as client:
        # 1. GET /api/health
        try:
            r = client.get("/api/health")
            body = r.json()
            if r.status_code == 200 and body.get("database") == "connected":
                runner.ok("1. GET /api/health", f"db={body.get('db_name')}")
            else:
                runner.fail("1. GET /api/health", f"status={r.status_code}, body={body}")
                print("\nAborting remaining checks because MongoDB Atlas is not connected.")
                return 1
        except Exception as exc:
            runner.fail("1. GET /api/health", str(exc))
            print(f"\nAborting: cannot reach {base_url}. Is uvicorn running?")
            return 1

        # 2. Auth register (allow 409) -> login -> me
        try:
            reg = client.post("/api/auth/register", json=TEST_USER)
            if reg.status_code == 201:
                reg_note = "registered"
            elif reg.status_code == 409:
                reg_note = "already existed (409 OK)"
            else:
                runner.fail("2. Auth register/login/me", f"register HTTP {reg.status_code}: {reg.text}")
                reg_note = None

            if reg_note is not None:
                login = client.post(
                    "/api/auth/login",
                    json={"email": TEST_USER["email"], "password": TEST_USER["password"]},
                )
                login_body = login.json()
                token = login_body.get("access_token")
                if login.status_code == 200 and token:
                    me = client.get(
                        "/api/auth/me",
                        headers={"Authorization": f"Bearer {token}"},
                    )
                    me_body = me.json()
                    if me.status_code == 200 and me_body.get("email") == TEST_USER["email"]:
                        runner.ok("2. Auth register/login/me", f"{reg_note}, role={me_body.get('role')}")
                    else:
                        runner.fail("2. Auth register/login/me", f"/me HTTP {me.status_code}: {me.text}")
                else:
                    runner.fail("2. Auth register/login/me", f"login HTTP {login.status_code}: {login.text}")
        except Exception as exc:
            runner.fail("2. Auth register/login/me", str(exc))

        auth_headers = {"Authorization": f"Bearer {token}"} if token else {}

        # 3. POST /api/journeys/start (label_mode=True)
        try:
            r = client.post(
                "/api/journeys/start",
                headers=auth_headers,
                json={
                    "device_id": "phase1-test-device",
                    "vehicle_type": "2-wheeler",
                    "label_mode": True,
                    "notes": "Automated Phase 1 verification journey",
                },
            )
            body = r.json()
            if r.status_code == 201 and body.get("journey_id"):
                journey_id = body["journey_id"]
                runner.ok("3. POST /api/journeys/start", f"journey_id={journey_id}")
            else:
                runner.fail("3. POST /api/journeys/start", f"status={r.status_code}, body={body}")
                return 1
        except Exception as exc:
            runner.fail("3. POST /api/journeys/start", str(exc))
            return 1

        # 4. POST /api/journeys/{id}/batches (5s, 50 samples at 10 Hz)
        batch_id = str(uuid.uuid4())
        batch_payload = build_sample_batch(batch_id)
        try:
            r = client.post(f"/api/journeys/{journey_id}/batches", json=batch_payload)
            body = r.json()
            if (
                r.status_code == 200
                and body.get("duplicate") is False
                and body.get("sample_count") == 50
                and body.get("window_count", 0) >= 1
                and body.get("raw_batch_saved") is True
            ):
                runner.ok(
                    "4. POST /api/journeys/{id}/batches",
                    f"windows={body.get('window_count')}, segments_updated={body.get('segments_updated')}, avg_score={body.get('avg_provisional_score')}",
                )
            else:
                runner.fail("4. POST /api/journeys/{id}/batches", f"status={r.status_code}, body={body}")
        except Exception as exc:
            runner.fail("4. POST /api/journeys/{id}/batches", str(exc))

        # 5. Re-send exact same batch_id for idempotency
        try:
            r = client.post(f"/api/journeys/{journey_id}/batches", json=batch_payload)
            body = r.json()
            if (
                r.status_code == 200
                and body.get("duplicate") is True
                and body.get("window_count") == 0
            ):
                runner.ok("5. Batch idempotency retry", f"batch_id={batch_id[:8]}... duplicate=True")
            else:
                runner.fail("5. Batch idempotency retry", f"status={r.status_code}, body={body}")
        except Exception as exc:
            runner.fail("5. Batch idempotency retry", str(exc))

        # 6. POST /api/journeys/{id}/stop
        try:
            r = client.post(
                f"/api/journeys/{journey_id}/stop",
                json={"notes": "Completed automated Phase 1 test"},
            )
            body = r.json()
            if (
                r.status_code == 200
                and body.get("status") == "completed"
                and body.get("duration_seconds") is not None
                and body.get("distance_km") is not None
                and body.get("avg_health_score") is not None
            ):
                runner.ok(
                    "6. POST /api/journeys/{id}/stop",
                    f"dur={body['duration_seconds']}s, dist={body['distance_km']}km, score={body['avg_health_score']}, worst={body.get('worst_condition')}",
                )
            else:
                runner.fail("6. POST /api/journeys/{id}/stop", f"status={r.status_code}, body={body}")
        except Exception as exc:
            runner.fail("6. POST /api/journeys/{id}/stop", str(exc))

        # 7. GET /api/segments (GeoJSON FeatureCollection)
        try:
            r = client.get("/api/segments")
            body = r.json()
            features = body.get("features", [])
            if (
                r.status_code == 200
                and body.get("type") == "FeatureCollection"
                and isinstance(features, list)
                and len(features) >= 1
            ):
                runner.ok("7. GET /api/segments", f"features={len(features)}")
            else:
                runner.fail("7. GET /api/segments", f"status={r.status_code}, body={body}")
        except Exception as exc:
            runner.fail("7. GET /api/segments", str(exc))

        # 8. GET /api/priority
        try:
            r = client.get("/api/priority")
            body = r.json()
            segments = body.get("segments", [])
            if r.status_code == 200 and isinstance(segments, list) and len(segments) >= 1:
                top = segments[0]
                runner.ok(
                    "8. GET /api/priority",
                    f"count={body.get('count')}, top_rank={top.get('rank')}, priority_score={top.get('priority_score')}",
                )
            else:
                runner.fail("8. GET /api/priority", f"status={r.status_code}, body={body}")
        except Exception as exc:
            runner.fail("8. GET /api/priority", str(exc))

        # 9. GET /api/journeys/{id}/export-csv
        try:
            r = client.get(f"/api/journeys/{journey_id}/export-csv")
            if r.status_code == 200 and "text/csv" in r.headers.get("content-type", ""):
                rows = list(csv.DictReader(io.StringIO(r.text)))
                if len(rows) == 50 and "label" in (rows[0].keys() if rows else []):
                    runner.ok("9. GET /api/journeys/{id}/export-csv", f"rows={len(rows)}, label={rows[0]['label']}")
                else:
                    runner.fail("9. GET /api/journeys/{id}/export-csv", f"unexpected row count={len(rows)}")
            else:
                runner.fail("9. GET /api/journeys/{id}/export-csv", f"status={r.status_code}, ct={r.headers.get('content-type')}")
        except Exception as exc:
            runner.fail("9. GET /api/journeys/{id}/export-csv", str(exc))

        # 10. DELETE /api/journeys/{id} (unless --keep)
        if keep:
            runner.ok("10. Cleanup skipped (--keep)", f"journey_id={journey_id} kept in Atlas")
        else:
            try:
                r = client.delete(f"/api/journeys/{journey_id}")
                body = r.json()
                if r.status_code == 200 and body.get("deleted") is True:
                    runner.ok(
                        "10. DELETE /api/journeys/{id}",
                        f"windows={body.get('deleted_windows')}, raw_batches={body.get('deleted_raw_batches')}",
                    )
                else:
                    runner.fail("10. DELETE /api/journeys/{id}", f"status={r.status_code}, body={body}")
            except Exception as exc:
                runner.fail("10. DELETE /api/journeys/{id}", str(exc))

    print(f"\nSummary: {runner.passed} PASSED, {runner.failed} FAILED")
    return 0 if runner.failed == 0 else 1


def main() -> int:
    parser = argparse.ArgumentParser(description="End-to-end verification for RoadPulse Phase 1 backend.")
    parser.add_argument("--base-url", default=BASE_URL, help="FastAPI base URL (default: http://127.0.0.1:8000)")
    parser.add_argument("--keep", action="store_true", help="Keep the test journey in MongoDB Atlas for inspection.")
    args = parser.parse_args()
    return run_tests(args.base_url.rstrip("/"), keep=args.keep)


if __name__ == "__main__":
    sys.exit(main())
