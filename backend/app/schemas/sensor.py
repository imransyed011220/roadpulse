from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, Field

RoadCondition = Literal["Normal", "Mild", "Moderate", "Severe"]


class SensorSample(BaseModel):
    timestamp: datetime | str
    latitude: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    longitude: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    accuracy_m: Optional[float] = Field(default=None, ge=0.0)
    speed_mps: Optional[float] = Field(default=None, ge=0.0)
    acc_x: float
    acc_y: float
    acc_z: float
    gyro_x: float
    gyro_y: float
    gyro_z: float


class SensorBatchRequest(BaseModel):
    batch_id: str = Field(..., min_length=1, max_length=128)
    label: Optional[RoadCondition] = None
    samples: list[SensorSample] = Field(..., min_length=1, max_length=1000)


class BatchIngestionResponse(BaseModel):
    journey_id: str
    batch_id: str
    duplicate: bool
    sample_count: int
    window_count: int
    geolocated_window_count: int
    segments_updated: int
    defects_detected: int = 0
    raw_batch_saved: bool
    avg_health_score: Optional[float] = None
    avg_provisional_score: Optional[float] = None
    scoring_source: str = "ml_rf_kmeans_v1"
