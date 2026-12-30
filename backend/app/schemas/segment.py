from __future__ import annotations

from datetime import datetime
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

GeoJSONGeometry = dict[str, Any]
MaintenanceStatus = Literal["Pending", "Scheduled", "In Progress", "Repaired"]


class SegmentMaintenanceUpdateRequest(BaseModel):
    maintenance_status: MaintenanceStatus
    scheduled_date: Optional[str] = None
    authority_notes: Optional[str] = None


class SegmentFeatureProperties(BaseModel):
    segment_id: str
    segment_key: str
    health_score: float
    condition: str
    quality_label: str
    color_hex: str
    score_timeline: list[dict[str, Any]] = Field(default_factory=list)
    status_tag: str = "Early Monitoring"
    plain_english: str = ""
    pass_count: int
    defect_count: int
    priority_score: float
    priority_tier: str
    trend_label: str
    slope_per_day: float
    predicted_score_30d: float
    maintenance_status: str = "Pending"
    scheduled_date: Optional[str] = None
    last_updated: datetime


class SegmentFeature(BaseModel):
    type: Literal["Feature"] = "Feature"
    geometry: GeoJSONGeometry
    properties: SegmentFeatureProperties


class SegmentFeatureCollection(BaseModel):
    type: Literal["FeatureCollection"] = "FeatureCollection"
    features: list[SegmentFeature]


class HealthHistoryEntry(BaseModel):
    id: str
    segment_id: str
    journey_id: str
    window_id: Optional[str] = None
    recorded_at: datetime
    health_score: float
    condition: str
    cluster_pattern: str = "Unknown"
    spike_count: int = 0
    avg_speed_kmh: float = 0.0
    acc_std: float = 0.0
    acc_rms: float = 0.0
    gyro_std: float = 0.0
    scoring_source: str = "ml_rf_kmeans_v1"


class DeteriorationForecast(BaseModel):
    slope_per_day: float
    predicted_score_30d: float
    trend_label: str
    r2_score: Optional[float] = None


class DefectFeatureProperties(BaseModel):
    defect_id: str
    segment_id: str
    journey_id: Optional[str] = None
    condition: str
    cluster_pattern: str
    occurrence_count: int
    is_recurring: bool
    avg_severity_score: float
    first_seen_at: datetime
    last_seen_at: datetime


class DefectFeature(BaseModel):
    type: Literal["Feature"] = "Feature"
    geometry: GeoJSONGeometry
    properties: DefectFeatureProperties


class DefectFeatureCollection(BaseModel):
    type: Literal["FeatureCollection"] = "FeatureCollection"
    features: list[DefectFeature]


class SegmentHistoryResponse(BaseModel):
    segment: dict[str, Any]
    history: list[HealthHistoryEntry]
    forecast: DeteriorationForecast
    deterioration: DeteriorationForecast
    nearby_defects: list[dict[str, Any]]


class PrioritySegmentItem(BaseModel):
    rank: int
    segment_id: str
    segment_key: str
    priority_score: float
    priority_tier: str
    health_score: float
    condition: str
    quality_label: str
    color_hex: str
    pass_count: int
    defect_count: int
    trend_label: str
    slope_per_day: float
    predicted_score_30d: float
    center_lat: float
    center_lon: float
    geometry: GeoJSONGeometry
    maintenance_status: str = "Pending"
    scheduled_date: Optional[str] = None
    last_updated: datetime
    scoring_source: str


class PriorityListResponse(BaseModel):
    count: int
    segments: list[PrioritySegmentItem]
