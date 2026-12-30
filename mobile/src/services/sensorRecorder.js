import {
  activateKeepAwakeAsync,
  deactivateKeepAwakeAsync,
} from "expo-keep-awake";
import * as Location from "expo-location";
import { Accelerometer, Gyroscope } from "expo-sensors";

import {
  createLocalJourney,
  enqueueBatch,
  generateId,
  initStorage,
  markLocalJourneyStopped,
} from "./storage";
import { syncNow } from "./syncEngine";

const SENSOR_INTERVAL_MS = 40; // ~25 Hz
const GPS_INTERVAL_MS = 1000; // 1 Hz
const BATCH_FLUSH_INTERVAL_MS = 5000; // 5 s
const UI_TELEMETRY_INTERVAL_MS = 250; // ~4 Hz
const MAX_SAMPLES_PER_BATCH = 1000; // Matches backend SensorBatchRequest validation

let recording = false;
let activeLocalJourneyId = null;
let activeLabelMode = false;
let activeLabel = null;
let startedAtMs = 0;
let totalSamplesCaptured = 0;
let batchesQueued = 0;

// High-frequency mutable buffer (intentionally kept outside React state)
let sampleBuffer = [];

let latestAcc = { x: 0, y: 0, z: 0 };
let latestGyro = { x: 0, y: 0, z: 0 };
let latestGps = null;

let accSubscription = null;
let gyroSubscription = null;
let locationSubscription = null;
let sampleTimer = null;
let flushTimer = null;
let telemetryTimer = null;
let telemetryCallback = null;

function cleanupListenersAndTimers() {
  if (sampleTimer) {
    clearInterval(sampleTimer);
    sampleTimer = null;
  }
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  if (telemetryTimer) {
    clearInterval(telemetryTimer);
    telemetryTimer = null;
  }
  if (accSubscription) {
    accSubscription.remove();
    accSubscription = null;
  }
  if (gyroSubscription) {
    gyroSubscription.remove();
    gyroSubscription = null;
  }
  if (locationSubscription) {
    locationSubscription.remove();
    locationSubscription = null;
  }
  deactivateKeepAwakeAsync().catch(() => {});
}

function captureSample() {
  const sample = {
    timestamp: new Date().toISOString(),
    latitude: latestGps?.latitude ?? null,
    longitude: latestGps?.longitude ?? null,
    accuracy_m: latestGps?.accuracy_m ?? null,
    speed_mps: latestGps?.speed_mps ?? null,
    acc_x: latestAcc.x,
    acc_y: latestAcc.y,
    acc_z: latestAcc.z,
    gyro_x: latestGyro.x,
    gyro_y: latestGyro.y,
    gyro_z: latestGyro.z,
  };
  sampleBuffer.push(sample);
  totalSamplesCaptured += 1;
}

async function flushBufferToStorage({ triggerSync = true } = {}) {
  if (!activeLocalJourneyId || sampleBuffer.length === 0) {
    return 0;
  }

  const drained = sampleBuffer;
  sampleBuffer = [];
  const labelForBatch = activeLabelMode ? activeLabel : null;
  const localJourneyId = activeLocalJourneyId;

  let persisted = 0;
  for (let i = 0; i < drained.length; i += MAX_SAMPLES_PER_BATCH) {
    const chunk = drained.slice(i, i + MAX_SAMPLES_PER_BATCH);
    await enqueueBatch({
      batchId: generateId("batch"),
      localJourneyId,
      label: labelForBatch,
      samples: chunk,
    });
    batchesQueued += 1;
    persisted += chunk.length;
  }

  if (triggerSync) {
    // Fire and forget in background so sensor capture never stalls.
    syncNow().catch(() => {});
  }

  return persisted;
}

function emitTelemetry() {
  if (!telemetryCallback) {
    return;
  }
  telemetryCallback({
    recording,
    localJourneyId: activeLocalJourneyId,
    labelMode: activeLabelMode,
    activeLabel,
    accelerometer: { ...latestAcc },
    gyroscope: { ...latestGyro },
    gps: latestGps ? { ...latestGps } : null,
    speedKmh:
      latestGps?.speed_mps !== null && latestGps?.speed_mps !== undefined
        ? Number((latestGps.speed_mps * 3.6).toFixed(1))
        : 0,
    sampleCount: totalSamplesCaptured,
    bufferedSamples: sampleBuffer.length,
    batchesQueued,
    elapsedSeconds: startedAtMs
      ? Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000))
      : 0,
  });
}

/**
 * Update the active road-condition label mid-drive (used when labelMode=true).
 */
export function setActiveLabel(label) {
  activeLabel = label || null;
  emitTelemetry();
}

export function isRecording() {
  return recording;
}

/**
 * Start a new offline-first recording session.
 * Cleans up all listeners and keep-awake safely if permissions fail or startup throws.
 */
export async function startRecording({
  vehicleType = "2-wheeler",
  labelMode = false,
  initialLabel = "Normal",
  notes = null,
  onTelemetry = null,
} = {}) {
  if (recording) {
    throw new Error("A recording session is already active.");
  }

  await initStorage();

  // Reset transient readings before starting a fresh journey.
  latestAcc = { x: 0, y: 0, z: 0 };
  latestGyro = { x: 0, y: 0, z: 0 };
  latestGps = null;
  sampleBuffer = [];
  totalSamplesCaptured = 0;
  batchesQueued = 0;
  activeLabelMode = Boolean(labelMode);
  activeLabel = activeLabelMode ? initialLabel : null;
  telemetryCallback = onTelemetry;

  try {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (permission.status !== "granted") {
      throw new Error("Location permission is required to record a journey.");
    }

    await activateKeepAwakeAsync();

    const localJourney = await createLocalJourney({
      vehicleType,
      labelMode: activeLabelMode,
      notes,
    });
    activeLocalJourneyId = localJourney.local_id;
    startedAtMs = Date.now();
    recording = true;

    Accelerometer.setUpdateInterval(SENSOR_INTERVAL_MS);
    Gyroscope.setUpdateInterval(SENSOR_INTERVAL_MS);

    accSubscription = Accelerometer.addListener((data) => {
      latestAcc = data;
    });

    gyroSubscription = Gyroscope.addListener((data) => {
      latestGyro = data;
    });

    locationSubscription = await Location.watchPositionAsync(
      {
        accuracy: Location.Accuracy.High,
        timeInterval: GPS_INTERVAL_MS,
        distanceInterval: 0,
      },
      (result) => {
        const coords = result.coords;
        latestGps = {
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracy_m: coords.accuracy ?? null,
          speed_mps:
            coords.speed !== null && coords.speed !== undefined && coords.speed >= 0
              ? coords.speed
              : null,
        };
      }
    );

    sampleTimer = setInterval(captureSample, SENSOR_INTERVAL_MS);
    flushTimer = setInterval(() => {
      flushBufferToStorage({ triggerSync: true }).catch(() => {});
    }, BATCH_FLUSH_INTERVAL_MS);
    telemetryTimer = setInterval(emitTelemetry, UI_TELEMETRY_INTERVAL_MS);

    // Kick off background sync to register journey_id on server if online.
    syncNow().catch(() => {});
    emitTelemetry();

    return localJourney;
  } catch (error) {
    cleanupListenersAndTimers();
    recording = false;
    activeLocalJourneyId = null;
    startedAtMs = 0;
    telemetryCallback = null;
    throw error;
  }
}

/**
 * Stop recording, flush remaining buffered samples, mark journey stopped, and trigger sync.
 */
export async function stopRecording({ notes = null } = {}) {
  const localJourneyId = activeLocalJourneyId;
  const elapsedSeconds = startedAtMs
    ? Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000))
    : 0;

  // Stop collecting immediately so no new samples arrive during flush.
  cleanupListenersAndTimers();
  recording = false;

  try {
    if (localJourneyId) {
      await flushBufferToStorage({ triggerSync: false });
      await markLocalJourneyStopped(localJourneyId, { notes });
      syncNow().catch(() => {});
    }
  } finally {
    const result = {
      localJourneyId,
      totalSamplesCaptured,
      batchesQueued,
      elapsedSeconds,
    };
    activeLocalJourneyId = null;
    startedAtMs = 0;
    emitTelemetry();
    telemetryCallback = null;
    return result;
  }
}
