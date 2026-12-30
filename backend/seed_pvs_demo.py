"""Replay a real stretch of PVS1 data into the running RoadPulse FastAPI backend.

Simulates genuine phone batch uploads (`POST /api/journeys/start` -> `/batches`
-> `/stop`) in 5-second JSON chunks at 25 Hz. Optionally replays across 3 dated
passes (`--simulate-history`) with mild progressive wear on rough sections so
Linear Regression trends and recurring defect hotspots are immediately visible
on the Phase 5 web dashboard.

Usage:
    python backend/seed_pvs_demo.py --minutes 4
    python backend/seed_pvs_demo.py --minutes 4 --simulate-history
"""

from __future__ import annotations

import argparse
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx
import pandas as pd

BACKEND_DIR = Path(__file__).resolve().parent
REPO_ROOT = BACKEND_DIR.parent
DEFAULT_CSV = REPO_ROOT / "ml" / "data" / "raw" / "journey_pvs1.csv"
DEFAULT_BASE_URL = "http://127.0.0.1:8000"
BATCH_SIZE = 125  # 5 seconds at 25 Hz


def _load_slice(csv_path: Path, minutes: float) -> pd.DataFrame:
    if not csv_path.exists():
        raise FileNotFoundError(
            f"PVS journey CSV not found: {csv_path}. Run ml/prepare_pvs_dataset.py first."
        )

    df = pd.read_csv(csv_path)
    df["_ts"] = pd.to_datetime(df["timestamp"], format="ISO8601", utc=True)
    df = df.sort_values("_ts").reset_index(drop=True)

    # Start from the first moving section (>= 10 km/h) so segments populate right away
    moving = df.index[df["speed_mps"] * 3.6 >= 10.0]
    start_idx = int(moving[0]) if len(moving) > 0 else 0
    target_rows = int(max(1.0, minutes) * 60 * 25)
    sliced = df.iloc[start_idx : start_idx + target_rows].copy().reset_index(drop=True)
    return sliced


def _replay_pass(
    client: httpx.Client,
    df: pd.DataFrame,
    *,
    pass_label: str,
    target_end_time: datetime,
    wear_factor: float,
) -> dict[str, Any]:
    """Replay `df` as 5-second batches into FastAPI."""
    start_res = client.post(
        "/api/journeys/start",
        json={
            "device_id": "pvs1-demo-replay",
            "vehicle_type": "4-wheeler",
            "label_mode": False,
            "notes": f"PVS1 demo replay ({pass_label}, wear={wear_factor:.2f}x)",
        },
    )
    start_res.raise_for_status()
    journey_id = start_res.json()["journey_id"]

    # Shift timestamps so this pass ends cleanly at `target_end_time`
    last_src_ts = df["_ts"].iloc[-1]
    shift = target_end_time - last_src_ts

    # Estimate static resting acceleration per axis to amplify only dynamic shocks
    acc_means = {
        "acc_x": float(df["acc_x"].mean()),
        "acc_y": float(df["acc_y"].mean()),
        "acc_z": float(df["acc_z"].mean()),
    }

    total_expected = (len(df) + BATCH_SIZE - 1) // BATCH_SIZE
    total_batches = 0
    total_defects = 0
    for start_i in range(0, len(df), BATCH_SIZE):
        chunk = df.iloc[start_i : start_i + BATCH_SIZE]
        if chunk.empty:
            continue

        samples: list[dict[str, Any]] = []
        for _, row in chunk.iterrows():
            ts = (row["_ts"] + shift).isoformat()
            is_rough = str(row.get("label", "")) in ("Moderate", "Severe")
            factor = wear_factor if is_rough else 1.0

            ax = acc_means["acc_x"] + (float(row["acc_x"]) - acc_means["acc_x"]) * factor
            ay = acc_means["acc_y"] + (float(row["acc_y"]) - acc_means["acc_y"]) * factor
            az = acc_means["acc_z"] + (float(row["acc_z"]) - acc_means["acc_z"]) * factor

            speed_val = row["speed_mps"]
            speed_mps = (
                max(0.0, float(speed_val))
                if pd.notna(speed_val)
                else None
            )

            samples.append(
                {
                    "timestamp": ts,
                    "latitude": float(row["latitude"]) if pd.notna(row["latitude"]) else None,
                    "longitude": float(row["longitude"]) if pd.notna(row["longitude"]) else None,
                    "accuracy_m": float(row["accuracy_m"]) if pd.notna(row["accuracy_m"]) else 5.0,
                    "speed_mps": speed_mps,
                    "acc_x": round(ax, 6),
                    "acc_y": round(ay, 6),
                    "acc_z": round(az, 6),
                    "gyro_x": round(float(row["gyro_x"]) * factor, 6),
                    "gyro_y": round(float(row["gyro_y"]) * factor, 6),
                    "gyro_z": round(float(row["gyro_z"]) * factor, 6),
                }
            )

        res = client.post(
            f"/api/journeys/{journey_id}/batches",
            json={
                "batch_id": str(uuid.uuid4()),
                "label": None,
                "samples": samples,
            },
        )
        res.raise_for_status()
        body = res.json()
        total_batches += 1
        total_defects += int(body.get("defects_detected", 0))
        if total_batches == 1 or total_batches % 5 == 0 or total_batches == total_expected:
            print(
                f"  {pass_label}: batch {total_batches}/{total_expected} "
                f"(defects so far={total_defects}, last_score={body.get('avg_health_score')})",
                flush=True,
            )

    stop_res = client.post(f"/api/journeys/{journey_id}/stop", json={})
    stop_res.raise_for_status()
    summary = stop_res.json()
    print(
        f"[{pass_label}] journey={journey_id} | batches={total_batches} | "
        f"avg_health={summary.get('avg_health_score')} | defects={total_defects} | "
        f"breakdown={summary.get('condition_breakdown')}",
        flush=True,
    )
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Replay a real PVS1 stretch into the RoadPulse FastAPI backend."
    )
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL)
    parser.add_argument("--csv", type=Path, default=DEFAULT_CSV)
    parser.add_argument("--minutes", type=float, default=4.0, help="Minutes of PVS1 data to replay (default: 4).")
    parser.add_argument(
        "--simulate-history",
        action="store_true",
        help="Replay 3 dated passes (20d ago, 10d ago, today) with progressive wear on rough sections.",
    )
    args = parser.parse_args()

    df = _load_slice(args.csv, minutes=args.minutes)
    print(f"Loaded {len(df)} rows (~{len(df) / 25 / 60:.2f} min @ 25 Hz) from {args.csv}")

    now = datetime.now(timezone.utc)
    if args.simulate_history:
        passes = [
            ("day -20", now - timedelta(days=20), 1.00),
            ("day -10", now - timedelta(days=10), 1.25),
            ("today", now, 1.55),
        ]
    else:
        passes = [("today", now, 1.00)]

    with httpx.Client(base_url=args.base_url.rstrip("/"), timeout=30.0) as client:
        health = client.get("/api/health")
        health.raise_for_status()
        hbody = health.json()
        print(f"Connected to {args.base_url} (db={hbody.get('db_name')}, ml_models_loaded={hbody.get('ml_models_loaded')})\n")

        for idx, (label, end_time, wear) in enumerate(passes, start=1):
            pass_tag = f"Pass {idx}/{len(passes)} ({label})"
            print(f"\nStarting {pass_tag}...", flush=True)
            _replay_pass(
                client,
                df,
                pass_label=pass_tag,
                target_end_time=end_time,
                wear_factor=wear,
            )

        overview = client.get("/api/analytics/overview").json()
        print("\n=== Atlas Overview After Seed ===")
        print(
            f"Journeys: {overview['total_journeys']} | Segments: {overview['total_segments']} | "
            f"Avg Health: {overview['avg_network_health']} | Defects: {overview['total_defects']} "
            f"(Recurring: {overview['recurring_defects']}) | Critical: {overview['critical_segments_count']}"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
