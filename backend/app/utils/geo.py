from __future__ import annotations

import math

# ~40 meters at the equator (1 degree latitude ≈ 111,320 m -> 40 / 111,320 ≈ 0.0003593)
GRID_SIZE_DEG = 0.00036
EARTH_RADIUS_KM = 6371.0088


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Return great-circle distance in kilometers between two WGS84 coordinates."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lon2 - lon1)

    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return EARTH_RADIUS_KM * c


def compute_segment_grid(lat: float, lon: float) -> tuple[str, float, float]:
    """Map a lat/lon coordinate to a ~40m spatial grid segment key and cell center.

    Returns (segment_key, cell_center_lat, cell_center_lon).
    """
    lat_bucket = round(lat / GRID_SIZE_DEG)
    lon_bucket = round(lon / GRID_SIZE_DEG)
    center_lat = round(lat_bucket * GRID_SIZE_DEG, 6)
    center_lon = round(lon_bucket * GRID_SIZE_DEG, 6)
    segment_key = f"g:{lat_bucket}:{lon_bucket}"
    return segment_key, center_lat, center_lon
