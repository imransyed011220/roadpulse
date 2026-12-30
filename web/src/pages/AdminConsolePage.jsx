import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  Lock,
  RefreshCw,
  Server,
  Trash2,
} from "lucide-react";
import { cleanupRawBatches, getAdminSystemStatus } from "../api/client";

const ADMIN_PIN = String(import.meta.env.VITE_ADMIN_PIN || "2466");
const SESSION_KEY = "roadpulse_admin_unlocked";

const COLLECTION_ORDER = [
  { key: "road_segments", note: "Permanent compacted segments" },
  { key: "health_history", note: "Permanent historical snapshots" },
  { key: "defects", note: "Permanent defect hotspots" },
  { key: "journeys", note: "Permanent trip metadata" },
  { key: "sensor_windows", note: "Auto-expires after 30 days (TTL)" },
  { key: "raw_batches", note: "Auto-expires after 7 days (TTL)" },
  { key: "users", note: "Registered accounts" },
];

function formatDateTime(iso) {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export default function AdminConsolePage() {
  const [unlocked, setUnlocked] = useState(() => {
    try {
      return sessionStorage.getItem(SESSION_KEY) === "true";
    } catch {
      return false;
    }
  });
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState(null);

  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [purging, setPurging] = useState(false);
  const [purgeMsg, setPurgeMsg] = useState(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getAdminSystemStatus();
      setStatus(data);
    } catch (err) {
      setError(
        err?.response?.data?.detail ||
          err?.message ||
          "Could not load system status from backend."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (unlocked) {
      loadStatus();
    }
  }, [unlocked, loadStatus]);

  const handleUnlock = (e) => {
    e.preventDefault();
    if (pinInput.trim() === ADMIN_PIN) {
      try {
        sessionStorage.setItem(SESSION_KEY, "true");
      } catch {
        // ignore storage errors
      }
      setUnlocked(true);
      setPinError(null);
      setPinInput("");
    } else {
      setPinError("Incorrect PIN. Access denied.");
    }
  };

  const handlePurgeRaw = async () => {
    setPurging(true);
    setPurgeMsg(null);
    try {
      const res = await cleanupRawBatches();
      setPurgeMsg(`Deleted ${res?.deleted_count ?? 0} raw_batches document(s).`);
      setConfirmPurge(false);
      await loadStatus();
    } catch (err) {
      setPurgeMsg(
        `Error: ${err?.response?.data?.detail || err?.message || "Purge failed"}`
      );
    } finally {
      setPurging(false);
    }
  };

  if (!unlocked) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-950 p-4 text-slate-100">
        <div className="w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900/90 p-6 shadow-2xl">
          <div className="mb-4 flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-700 bg-slate-950">
              <Lock className="h-5 w-5 text-sky-400" />
            </div>
            <div>
              <h1 className="text-base font-extrabold text-white">
                Operations Console
              </h1>
              <p className="text-xs text-slate-400">
                Enter owner PIN to continue
              </p>
            </div>
          </div>

          <form onSubmit={handleUnlock} className="space-y-3">
            <input
              type="password"
              inputMode="numeric"
              maxLength={8}
              autoFocus
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              placeholder="••••"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-center text-lg font-bold tracking-[0.4em] text-white outline-none focus:border-sky-500"
            />
            {pinError && (
              <p className="text-center text-xs text-red-400">{pinError}</p>
            )}
            <button
              type="submit"
              className="w-full rounded-xl bg-sky-500 py-2.5 text-xs font-bold text-white transition hover:bg-sky-400"
            >
              Unlock Console
            </button>
          </form>

          <a
            href="/"
            className="mt-4 flex items-center justify-center gap-1.5 text-xs text-slate-400 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to RoadPulse Map
          </a>
        </div>
      </div>
    );
  }

  const storage = status?.storage || {};
  const usedMb = Number(storage.used_mb ?? 0);
  const limitMb = Number(storage.limit_mb ?? 512);
  const remainingMb = Math.max(0, limitMb - usedMb);
  const usagePct = Number(storage.usage_percent ?? (usedMb / limitMb) * 100);
  const storageColor =
    usagePct > 90
      ? "bg-red-500"
      : usagePct > 70
      ? "bg-amber-500"
      : "bg-emerald-500";
  const storageTextColor =
    usagePct > 90
      ? "text-red-400"
      : usagePct > 70
      ? "text-amber-400"
      : "text-emerald-400";

  const collections = status?.collections || {};
  const ttlPolicies = status?.ttl_policies || [];
  const ml = status?.ml_pipeline || {};
  const server = status?.server || {};

  return (
    <div className="min-h-screen w-full overflow-y-auto bg-slate-950 text-slate-100">
      <div className="mx-auto max-w-6xl space-y-5 p-5 lg:p-8">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <h1 className="text-xl font-extrabold tracking-tight text-white">
              RoadPulse Ops Console
            </h1>
            <p className="text-xs text-slate-400">
              Internal database storage, TTL retention, ML pipeline &amp; server
              diagnostics
            </p>
          </div>
          <div className="flex items-center gap-2">
            <a
              href="/"
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to RoadPulse Map
            </a>
            <button
              type="button"
              onClick={loadStatus}
              disabled={loading}
              className="flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-400 disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              Refresh
            </button>
          </div>
        </header>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-red-500/40 bg-red-950/50 p-3 text-xs text-red-200">
            <AlertTriangle className="h-4 w-4 text-red-400" />
            {error}
          </div>
        )}

        {/* Top Row: Storage Gauge + Server Status */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 lg:col-span-2">
            <div className="mb-3 flex items-center justify-between">
              <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
                <Database className="h-4 w-4 text-sky-400" />
                MongoDB Atlas Storage Gauge
              </span>
              <span className={`text-sm font-extrabold tabular-nums ${storageTextColor}`}>
                {usagePct.toFixed(2)}% used
              </span>
            </div>

            <div className="flex items-baseline justify-between">
              <div className="text-2xl font-extrabold text-white tabular-nums">
                {usedMb.toFixed(2)}{" "}
                <span className="text-sm font-medium text-slate-400">
                  / {limitMb.toFixed(0)} MB
                </span>
              </div>
              <div className="text-xs text-slate-400 tabular-nums">
                Remaining:{" "}
                <strong className="text-slate-200">
                  {remainingMb.toFixed(2)} MB
                </strong>
              </div>
            </div>

            <div className="mt-3 h-3.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className={`h-full rounded-full transition-all ${storageColor}`}
                style={{ width: `${Math.max(1, Math.min(100, usagePct))}%` }}
              />
            </div>

            <div className="mt-3 flex flex-wrap gap-4 text-[11px] text-slate-400">
              <span>
                Data:{" "}
                <strong className="text-slate-200 tabular-nums">
                  {Number(storage.data_mb ?? 0).toFixed(3)} MB
                </strong>
              </span>
              <span>
                Indexes:{" "}
                <strong className="text-slate-200 tabular-nums">
                  {Number(storage.index_mb ?? 0).toFixed(3)} MB
                </strong>
              </span>
              {usagePct > 70 && (
                <span className="font-semibold text-amber-300">
                  Warning: approaching Free Tier limit
                </span>
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
              <Server className="h-4 w-4 text-emerald-400" />
              Server &amp; Runtime
            </div>
            <div className="space-y-2 text-xs">
              <InfoRow
                label="Database"
                value={server.database_status || "--"}
                valueClass="text-emerald-300"
              />
              <InfoRow label="DB Name" value={server.db_name || "--"} mono />
              <InfoRow
                label="Python"
                value={server.python_version || "--"}
                mono
              />
              <InfoRow
                label="UTC Time"
                value={formatDateTime(server.utc_time)}
              />
            </div>
          </div>
        </div>

        {/* Middle Row: Collection Breakdown + TTL & Manual Purge */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/70">
            <div className="border-b border-slate-800 px-5 py-3.5 text-xs font-bold uppercase tracking-wider text-slate-300">
              Collection Breakdown
            </div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/60 text-[10px] uppercase text-slate-400">
                <tr>
                  <th className="px-5 py-2.5">Collection</th>
                  <th className="px-3 py-2.5">Retention</th>
                  <th className="px-5 py-2.5 text-right">Documents</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {COLLECTION_ORDER.map((c) => (
                  <tr key={c.key}>
                    <td className="px-5 py-2.5 font-mono text-[11px] text-white">
                      {c.key}
                    </td>
                    <td className="px-3 py-2.5 text-[11px] text-slate-400">
                      {c.note}
                    </td>
                    <td className="px-5 py-2.5 text-right font-bold text-sky-300 tabular-nums">
                      {Number(collections[c.key] ?? 0).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <div>
              <div className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
                <Clock className="h-4 w-4 text-amber-400" />
                TTL Auto-Cleanup Policies
              </div>
              <div className="space-y-2.5">
                {ttlPolicies.map((p) => (
                  <div
                    key={p.collection}
                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <div className="font-mono font-semibold text-white">
                        {p.collection}.{p.field}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Retention: {p.retention_days} days
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                        p.active
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                          : "border-red-500/40 bg-red-500/15 text-red-300"
                      }`}
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      {p.active ? "Active" : "Missing"}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
              <div className="text-xs font-bold text-white">
                Manual Raw Data Purge
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                Immediately deletes all documents in{" "}
                <code className="text-slate-300">raw_batches</code>. Permanent
                road segments, history, and defects are never affected.
              </p>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                {confirmPurge ? (
                  <>
                    <button
                      type="button"
                      disabled={purging}
                      onClick={handlePurgeRaw}
                      className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-500 disabled:opacity-60"
                    >
                      {purging ? "Purging..." : "Confirm Purge"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmPurge(false)}
                      className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmPurge(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-1.5 text-xs font-semibold text-red-300 transition hover:bg-red-500/25"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Purge Raw Batches Now
                  </button>
                )}
              </div>

              {purgeMsg && (
                <p className="mt-2 text-[11px] font-semibold text-emerald-300">
                  {purgeMsg}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Bottom Row: ML Engine & Model Health */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="mb-3 flex items-center justify-between">
            <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
              <Cpu className="h-4 w-4 text-emerald-400" />
              ML Engine &amp; Model Health
            </span>
            <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-300">
              {ml.scoring_source || "ml_rf_kmeans_v1"}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <MetricBox
              label="RF Status"
              value={ml.rf_loaded ? "Loaded" : "Missing"}
              accent={ml.rf_loaded ? "text-emerald-400" : "text-red-400"}
            />
            <MetricBox
              label="K-Means"
              value={ml.kmeans_loaded ? "Loaded (k=3)" : "Missing"}
              accent={ml.kmeans_loaded ? "text-emerald-400" : "text-red-400"}
            />
            <MetricBox
              label="Accuracy"
              value={
                ml.accuracy !== undefined && ml.accuracy !== null
                  ? `${(Number(ml.accuracy) * 100).toFixed(2)}%`
                  : "--"
              }
              accent="text-sky-400"
            />
            <MetricBox
              label="Macro-F1"
              value={
                ml.macro_f1 !== undefined && ml.macro_f1 !== null
                  ? Number(ml.macro_f1).toFixed(4)
                  : "--"
              }
              accent="text-sky-300"
            />
            <MetricBox label="Features" value={ml.feature_count ?? "--"} />
            <MetricBox
              label="Train Windows"
              value={ml.sample_windows ?? "--"}
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-4 py-2.5 text-[11px] text-slate-400">
            <span>
              Dataset:{" "}
              <strong className="text-slate-200">
                {ml.dataset_source || "--"}
              </strong>{" "}
              ({Array.isArray(ml.trips_used) ? ml.trips_used.join(", ") : "--"})
            </span>
            <span>
              sklearn:{" "}
              <strong className="font-mono text-slate-200">
                {ml.sklearn_version || "--"}
              </strong>
            </span>
            <span>
              Trained:{" "}
              <strong className="text-slate-200">
                {formatDateTime(ml.trained_at)}
              </strong>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function InfoRow({ label, value, valueClass = "text-slate-200", mono = false }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-slate-400">{label}</span>
      <span className={`font-semibold ${valueClass} ${mono ? "font-mono text-[11px]" : ""}`}>
        {value}
      </span>
    </div>
  );
}

function MetricBox({ label, value, accent = "text-white" }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
      <div className="text-[10px] font-medium text-slate-400">{label}</div>
      <div className={`mt-0.5 text-sm font-extrabold tabular-nums ${accent}`}>
        {value}
      </div>
    </div>
  );
}
