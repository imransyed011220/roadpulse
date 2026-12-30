import NetInfo from "@react-native-community/netinfo";

import * as api from "./api";
import {
  deleteBatch,
  getPendingBatchesForUpload,
  getQueueStats,
  getReadyToStopJourneys,
  getSetting,
  getUnsyncedStartJourneys,
  initStorage,
  markJourneySynced,
  recordBatchFailure,
  setServerJourneyId,
} from "./storage";

let isSyncing = false;
let netInfoUnsubscribe = null;
let statusListener = null;
let wasConnected = true;

async function emitStatus(patch = {}) {
  if (!statusListener) {
    return;
  }
  try {
    const queue = await getQueueStats();
    statusListener({
      isSyncing,
      ...queue,
      ...patch,
    });
  } catch {
    // Swallow listener errors so background sync never crashes.
  }
}

/**
 * Synchronize local pending journeys and queued sensor batches with FastAPI.
 */
export async function syncNow() {
  if (isSyncing) {
    return { skipped: true, reason: "already_syncing" };
  }

  isSyncing = true;
  let startedCount = 0;
  let uploadedBatches = 0;
  const completedSummaries = [];
  let lastError = null;

  try {
    await initStorage();

    const netState = await NetInfo.fetch();
    const isOnline =
      Boolean(netState.isConnected) && netState.isInternetReachable !== false;

    if (!isOnline) {
      await emitStatus({ online: false, state: "offline" });
      return {
        skipped: true,
        reason: "offline",
        startedCount,
        uploadedBatches,
        completedSummaries,
      };
    }

    await emitStatus({ online: true, state: "syncing", lastError: null });

    const deviceId = await getSetting("device_id", "unknown-device");

    // 1. Register any locally created journeys that do not yet have a server_journey_id
    const pendingStarts = await getUnsyncedStartJourneys();
    for (const journey of pendingStarts) {
      try {
        const res = await api.startJourney({
          device_id: deviceId,
          vehicle_type: journey.vehicle_type || "2-wheeler",
          label_mode: Boolean(journey.label_mode),
          notes: journey.notes ?? null,
        });
        await setServerJourneyId(journey.local_id, res.journey_id);
        startedCount += 1;
      } catch (error) {
        lastError = error.message;
        await emitStatus({
          online: true,
          state: "error",
          lastError,
        });
        return {
          skipped: false,
          error: lastError,
          startedCount,
          uploadedBatches,
          completedSummaries,
        };
      }
    }

    // 2. Upload oldest pending batches for journeys that now have a server_journey_id
    while (true) {
      const batches = await getPendingBatchesForUpload(25);
      if (!batches.length) {
        break;
      }

      let halted = false;
      for (const row of batches) {
        let payload;
        try {
          payload = JSON.parse(row.payload_json);
        } catch (parseErr) {
          await recordBatchFailure(row.batch_id, `Invalid JSON: ${parseErr.message}`);
          lastError = `Invalid queued batch payload: ${row.batch_id}`;
          halted = true;
          break;
        }

        try {
          const result = await api.uploadBatch(row.server_journey_id, payload);
          // Backend returns HTTP 200 for both new and duplicate=true idempotent retries
          if (result && (result.duplicate === true || result.window_count !== undefined)) {
            await deleteBatch(row.batch_id);
            uploadedBatches += 1;
            await emitStatus({
              online: true,
              state: "syncing",
              lastSyncedAt: new Date().toISOString(),
            });
          } else {
            await deleteBatch(row.batch_id);
            uploadedBatches += 1;
          }
        } catch (error) {
          await recordBatchFailure(row.batch_id, error.message);
          lastError = error.message;
          halted = true;
          break;
        }
      }

      if (halted) {
        await emitStatus({
          online: true,
          state: "error",
          lastError,
        });
        return {
          skipped: false,
          error: lastError,
          startedCount,
          uploadedBatches,
          completedSummaries,
        };
      }
    }

    // 3. Finalize stopped journeys that have zero remaining pending batches
    const readyToStop = await getReadyToStopJourneys();
    for (const journey of readyToStop) {
      try {
        const summary = await api.stopJourney(journey.server_journey_id, {
          notes: journey.notes ?? null,
        });
        await markJourneySynced(journey.local_id);
        completedSummaries.push(summary);
      } catch (error) {
        lastError = error.message;
        await emitStatus({
          online: true,
          state: "error",
          lastError,
        });
        return {
          skipped: false,
          error: lastError,
          startedCount,
          uploadedBatches,
          completedSummaries,
        };
      }
    }

    await emitStatus({
      online: true,
      state: "idle",
      lastError: null,
      lastSyncedAt: new Date().toISOString(),
      completedSummaries: completedSummaries.length ? completedSummaries : undefined,
    });

    return {
      skipped: false,
      error: null,
      startedCount,
      uploadedBatches,
      completedSummaries,
    };
  } finally {
    isSyncing = false;
  }
}

/**
 * Subscribe to NetInfo connectivity changes and automatically trigger syncNow() on reconnect.
 */
export function startAutoSync(onStatusChange = null) {
  statusListener = onStatusChange;

  if (netInfoUnsubscribe) {
    netInfoUnsubscribe();
    netInfoUnsubscribe = null;
  }

  netInfoUnsubscribe = NetInfo.addEventListener((state) => {
    const isOnline =
      Boolean(state.isConnected) && state.isInternetReachable !== false;

    if (isOnline && !wasConnected) {
      syncNow();
    } else {
      emitStatus({ online: isOnline, state: isOnline ? "idle" : "offline" });
    }
    wasConnected = isOnline;
  });

  // Perform an initial status emit and best-effort sync.
  syncNow();
}

export function stopAutoSync() {
  if (netInfoUnsubscribe) {
    netInfoUnsubscribe();
    netInfoUnsubscribe = null;
  }
  statusListener = null;
}
