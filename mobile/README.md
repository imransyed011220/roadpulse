# RoadPulse Mobile — Milestone 1

This is a real Expo project. It already contains `package.json`.

## Install

PowerShell:

```powershell
cd C:\Users\imran\Documents\roadpulse_starter_v2\mobile
npm install
```

## Run

```powershell
npx expo start
```

Open the project on your Android phone with Expo Go.

## Connect to the laptop

1. Start the FastAPI backend first.
2. Run `ipconfig` on the laptop.
3. Find the Wi-Fi IPv4 address, for example `192.168.1.5`.
4. In `App.js`, set:

```javascript
const DEFAULT_API_URL = "http://192.168.1.5:8000";
```

5. Laptop and phone must use the same Wi-Fi.
6. Start the app.
7. Press `Test Laptop`.
8. Allow Location permission.
9. Press `Start Collection`.

The app reads:

- Accelerometer
- Gyroscope
- GPS

and sends one combined record per second to FastAPI.

FastAPI stores the records in:

`backend\data\sensor_data.csv`
