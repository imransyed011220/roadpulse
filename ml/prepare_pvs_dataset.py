"""Convert Kaggle Passive Vehicular Sensors (PVS) trips into RoadPulse journey CSVs.

Auto-discovers every `pvs*` folder inside `ml/data/pvs/` containing both
`dataset_gps_mpu_left.csv` and `dataset_labels.csv`, validates row alignment
strictly, forward/back-fills 1 Hz GPS columns across 100 Hz IMU rows, converts
sensor units to match the React Native Expo mobile app (`g`, `rad/s`, `m/s`),
maps labels with exact priority order, downsamples 100 Hz -> 25 Hz (preserving
any `Severe` sample in each 4-row block), and prints per-trip diagnostics.

Usage:
    python ml/prepare_pvs_dataset.py
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np
import pandas as pd

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PVS_DIR = REPO_ROOT / "ml" / "data" / "pvs"
DEFAULT_OUTPUT_DIR = REPO_ROOT / "ml" / "data" / "raw"

GPS_MPU_FILENAME = "dataset_gps_mpu_left.csv"
LABELS_FILENAME = "dataset_labels.csv"

GRAVITY_MPS2 = 9.80665
DEG_TO_RAD = np.pi / 180.0
DOWNSAMPLE_FACTOR = 4  # 100 Hz -> 25 Hz
MAX_ALLOWED_ROW_DIFF = 5

CLASSES_ORDER = ["Normal", "Mild", "Moderate", "Severe"]

OUTPUT_COLUMNS = [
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
    "label",
]


def _convert_timestamps_to_iso(ts_series: pd.Series) -> pd.Series:
    """Convert numeric PVS timestamps (Unix s, Unix ms, or relative s) to UTC ISO-8601."""
    numeric_ts = pd.to_numeric(ts_series, errors="coerce")
    if numeric_ts.isna().any():
        raise ValueError(
            f"Found {int(numeric_ts.isna().sum())} non-numeric timestamp values."
        )

    median_val = float(numeric_ts.median())
    if median_val >= 1e12:
        dt = pd.to_datetime(numeric_ts, unit="ms", utc=True)
    elif median_val >= 1e9:
        dt = pd.to_datetime(numeric_ts, unit="s", utc=True)
    else:
        # Relative elapsed seconds anchored to a fixed UTC epoch start
        anchor = pd.Timestamp("2020-01-01T00:00:00Z")
        dt = anchor + pd.to_timedelta(numeric_ts - float(numeric_ts.iloc[0]), unit="s")

    if not dt.is_monotonic_increasing:
        raise ValueError("PVS timestamps are not monotonically increasing.")

    return dt.dt.strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _map_labels(labels_df: pd.DataFrame) -> pd.Series:
    """Map one-hot PVS labels into RoadPulse classes in strict priority order."""
    required = [
        "speed_bump_asphalt",
        "speed_bump_cobblestone",
        "bad_road_left",
        "regular_road_left",
        "good_road_left",
    ]
    missing = [c for c in required if c not in labels_df.columns]
    if missing:
        raise ValueError(f"dataset_labels.csv is missing required columns: {missing}")

    is_severe = (labels_df["speed_bump_asphalt"] == 1) | (
        labels_df["speed_bump_cobblestone"] == 1
    )
    is_moderate = labels_df["bad_road_left"] == 1
    is_mild = labels_df["regular_road_left"] == 1
    is_normal = labels_df["good_road_left"] == 1

    mapped = np.select(
        [is_severe, is_moderate, is_mild, is_normal],
        ["Severe", "Moderate", "Mild", "Normal"],
        default="",
    )
    return pd.Series(mapped, index=labels_df.index, dtype="object")


def _downsample_preserving_severe(
    df: pd.DataFrame,
    factor: int = DOWNSAMPLE_FACTOR,
) -> pd.DataFrame:
    """Downsample 100 Hz -> 25 Hz in blocks of `factor`, preserving any Severe label."""
    n = len(df)
    if n == 0:
        return df

    group_ids = np.arange(n) // factor
    severe_mask = (df["label"] == "Severe").to_numpy()

    group_has_severe = np.zeros(int(group_ids[-1]) + 1, dtype=bool)
    np.logical_or.at(group_has_severe, group_ids, severe_mask)

    sampled = df.iloc[::factor].copy().reset_index(drop=True)
    sampled.loc[group_has_severe[: len(sampled)], "label"] = "Severe"
    return sampled


def convert_pvs_folder(folder: Path, output_dir: Path) -> dict[str, object]:
    gps_path = folder / GPS_MPU_FILENAME
    lbl_path = folder / LABELS_FILENAME

    gps_df = pd.read_csv(gps_path)
    lbl_df = pd.read_csv(lbl_path)

    diff = abs(len(gps_df) - len(lbl_df))
    if diff > MAX_ALLOWED_ROW_DIFF:
        raise ValueError(
            f"Row count mismatch in '{folder.name}': "
            f"{GPS_MPU_FILENAME}={len(gps_df)}, {LABELS_FILENAME}={len(lbl_df)} "
            f"(diff={diff} > {MAX_ALLOWED_ROW_DIFF}). Fix source files before training."
        )
    if diff > 0:
        min_len = min(len(gps_df), len(lbl_df))
        print(
            f"[WARN] {folder.name}: minor row diff ({diff}); trimming both to {min_len}."
        )
        gps_df = gps_df.iloc[:min_len].reset_index(drop=True)
        lbl_df = lbl_df.iloc[:min_len].reset_index(drop=True)

    required_sensor = [
        "timestamp",
        "acc_x_dashboard",
        "acc_y_dashboard",
        "acc_z_dashboard",
        "gyro_x_dashboard",
        "gyro_y_dashboard",
        "gyro_z_dashboard",
        "latitude",
        "longitude",
        "speed",
    ]
    missing_sensor = [c for c in required_sensor if c not in gps_df.columns]
    if missing_sensor:
        raise ValueError(f"{gps_path} is missing required columns: {missing_sensor}")

    # Forward-fill and back-fill 1 Hz GPS columns across 100 Hz IMU rows before downsampling
    gps_cols_to_fill = ["latitude", "longitude", "speed"]
    if "accuracy" in gps_df.columns:
        gps_cols_to_fill.append("accuracy")
    gps_df[gps_cols_to_fill] = gps_df[gps_cols_to_fill].ffill().bfill()

    raw_ts_num = pd.to_numeric(gps_df["timestamp"], errors="coerce")
    duration_min = float((raw_ts_num.max() - raw_ts_num.min()) / 60.0)
    if float(raw_ts_num.median()) >= 1e12:
        duration_min /= 1000.0

    iso_ts = _convert_timestamps_to_iso(gps_df["timestamp"])

    accuracy_series = (
        pd.to_numeric(gps_df["accuracy"], errors="coerce").fillna(5.0)
        if "accuracy" in gps_df.columns
        else pd.Series(5.0, index=gps_df.index, dtype=np.float64)
    )

    out_df = pd.DataFrame(
        {
            "timestamp": iso_ts,
            "latitude": gps_df["latitude"],
            "longitude": gps_df["longitude"],
            "accuracy_m": accuracy_series,
            "speed_mps": pd.to_numeric(gps_df["speed"], errors="coerce"),
            "acc_x": gps_df["acc_x_dashboard"] / GRAVITY_MPS2,
            "acc_y": gps_df["acc_y_dashboard"] / GRAVITY_MPS2,
            "acc_z": gps_df["acc_z_dashboard"] / GRAVITY_MPS2,
            "gyro_x": gps_df["gyro_x_dashboard"] * DEG_TO_RAD,
            "gyro_y": gps_df["gyro_y_dashboard"] * DEG_TO_RAD,
            "gyro_z": gps_df["gyro_z_dashboard"] * DEG_TO_RAD,
            "label": _map_labels(lbl_df),
        }
    )

    before_drop = len(out_df)
    out_df = out_df[out_df["label"] != ""].reset_index(drop=True)
    dropped = before_drop - len(out_df)

    sampled = _downsample_preserving_severe(out_df, factor=DOWNSAMPLE_FACTOR)

    output_dir.mkdir(parents=True, exist_ok=True)
    out_path = output_dir / f"journey_{folder.name}.csv"
    sampled[OUTPUT_COLUMNS].to_csv(out_path, index=False)

    speed_kmh = sampled["speed_mps"] * 3.6
    acc_mag = np.sqrt(
        sampled["acc_x"] ** 2 + sampled["acc_y"] ** 2 + sampled["acc_z"] ** 2
    )
    counts = sampled["label"].value_counts().to_dict()

    return {
        "trip": folder.name,
        "output": out_path.relative_to(REPO_ROOT),
        "rows_25hz": len(sampled),
        "dropped": dropped,
        "duration_min": duration_min,
        "mean_speed_kmh": float(speed_kmh.mean()),
        "max_speed_kmh": float(speed_kmh.max()),
        "mean_acc_mag": float(acc_mag.mean()),
        "counts": counts,
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Convert Kaggle PVS datasets into RoadPulse 25 Hz journey CSVs."
    )
    parser.add_argument(
        "--pvs-dir",
        type=Path,
        default=DEFAULT_PVS_DIR,
        help="Root directory containing pvs* folders (default: ml/data/pvs).",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=DEFAULT_OUTPUT_DIR,
        help="Output directory for journey_*.csv files (default: ml/data/raw).",
    )
    args = parser.parse_args()

    if not args.pvs_dir.exists():
        print(f"ERROR: PVS directory not found: {args.pvs_dir}")
        return 1

    candidates = sorted(p for p in args.pvs_dir.glob("pvs*") if p.is_dir())
    if not candidates:
        print(f"No pvs* folders found in {args.pvs_dir}")
        return 1

    summaries: list[dict[str, object]] = []
    for folder in candidates:
        if not ((folder / GPS_MPU_FILENAME).exists() and (folder / LABELS_FILENAME).exists()):
            print(f"[SKIP] {folder.name}: missing required CSV(s)")
            continue
        print(f"Converting {folder.name}...")
        summaries.append(convert_pvs_folder(folder, args.output_dir))

    if not summaries:
        print("No valid PVS trips converted.")
        return 1

    print("\n=== PVS Conversion Diagnostic Table (25 Hz) ===")
    header = (
        f"{'Trip':<6} {'Rows':>7} {'Dur(m)':>7} {'AvgKm/h':>8} {'MaxKm/h':>8} {'AvgG':>6} "
        + " ".join(f"{cls:>9}" for cls in CLASSES_ORDER)
    )
    print(header)
    print("-" * len(header))
    for s in summaries:
        rows = int(s["rows_25hz"])
        counts: dict[str, int] = s["counts"]  # type: ignore[assignment]
        cls_str = " ".join(
            f"{(100.0 * int(counts.get(cls, 0)) / rows) if rows else 0.0:>8.2f}%"
            for cls in CLASSES_ORDER
        )
        print(
            f"{s['trip']:<6} {rows:>7} {float(s['duration_min']):>7.2f} "
            f"{float(s['mean_speed_kmh']):>8.2f} {float(s['max_speed_kmh']):>8.2f} "
            f"{float(s['mean_acc_mag']):>6.3f} {cls_str}"
        )
    print("-" * len(header))
    for s in summaries:
        print(f"Saved -> {s['output']} (dropped unlabeled: {s['dropped']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
