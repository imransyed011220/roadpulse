from __future__ import annotations

import csv
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
from typing import Optional

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
CSV_FILE = DATA_DIR / "sensor_data.csv"
CSV_LOCK = Lock()

CSV_COLUMNS = [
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

app = FastAPI(title="RoadPulse Sensor API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class SensorRecord(BaseModel):
    timestamp: str
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy_m: Optional[float] = None
    speed_mps: Optional[float] = None
    acc_x: Optional[float] = None
    acc_y: Optional[float] = None
    acc_z: Optional[float] = None
    gyro_x: Optional[float] = None
    gyro_y: Optional[float] = None
    gyro_z: Optional[float] = None


def ensure_csv() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)

    if not CSV_FILE.exists() or CSV_FILE.stat().st_size == 0:
        with CSV_FILE.open("w", newline="", encoding="utf-8") as file:
            csv.DictWriter(file, fieldnames=CSV_COLUMNS).writeheader()


@app.on_event("startup")
def startup() -> None:
    ensure_csv()


@app.get("/")
def root():
    return {
        "project": "RoadPulse",
        "message": "Sensor API is running",
        "docs": "/docs",
    }


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "service": "RoadPulse Sensor API",
    }


@app.post("/api/sensor")
def save_sensor(record: SensorRecord):
    ensure_csv()

    row = record.model_dump()
    if not row["timestamp"]:
        row["timestamp"] = datetime.now(timezone.utc).isoformat()

    with CSV_LOCK:
        with CSV_FILE.open("a", newline="", encoding="utf-8") as file:
            csv.DictWriter(file, fieldnames=CSV_COLUMNS).writerow(row)

    return {"saved": True}


@app.get("/api/sensor/latest")
def latest_sensor():
    ensure_csv()

    with CSV_FILE.open("r", newline="", encoding="utf-8") as file:
        rows = list(csv.DictReader(file))

    return rows[-1] if rows else {"message": "No sensor records yet"}


@app.get("/api/sensor/count")
def sensor_count():
    ensure_csv()

    with CSV_FILE.open("r", newline="", encoding="utf-8") as file:
        count = max(sum(1 for _ in file) - 1, 0)

    return {"count": count}


@app.delete("/api/sensor")
def clear_sensor_data():
    with CSV_LOCK:
        with CSV_FILE.open("w", newline="", encoding="utf-8") as file:
            csv.DictWriter(file, fieldnames=CSV_COLUMNS).writeheader()

    return {"cleared": True}
