"""Export labeled raw sensor data from MongoDB Atlas for RoadPulse ML training.

Usage:
    # Export real label_mode=True journeys to ml/data/raw/journey_<id>.csv
    python ml/pull_labeled_data.py

    # Generate clearly separated synthetic window dataset for pipeline testing ONLY
    python ml/pull_labeled_data.py --generate-synthetic-test
"""

from __future__ import annotations

import argparse
import csv
import os
import sys
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import certifi
import numpy as np
import pandas as pd
from dotenv import load_dotenv
from pymongo import ASCENDING, MongoClient

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.features import CLASSES, FEATURE_COLUMNS

BACKEND_ENV = REPO_ROOT / "backend" / ".env"
RAW_OUTPUT_DIR = REPO_ROOT / "ml" / "data" / "raw"
SYNTHETIC_OUTPUT_PATH = REPO_ROOT / "ml" / "data" / "synthetic_test_windows.csv"

RAW_CSV_COLUMNS = [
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


def _estimate_duration_seconds(timestamps: list[datetime]) -> float:
    """Sum inter-sample deltas <= 5 seconds to estimate actual labeled duration."""
    if len(timestamps) < 2:
        return 0.0
    timestamps.sort()
    total = 0.0
    for i in range(1, len(timestamps)):
        dt = (timestamps[i] - timestamps[i - 1]).total_seconds()
        if 0.0 < dt <= 5.0:
            total += dt
    return total


def _to_utc_datetime(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)
    if isinstance(value, str) and value.strip():
        normalized = value.strip()
        if normalized.endswith("Z"):
            normalized = normalized[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(normalized)
            return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
        except ValueError:
            return None
    return None


def export_labeled_journeys() -> int:
    """Fetch raw_batches from label_mode=True journeys and save one CSV per journey."""
    if BACKEND_ENV.exists():
        load_dotenv(BACKEND_ENV)

    mongodb_uri = os.getenv("MONGODB_URI")
    db_name = os.getenv("MONGODB_DB_NAME", "roadpulse")
    if not mongodb_uri:
        print(f"ERROR: MONGODB_URI not found in environment or {BACKEND_ENV}")
        return 1

    client = MongoClient(
        mongodb_uri,
        tlsCAFile=certifi.where(),
        serverSelectionTimeoutMS=8000,
    )
    try:
        db = client[db_name]
        db.command("ping")

        label_journeys = list(
            db["journeys"]
            .find({"label_mode": True}, {"_id": 1, "vehicle_type": 1, "started_at": 1})
            .sort("started_at", ASCENDING)
        )
        if not label_journeys:
            print("No label_mode=True journeys found in MongoDB Atlas.")
            return 0

        RAW_OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

        class_sample_counts: dict[str, int] = defaultdict(int)
        class_timestamps: dict[str, list[datetime]] = defaultdict(list)
        exported_files = 0

        for journey in label_journeys:
            journey_id = str(journey["_id"])
            batches = list(
                db["raw_batches"]
                .find(
                    {
                        "journey_id": journey_id,
                        "label": {"$in": CLASSES},
                    }
                )
                .sort("received_at", ASCENDING)
            )
            if not batches:
                continue

            out_path = RAW_OUTPUT_DIR / f"journey_{journey_id}.csv"
            rows_written = 0
            with out_path.open("w", newline="", encoding="utf-8") as fp:
                writer = csv.DictWriter(fp, fieldnames=RAW_CSV_COLUMNS)
                writer.writeheader()
                for batch in batches:
                    batch_id = batch.get("batch_id", "")
                    label = str(batch["label"]).strip()
                    for sample in batch.get("samples", []):
                        raw_ts = sample.get("timestamp")
                        dt = _to_utc_datetime(raw_ts)
                        ts_str = dt.isoformat() if dt else str(raw_ts or "")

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
                        rows_written += 1
                        class_sample_counts[label] += 1
                        if dt is not None:
                            class_timestamps[label].append(dt)

            if rows_written > 0:
                exported_files += 1
                print(f"Exported {rows_written:>6} samples -> {out_path.relative_to(REPO_ROOT)}")

        print("\n=== Labeled Data Summary ===")
        print(f"Journeys exported : {exported_files} / {len(label_journeys)}")
        print(f"{'Class':<12} {'Samples':>10} {'Est. Duration (s)':>20}")
        print("-" * 44)
        total_samples = 0
        for cls in CLASSES:
            count = class_sample_counts[cls]
            dur = _estimate_duration_seconds(class_timestamps[cls])
            total_samples += count
            print(f"{cls:<12} {count:>10} {dur:>20.1f}")
        print("-" * 44)
        print(f"{'TOTAL':<12} {total_samples:>10}")
        return 0
    finally:
        client.close()


def generate_synthetic_test_windows(
    output_path: Path = SYNTHETIC_OUTPUT_PATH,
    total_windows: int = 800,
    num_journeys: int = 8,
    seed: int = 42,
) -> int:
    """Generate a synthetic window-level dataset strictly for testing training scripts.

    Never written inside ml/data/raw/ so it is never mixed with real road CSVs.
    """
    rng = np.random.default_rng(seed)

    # Physically grounded vibration / gyro / speed distributions (Expo units: g, rad/s, km/h)
    profiles: dict[str, dict[str, tuple[float, float]]] = {
        "Normal": {
            "acc_mean": (1.00, 0.02),
            "acc_std": (0.045, 0.015),
            "acc_rms": (0.045, 0.015),
            "acc_max": (0.14, 0.05),
            "acc_p2p": (0.25, 0.08),
            "acc_kurtosis": (0.1, 0.8),
            "acc_energy": (0.18, 0.09),
            "spike_count": (0.2, 0.5),
            "gyro_mean": (0.06, 0.03),
            "gyro_std": (0.04, 0.02),
            "gyro_rms": (0.075, 0.03),
            "gyro_max": (0.18, 0.08),
            "avg_speed_kmh": (32.0, 10.0),
        },
        "Mild": {
            "acc_mean": (1.01, 0.03),
            "acc_std": (0.11, 0.03),
            "acc_rms": (0.11, 0.03),
            "acc_max": (0.34, 0.09),
            "acc_p2p": (0.62, 0.16),
            "acc_kurtosis": (1.4, 1.1),
            "acc_energy": (0.95, 0.40),
            "spike_count": (1.8, 1.2),
            "gyro_mean": (0.14, 0.05),
            "gyro_std": (0.09, 0.03),
            "gyro_rms": (0.17, 0.05),
            "gyro_max": (0.42, 0.14),
            "avg_speed_kmh": (28.0, 9.0),
        },
        "Moderate": {
            "acc_mean": (1.03, 0.04),
            "acc_std": (0.22, 0.05),
            "acc_rms": (0.22, 0.05),
            "acc_max": (0.68, 0.15),
            "acc_p2p": (1.25, 0.28),
            "acc_kurtosis": (3.2, 1.5),
            "acc_energy": (3.6, 1.2),
            "spike_count": (6.2, 2.2),
            "gyro_mean": (0.28, 0.08),
            "gyro_std": (0.19, 0.06),
            "gyro_rms": (0.34, 0.09),
            "gyro_max": (0.85, 0.25),
            "avg_speed_kmh": (22.0, 8.0),
        },
        "Severe": {
            "acc_mean": (1.06, 0.06),
            "acc_std": (0.39, 0.08),
            "acc_rms": (0.39, 0.08),
            "acc_max": (1.25, 0.28),
            "acc_p2p": (2.25, 0.45),
            "acc_kurtosis": (5.8, 2.1),
            "acc_energy": (11.5, 3.8),
            "spike_count": (13.5, 3.8),
            "gyro_mean": (0.48, 0.13),
            "gyro_std": (0.34, 0.10),
            "gyro_rms": (0.59, 0.15),
            "gyro_max": (1.55, 0.42),
            "avg_speed_kmh": (16.0, 7.0),
        },
    }

    per_class = total_windows // len(CLASSES)
    base_time = datetime(2026, 10, 1, 9, 0, 0, tzinfo=timezone.utc)
    journey_ids = [f"synthetic_j{i + 1:02d}" for i in range(num_journeys)]

    rows: list[dict[str, Any]] = []
    idx_counter = 0
    for cls in CLASSES:
        p = profiles[cls]
        for i in range(per_class):
            jid = journey_ids[(idx_counter) % num_journeys]
            idx_counter += 1
            t = base_time + timedelta(seconds=i * 3)
            lat = 17.4715 + rng.normal(0.0, 0.008)
            lon = 78.7212 + rng.normal(0.0, 0.008)

            row: dict[str, Any] = {
                "journey_id": jid,
                "window_start": t.isoformat(),
                "center_lat": round(float(lat), 7),
                "center_lon": round(float(lon), 7),
                "sample_count": int(rng.integers(68, 76)),
                "label": cls,
            }
            for col in FEATURE_COLUMNS:
                mu, sigma = p[col]
                val = float(rng.normal(mu, sigma))
                if col == "spike_count":
                    row[col] = float(max(0, round(val)))
                elif col == "avg_speed_kmh":
                    row[col] = round(max(6.0, val), 4)
                elif col == "acc_kurtosis":
                    row[col] = round(val, 6)
                else:
                    row[col] = round(max(0.001, val), 6)
            rows.append(row)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    df = pd.DataFrame(rows)
    df = df.sample(frac=1.0, random_state=seed).reset_index(drop=True)
    df.to_csv(output_path, index=False)

    print(f"Generated {len(df)} synthetic test windows across {num_journeys} fake journeys.")
    print(f"Saved -> {output_path.relative_to(REPO_ROOT)}")
    print("\nClass distribution:")
    for cls in CLASSES:
        print(f"  {cls:<10}: {(df['label'] == cls).sum()}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Export labeled RoadPulse sensor data from MongoDB Atlas."
    )
    parser.add_argument(
        "--generate-synthetic-test",
        action="store_true",
        help="Generate ml/data/synthetic_test_windows.csv strictly for pipeline testing.",
    )
    args = parser.parse_args()

    if args.generate_synthetic_test:
        return generate_synthetic_test_windows()
    return export_labeled_journeys()


if __name__ == "__main__":
    sys.exit(main())
