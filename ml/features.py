"""Reusable signal-processing and feature extraction for RoadPulse.

Unit contract (matches React Native Expo mobile app):
  - Accelerometer (`acc_x`, `acc_y`, `acc_z`): g (resting magnitude ≈ 1.0 g)
  - Gyroscope (`gyro_x`, `gyro_y`, `gyro_z`): rad/s
  - GPS speed (`speed_mps`): m/s

Shared by both offline training (`ml/`) and online FastAPI inference (Phase 4)
to eliminate train/serve skew.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pandas as pd
from scipy.signal import butter, filtfilt
from scipy.stats import kurtosis

CLASSES: list[str] = ["Normal", "Mild", "Moderate", "Severe"]
CLASS_TO_IDX: dict[str, int] = {label: idx for idx, label in enumerate(CLASSES)}
IDX_TO_CLASS: dict[int, str] = {idx: label for idx, label in enumerate(CLASSES)}

FEATURE_COLUMNS: list[str] = [
    "acc_mean",
    "acc_std",
    "acc_rms",
    "acc_max",
    "acc_p2p",
    "acc_kurtosis",
    "acc_energy",
    "spike_count",
    "gyro_mean",
    "gyro_std",
    "gyro_rms",
    "gyro_max",
    "avg_speed_kmh",
]

SPIKE_THRESHOLD_G = 0.35
MAX_GPS_ACCURACY_M = 25.0
SEVERE_IMPULSE_RATIO = 0.15
MIN_LABEL_PURITY = 0.75
HIGHPASS_CUTOFF_HZ = 0.5
HIGHPASS_ORDER = 2
MIN_HIGHPASS_FS_HZ = 15.0


def _estimate_sampling_rate_hz(timestamps_sec: np.ndarray) -> float:
    if timestamps_sec.size < 2:
        return 0.0
    diffs = np.diff(timestamps_sec)
    pos = diffs[diffs > 0]
    if pos.size == 0:
        return 0.0
    median_dt = float(np.median(pos))
    return 1.0 / median_dt if median_dt > 0 else 0.0


def _remove_gravity(acc_mag: np.ndarray, fs_hz: float) -> np.ndarray:
    """Remove static gravity (~1.0 g) via mean-centering + optional Butterworth HPF."""
    centered = acc_mag - float(np.mean(acc_mag))
    min_len = 3 * (HIGHPASS_ORDER + 1) + 1
    if fs_hz < MIN_HIGHPASS_FS_HZ or centered.size < min_len:
        return centered

    nyquist = 0.5 * fs_hz
    wn = HIGHPASS_CUTOFF_HZ / nyquist
    if not (0.0 < wn < 1.0):
        return centered

    try:
        b, a = butter(HIGHPASS_ORDER, wn, btype="highpass", analog=False)
        filtered = filtfilt(b, a, centered)
        if np.all(np.isfinite(filtered)):
            return filtered
    except Exception:
        pass
    return centered


def _compute_core_features(
    acc_x: np.ndarray,
    acc_y: np.ndarray,
    acc_z: np.ndarray,
    gyro_x: np.ndarray,
    gyro_y: np.ndarray,
    gyro_z: np.ndarray,
    speed_mps: np.ndarray,
    fs_hz: float,
) -> dict[str, float]:
    """Compute canonical FEATURE_COLUMNS from numpy arrays for a single window."""
    acc_mag = np.sqrt(acc_x**2 + acc_y**2 + acc_z**2)
    gyro_mag = np.sqrt(gyro_x**2 + gyro_y**2 + gyro_z**2)
    acc_dyn = _remove_gravity(acc_mag, fs_hz=fs_hz)

    acc_mean = float(np.mean(acc_mag))
    acc_std = float(np.std(acc_dyn))
    acc_rms = float(np.sqrt(np.mean(acc_dyn**2)))
    acc_max = float(np.max(np.abs(acc_dyn)))
    acc_p2p = float(np.max(acc_dyn) - np.min(acc_dyn))

    if acc_dyn.size >= 4 and acc_std > 1e-9:
        kurt_val = float(kurtosis(acc_dyn, fisher=True, bias=False))
        acc_kurtosis = kurt_val if math.isfinite(kurt_val) else 0.0
    else:
        acc_kurtosis = 0.0

    fft_mag = np.abs(np.fft.rfft(acc_dyn))
    acc_energy = float(np.mean(fft_mag**2)) if fft_mag.size > 0 else 0.0
    spike_count = int(np.sum(np.abs(acc_dyn) > SPIKE_THRESHOLD_G))

    gyro_mean = float(np.mean(gyro_mag))
    gyro_std = float(np.std(gyro_mag))
    gyro_rms = float(np.sqrt(np.mean(gyro_mag**2)))
    gyro_max = float(np.max(gyro_mag))

    clean_speed = np.where(np.isfinite(speed_mps) & (speed_mps >= 0.0), speed_mps, 0.0)
    avg_speed_kmh = float(np.mean(clean_speed) * 3.6) if clean_speed.size > 0 else 0.0

    return {
        "acc_mean": round(acc_mean, 6),
        "acc_std": round(acc_std, 6),
        "acc_rms": round(acc_rms, 6),
        "acc_max": round(acc_max, 6),
        "acc_p2p": round(acc_p2p, 6),
        "acc_kurtosis": round(acc_kurtosis, 6),
        "acc_energy": round(acc_energy, 6),
        "spike_count": float(spike_count),
        "gyro_mean": round(gyro_mean, 6),
        "gyro_std": round(gyro_std, 6),
        "gyro_rms": round(gyro_rms, 6),
        "gyro_max": round(gyro_max, 6),
        "avg_speed_kmh": round(avg_speed_kmh, 4),
    }


def _compute_gps_center(df: pd.DataFrame) -> tuple[float | None, float | None]:
    if "latitude" not in df.columns or "longitude" not in df.columns:
        return None, None

    valid_mask = df["latitude"].notna() & df["longitude"].notna()
    if "accuracy_m" in df.columns:
        valid_mask = valid_mask & (
            df["accuracy_m"].isna() | (df["accuracy_m"] <= MAX_GPS_ACCURACY_M)
        )
    valid = df.loc[valid_mask]
    if valid.empty:
        return None, None
    return (
        round(float(valid["latitude"].mean()), 7),
        round(float(valid["longitude"].mean()), 7),
    )


def extract_single_window_features(
    samples_df_or_list: pd.DataFrame | list[dict[str, Any]],
) -> dict[str, Any]:
    """Extract canonical FEATURE_COLUMNS from one window (DataFrame or list of dicts)."""
    df = (
        samples_df_or_list.copy()
        if isinstance(samples_df_or_list, pd.DataFrame)
        else pd.DataFrame(samples_df_or_list)
    )
    if df.empty:
        raise ValueError("Cannot extract features from empty sensor samples.")

    if "timestamp" in df.columns:
        df["_ts"] = pd.to_datetime(df["timestamp"], format="ISO8601", utc=True, errors="coerce")
        df = df.dropna(subset=["_ts"]).sort_values("_ts")
        ts_sec = (df["_ts"] - pd.Timestamp("1970-01-01", tz="UTC")).dt.total_seconds().to_numpy(dtype=np.float64)
        fs_hz = _estimate_sampling_rate_hz(ts_sec)
    else:
        fs_hz = 0.0

    def _col(name: str) -> np.ndarray:
        if name not in df.columns:
            return np.zeros(len(df), dtype=np.float64)
        return pd.to_numeric(df[name], errors="coerce").fillna(0.0).to_numpy(dtype=np.float64)

    feats = _compute_core_features(
        acc_x=_col("acc_x"),
        acc_y=_col("acc_y"),
        acc_z=_col("acc_z"),
        gyro_x=_col("gyro_x"),
        gyro_y=_col("gyro_y"),
        gyro_z=_col("gyro_z"),
        speed_mps=_col("speed_mps"),
        fs_hz=fs_hz,
    )
    center_lat, center_lon = _compute_gps_center(df)
    feats["sample_count"] = len(df)
    feats["center_lat"] = center_lat
    feats["center_lon"] = center_lon
    return feats


def _extract_group_windows(
    group_df: pd.DataFrame,
    journey_id: str | None,
    *,
    window_sec: float,
    overlap: float,
    min_samples: int,
    min_speed_kmh: float,
    filter_stationary: bool,
    has_label: bool,
    stats: dict[str, int],
) -> list[dict[str, Any]]:
    df = group_df.copy()
    df["_ts"] = pd.to_datetime(df["timestamp"], format="ISO8601", utc=True, errors="coerce")
    df = df.dropna(subset=["_ts"]).sort_values("_ts").reset_index(drop=True)
    if df.empty:
        return []

    ts_sec = (df["_ts"] - pd.Timestamp("1970-01-01", tz="UTC")).dt.total_seconds().to_numpy(dtype=np.float64)
    start_t = float(ts_sec[0])
    end_t = float(ts_sec[-1])
    step_sec = window_sec * (1.0 - overlap)
    if step_sec <= 0:
        raise ValueError("overlap must be strictly less than 1.0")

    def _arr(name: str) -> np.ndarray:
        if name not in df.columns:
            return np.zeros(len(df), dtype=np.float64)
        return pd.to_numeric(df[name], errors="coerce").fillna(0.0).to_numpy(dtype=np.float64)

    acc_x = _arr("acc_x")
    acc_y = _arr("acc_y")
    acc_z = _arr("acc_z")
    gyro_x = _arr("gyro_x")
    gyro_y = _arr("gyro_y")
    gyro_z = _arr("gyro_z")
    speed_mps = _arr("speed_mps")

    rows: list[dict[str, Any]] = []
    win_start = start_t
    while win_start <= end_t:
        win_end = win_start + window_sec
        lo = int(np.searchsorted(ts_sec, win_start, side="left"))
        hi = int(np.searchsorted(ts_sec, win_end, side="left"))
        count = hi - lo
        stats["total_candidates"] += 1

        if count < min_samples:
            stats["dropped_min_samples"] += 1
        else:
            win_df = df.iloc[lo:hi]
            win_label: str | None = None
            label_ok = True

            if has_label:
                raw_labels = win_df["label"].dropna().astype(str).str.strip()
                valid_labels = raw_labels[raw_labels.isin(CLASSES)]
                if len(valid_labels) == 0:
                    label_ok = False
                else:
                    total_valid = float(len(valid_labels))
                    severe_ratio = float((valid_labels == "Severe").sum()) / total_valid
                    if severe_ratio >= SEVERE_IMPULSE_RATIO:
                        win_label = "Severe"
                    else:
                        counts = valid_labels.value_counts()
                        top_label = str(counts.index[0])
                        purity = float(counts.iloc[0]) / total_valid
                        if top_label == "Severe" or purity < MIN_LABEL_PURITY:
                            label_ok = False
                        else:
                            win_label = top_label

            if not label_ok:
                stats["dropped_ambiguous"] += 1
            else:
                fs_hz = _estimate_sampling_rate_hz(ts_sec[lo:hi])
                feats = _compute_core_features(
                    acc_x=acc_x[lo:hi],
                    acc_y=acc_y[lo:hi],
                    acc_z=acc_z[lo:hi],
                    gyro_x=gyro_x[lo:hi],
                    gyro_y=gyro_y[lo:hi],
                    gyro_z=gyro_z[lo:hi],
                    speed_mps=speed_mps[lo:hi],
                    fs_hz=fs_hz,
                )

                if filter_stationary and feats["avg_speed_kmh"] < min_speed_kmh:
                    stats["dropped_stationary"] += 1
                else:
                    center_lat, center_lon = _compute_gps_center(win_df)
                    row: dict[str, Any] = {
                        "journey_id": journey_id,
                        "window_start": win_df["_ts"].iloc[0].isoformat(),
                        "center_lat": center_lat,
                        "center_lon": center_lon,
                        "sample_count": count,
                    }
                    if has_label:
                        row["label"] = win_label
                    row.update(feats)
                    rows.append(row)

        if win_end > end_t:
            break
        win_start += step_sec

    return rows


def extract_window_features(
    df: pd.DataFrame,
    window_sec: float = 3.0,
    overlap: float = 0.5,
    min_samples: int = 15,
    min_speed_kmh: float = 5.0,
    filter_stationary: bool = True,
) -> pd.DataFrame:
    """Slice raw sensor samples into overlapping windows and compute FEATURE_COLUMNS."""
    has_label = "label" in df.columns
    base_cols = ["journey_id", "window_start", "center_lat", "center_lon", "sample_count"]
    if has_label:
        base_cols.append("label")
    output_cols = base_cols + FEATURE_COLUMNS

    if df is None or df.empty:
        return pd.DataFrame(columns=output_cols)

    stats = {
        "total_candidates": 0,
        "dropped_min_samples": 0,
        "dropped_stationary": 0,
        "dropped_ambiguous": 0,
    }

    all_rows: list[dict[str, Any]] = []
    if "journey_id" in df.columns:
        for journey_id, group in df.groupby("journey_id", sort=False):
            all_rows.extend(
                _extract_group_windows(
                    group,
                    str(journey_id),
                    window_sec=window_sec,
                    overlap=overlap,
                    min_samples=min_samples,
                    min_speed_kmh=min_speed_kmh,
                    filter_stationary=filter_stationary,
                    has_label=has_label,
                    stats=stats,
                )
            )
    else:
        all_rows.extend(
            _extract_group_windows(
                df,
                None,
                window_sec=window_sec,
                overlap=overlap,
                min_samples=min_samples,
                min_speed_kmh=min_speed_kmh,
                filter_stationary=filter_stationary,
                has_label=has_label,
                stats=stats,
            )
        )

    out_df = (
        pd.DataFrame(all_rows)[output_cols]
        if all_rows
        else pd.DataFrame(columns=output_cols)
    )

    print("\n=== Window Extraction Diagnostics ===")
    print(f"Total candidate windows     : {stats['total_candidates']}")
    print(f"Dropped (< min_samples={min_samples})  : {stats['dropped_min_samples']}")
    print(f"Dropped (ambiguous label)   : {stats['dropped_ambiguous']}")
    print(f"Dropped (stationary < {min_speed_kmh:g} km/h): {stats['dropped_stationary']}")
    print(f"Final kept windows          : {len(out_df)}")
    if has_label and not out_df.empty:
        counts = out_df["label"].value_counts().to_dict()
        for cls in CLASSES:
            print(f"  {cls:<10}: {int(counts.get(cls, 0)):>5}")

    return out_df
