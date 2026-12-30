import * as SQLite from "expo-sqlite";

const DB_NAME = "roadpulse.db";
export const DEFAULT_API_URL = "http://https://roadpulse-api-3a2p.onrender.com";

let dbInstance = null;
let initPromise = null;

/**
 * Generate a collision-resistant UUID v4-like string without external native deps.
 */
export function generateId(prefix = "") {
  let uuid;
  if (typeof globalThis.crypto?.randomUUID === "function") {
    uuid = globalThis.crypto.randomUUID();
  } else {
    uuid = "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
      const r = (Math.random() * 16) | 0;
      const v = ch === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }
  return prefix ? `${prefix}-${uuid}` : uuid;
}

async function getDb() {
  if (dbInstance) {
    return dbInstance;
  }
  if (!initPromise) {
    initPromise = (async () => {
      const db = await SQLite.openDatabaseAsync(DB_NAME);
      await db.execAsync(`
        PRAGMA journal_mode = WAL;

        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT
        );

        CREATE TABLE IF NOT EXISTS pending_journeys (
          local_id TEXT PRIMARY KEY,
          server_journey_id TEXT,
          vehicle_type TEXT,
          label_mode INTEGER,
          notes TEXT,
          status TEXT,
          started_at TEXT,
          stopped_at TEXT,
          synced INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS pending_batches (
          batch_id TEXT PRIMARY KEY,
          local_journey_id TEXT,
          label TEXT,
          payload_json TEXT,
          sample_count INTEGER,
          created_at TEXT,
          attempts INTEGER DEFAULT 0,
          last_error TEXT
        );
      `);
      dbInstance = db;
      return db;
    })();
  }
  return initPromise;
}

/**
 * Initialize SQLite database schema and ensure persistent defaults exist.
 */
export async function initStorage() {
  const db = await getDb();

  const existingDeviceId = await getSetting("device_id");
  if (!existingDeviceId) {
    await setSetting("device_id", generateId("device"));
  }

  const existingApiUrl = await getSetting("api_url");
  if (!existingApiUrl) {
    await setSetting("api_url", DEFAULT_API_URL);
  }

  return db;
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                   */
/* -------------------------------------------------------------------------- */

export async function getSetting(key, fallback = null) {
  const db = await getDb();
  const row = await db.getFirstAsync(
    "SELECT value FROM settings WHERE key = ?",
    [key]
  );
  return row ? row.value : fallback;
}

export async function setSetting(key, value) {
  const db = await getDb();
  if (value === null || value === undefined) {
    await db.runAsync("DELETE FROM settings WHERE key = ?", [key]);
    return;
  }
  await db.runAsync(
    `INSERT INTO settings (key, value)
     VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, String(value)]
  );
}

export async function getAllSettings() {
  const db = await getDb();
  const rows = await db.getAllAsync("SELECT key, value FROM settings");
  const result = {};
  for (const row of rows) {
    result[row.key] = row.value;
  }
  return result;
}

export async function saveAuthSession({ token, user }) {
  await setSetting("auth_token", token ?? null);
  await setSetting("user_email", user?.email ?? null);
  await setSetting("user_name", user?.name ?? null);
  await setSetting("user_role", user?.role ?? null);
}

export async function clearAuthSession() {
  await setSetting("auth_token", null);
  await setSetting("user_email", null);
  await setSetting("user_name", null);
  await setSetting("user_role", null);
}

/* -------------------------------------------------------------------------- */
/* Pending Journeys                                                           */
/* -------------------------------------------------------------------------- */

export async function createLocalJourney({
  localId = generateId("journey"),
  vehicleType = "2-wheeler",
  labelMode = false,
  notes = null,
  startedAt = new Date().toISOString(),
}) {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO pending_journeys
      (local_id, server_journey_id, vehicle_type, label_mode, notes, status, started_at, stopped_at, synced)
     VALUES (?, NULL, ?, ?, ?, 'active', ?, NULL, 0)`,
    [localId, vehicleType, labelMode ? 1 : 0, notes, startedAt]
  );
  return {
    local_id: localId,
    server_journey_id: null,
    vehicle_type: vehicleType,
    label_mode: labelMode ? 1 : 0,
    notes,
    status: "active",
    started_at: startedAt,
    stopped_at: null,
    synced: 0,
  };
}

export async function getLocalJourney(localId) {
  const db = await getDb();
  return db.getFirstAsync(
    "SELECT * FROM pending_journeys WHERE local_id = ?",
    [localId]
  );
}

export async function setServerJourneyId(localId, serverJourneyId) {
  const db = await getDb();
  await db.runAsync(
    "UPDATE pending_journeys SET server_journey_id = ? WHERE local_id = ?",
    [serverJourneyId, localId]
  );
}

export async function markLocalJourneyStopped(
  localId,
  { notes = null, stoppedAt = new Date().toISOString() } = {}
) {
  const db = await getDb();
  if (notes !== null && notes !== undefined) {
    await db.runAsync(
      "UPDATE pending_journeys SET status = 'stopped', stopped_at = ?, notes = ? WHERE local_id = ?",
      [stoppedAt, notes, localId]
    );
  } else {
    await db.runAsync(
      "UPDATE pending_journeys SET status = 'stopped', stopped_at = ? WHERE local_id = ?",
      [stoppedAt, localId]
    );
  }
}

export async function markJourneySynced(localId) {
  const db = await getDb();
  await db.runAsync(
    "UPDATE pending_journeys SET synced = 1 WHERE local_id = ?",
    [localId]
  );
}

export async function getUnsyncedStartJourneys() {
  const db = await getDb();
  return db.getAllAsync(
    `SELECT * FROM pending_journeys
     WHERE server_journey_id IS NULL
     ORDER BY started_at ASC`
  );
}

export async function getReadyToStopJourneys() {
  const db = await getDb();
  return db.getAllAsync(
    `SELECT pj.*
     FROM pending_journeys pj
     WHERE pj.status = 'stopped'
       AND pj.synced = 0
       AND pj.server_journey_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM pending_batches pb
         WHERE pb.local_journey_id = pj.local_id
       )
     ORDER BY pj.stopped_at ASC`
  );
}

export async function getLocalJourneys() {
  const db = await getDb();
  return db.getAllAsync(
    "SELECT * FROM pending_journeys ORDER BY started_at DESC"
  );
}

/* -------------------------------------------------------------------------- */
/* Pending Batches                                                            */
/* -------------------------------------------------------------------------- */

export async function enqueueBatch({
  batchId = generateId("batch"),
  localJourneyId,
  label = null,
  samples,
  createdAt = new Date().toISOString(),
}) {
  const db = await getDb();
  const payload = {
    batch_id: batchId,
    label: label ?? null,
    samples,
  };
  await db.runAsync(
    `INSERT INTO pending_batches
      (batch_id, local_journey_id, label, payload_json, sample_count, created_at, attempts, last_error)
     VALUES (?, ?, ?, ?, ?, ?, 0, NULL)`,
    [
      batchId,
      localJourneyId,
      label ?? null,
      JSON.stringify(payload),
      samples.length,
      createdAt,
    ]
  );
  return {
    batch_id: batchId,
    local_journey_id: localJourneyId,
    sample_count: samples.length,
    created_at: createdAt,
  };
}

export async function getPendingBatchesForUpload(limit = 50) {
  const db = await getDb();
  return db.getAllAsync(
    `SELECT pb.*, pj.server_journey_id
     FROM pending_batches pb
     INNER JOIN pending_journeys pj
       ON pb.local_journey_id = pj.local_id
     WHERE pj.server_journey_id IS NOT NULL
     ORDER BY pb.created_at ASC
     LIMIT ?`,
    [limit]
  );
}

export async function deleteBatch(batchId) {
  const db = await getDb();
  await db.runAsync("DELETE FROM pending_batches WHERE batch_id = ?", [batchId]);
}

export async function recordBatchFailure(batchId, errorMessage) {
  const db = await getDb();
  await db.runAsync(
    `UPDATE pending_batches
     SET attempts = attempts + 1,
         last_error = ?
     WHERE batch_id = ?`,
    [String(errorMessage).slice(0, 500), batchId]
  );
}

/* -------------------------------------------------------------------------- */
/* Queue Stats                                                                */
/* -------------------------------------------------------------------------- */

export async function getQueueStats() {
  const db = await getDb();
  const batchRow = await db.getFirstAsync(
    `SELECT
       COUNT(*) AS pending_batches,
       COALESCE(SUM(sample_count), 0) AS pending_samples
     FROM pending_batches`
  );
  const journeyRow = await db.getFirstAsync(
    `SELECT COUNT(*) AS unsynced_journeys
     FROM pending_journeys
     WHERE synced = 0`
  );
  return {
    pendingBatches: Number(batchRow?.pending_batches ?? 0),
    pendingSamples: Number(batchRow?.pending_samples ?? 0),
    unsyncedJourneys: Number(journeyRow?.unsynced_journeys ?? 0),
  };
}
