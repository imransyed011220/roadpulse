# RoadPulse Backend — Milestone 1

This backend only verifies phone sensor collection.

Phone:
- GPS
- Accelerometer
- Gyroscope

Laptop:
- FastAPI
- CSV storage

## Install

PowerShell:

```powershell
cd C:\Users\imran\Documents\roadpulse_starter_v2\backend
py -3.13 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
```

## Start

```powershell
uvicorn app:app --host 0.0.0.0 --port 8000
```

Open on the laptop:

`http://127.0.0.1:8000/docs`

The phone and laptop must be on the same Wi-Fi network.

Find the laptop IPv4 address:

```powershell
ipconfig
```

Example:

`192.168.1.5`

The mobile app then uses:

`http://192.168.1.5:8000`

Sensor records are saved to:

`backend\data\sensor_data.csv`
