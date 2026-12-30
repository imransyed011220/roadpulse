from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, Field

VehicleType = Literal["2-wheeler", "4-wheeler", "auto", "bus"]
JourneyStatus = Literal["active", "completed"]


class JourneyStartRequest(BaseModel):
    device_id: str = Field(..., min_length=1, max_length=128)
    vehicle_type: VehicleType = "2-wheeler"
    label_mode: bool = False
    notes: Optional[str] = Field(default=None, max_length=1000)


class JourneyStopRequest(BaseModel):
    notes: Optional[str] = Field(default=None, max_length=1000)


class JourneyStartResponse(BaseModel):
    journey_id: str
    status: JourneyStatus
    device_id: str
    vehicle_type: VehicleType
    label_mode: bool
    started_at: datetime


class JourneySummaryResponse(BaseModel):
    id: str
    user_id: Optional[str] = None
    device_id: str
    vehicle_type: VehicleType
    label_mode: bool
    status: JourneyStatus
    notes: Optional[str] = None
    started_at: datetime
    ended_at: Optional[datetime] = None
    duration_sec: Optional[float] = None
    duration_seconds: Optional[float] = None
    distance_km: Optional[float] = None
    avg_health_score: Optional[float] = None
    min_health_score: Optional[float] = None
    worst_condition: Optional[str] = None
    condition_breakdown: dict[str, int] = Field(default_factory=dict)
    defects_detected: int = 0
    scoring_source: Optional[str] = None
    batch_count: int = 0
    sample_count: int = 0
    window_count: int = 0


class JourneyListResponse(BaseModel):
    total: int
    limit: int
    skip: int
    journeys: list[JourneySummaryResponse]
