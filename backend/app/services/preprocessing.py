"""Sensor batch preprocessing and sliding-window feature extraction.

Matches the exact unit contract and math of `ml/features.py` so live FastAPI
inference has zero train/serve skew with the trained Random Forest & K-Means models:
  - Accelerometer (`acc_x`, `acc_y`, `acc_z`): g (resting ≈ 1.0 g)
  - Gyroscope (`gyro_x`, `gyro_y`, `gyro_z`): rad/s
  - GPS speed (`speed_mps`): m/s
"""

from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any

import numpy as np
from scipy.signal import butter, filtfilt
from scipy.stats import kurtosis

from app.schemas.sensor import SensorSample

WINDOW_SECONDS = 3.0
MAX_GPS_ACCURACY_M = 25.0
STATIONARY_SPEED_KMH = 5.0
SPIKE_THRESHOLD_G = 0.35
HIGHPASS_CUTOFF_HZ = 0.5
HIGHPASS_ORDER = 2
MIN_HIGHPASS_FS_HZ = 15.0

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


def parse_timestamp(value: datetime | str) -> datetime:
    """Parse a datetime or ISO-8601 string into a timezone-aware UTC datetime."""
    if isinstance(value, datetime):
        dt = value
    else:
        normalized = value.strip()
        if normalized.endswith("Z"):
            normalized = normalized[:-1] + "+00:00"
        dt = datetime.fromisoformat(normalized)

    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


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


def _compute_window_features(win_samples: list[tuple[datetime, SensorSample]]) -> dict[str, Any]:
    """Compute canonical FEATURE_COLUMNS and spatial summary for one window."""
    ts_sec = np.array([dt.timestamp() for dt, _ in win_samples], dtype=np.float64)
    fs_hz = _estimate_sampling_rate_hz(ts_sec)

    acc_x = np.array([s.acc_x for _, s in win_samples], dtype=np.float64)
    acc_y = np.array([s.acc_y for _, s in win_samples], dtype=np.float64)
    acc_z = np.array([s.acc_z for _, s in win_samples], dtype=np.float64)
    gyro_x = np.array([s.gyro_x for _, s in win_samples], dtype=np.float64)
    gyro_y = np.array([s.gyro_y for _, s in win_samples], dtype=np.float64)
    gyro_z = np.array([s.gyro_z for _, s in win_samples], dtype=np.float64)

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

    valid_speeds = [
        float(s.speed_mps)
        for _, s in win_samples
        if s.speed_mps is not None and math.isfinite(s.speed_mps) and s.speed_mps >= 0.0
    ]
    avg_speed_kmh = (
        round((sum(valid_speeds) / len(valid_speeds)) * 3.6, 4)
        if valid_speeds
        else 0.0
    )

    # Filter GPS readings with accuracy_m <= 25 m
    valid_gps = [
        (float(s.latitude), float(s.longitude))
        for _, s in win_samples
        if s.latitude is not None
        and s.longitude is not None
        and (s.accuracy_m is None or s.accuracy_m <= MAX_GPS_ACCURACY_M)
    ]
    if valid_gps:
        center_lat: float | None = round(sum(lat for lat, _ in valid_gps) / len(valid_gps), 7)
        center_lon: float | None = round(sum(lon for _, lon in valid_gps) / len(valid_gps), 7)
        start_lat: float | None = round(valid_gps[0][0], 7)
        start_lon: float | None = round(valid_gps[0][1], 7)
        end_lat: float | None = round(valid_gps[-1][0], 7)
        end_lon: float | None = round(valid_gps[-1][1], 7)
    else:
        center_lat = None
        center_lon = None
        start_lat = None
        start_lon = None
        end_lat = None
        end_lon = None

    return {
        "window_start": win_samples[0][0],
        "window_end": win_samples[-1][0],
        "sample_count": len(win_samples),
        "acc_mean": round(acc_mean, 6),
        "acc_std": round(acc_std, 6),
        "acc_rms": round(acc_rms, 6),
        "acc_max": round(acc_max, 6),
        "acc_p2p": round(acc_p2p, 6),
        "acc_kurtosis": round(acc_kurtosis, 6),
        "acc_energy": round(acc_energy, 6),
        "spike_count": spike_count,
        "gyro_mean": round(gyro_mean, 6),
        "gyro_std": round(gyro_std, 6),
        "gyro_rms": round(gyro_rms, 6),
        "gyro_max": round(gyro_max, 6),
        "avg_speed_kmh": avg_speed_kmh,
        "is_stationary": avg_speed_kmh < STATIONARY_SPEED_KMH,
        "center_lat": center_lat,
        "center_lon": center_lon,
        "start_lat": start_lat,
        "start_lon": start_lon,
        "end_lat": end_lat,
        "end_lon": end_lon,
    }


def extract_windows_from_batch(
    samples: list[SensorSample],
    window_sec: float = WINDOW_SECONDS,
) -> list[dict[str, Any]]:
    """Sort samples chronologically, slice into non-overlapping 3-second windows,
    and extract canonical ML features + spatial endpoints for each window.
    """
    if not samples:
        return []

    parsed: list[tuple[datetime, SensorSample]] = [
        (parse_timestamp(s.timestamp), s) for s in samples
    ]
    parsed.sort(key=lambda pair: pair[0])

    anchor = parsed[0][0]
    buckets: dict[int, list[tuple[datetime, SensorSample]]] = {}
    for dt, sample in parsed:
        elapsed = max(0.0, (dt - anchor).total_seconds())
        idx = int(elapsed // window_sec)
        buckets.setdefault(idx, []).append((dt, sample))

    windows: list[dict[str, Any]] = []
    for window_index, bucket_key in enumerate(sorted(buckets.keys())):
        win_data = _compute_window_features(buckets[bucket_key])
        win_data["window_index"] = window_index
        windows.append(win_data)

    return windows
