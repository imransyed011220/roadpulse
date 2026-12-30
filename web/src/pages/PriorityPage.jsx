import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Cpu,
  Download,
  MapPin,
  Minus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { getPriorityRoads, updateSegmentMaintenance } from "../api/client";

const CONDITION_COLORS = {
  Normal: "#22c55e",
  Mild: "#eab308",
  Moderate: "#f97316",
  Severe: "#ef4444",
};

const CONDITION_BADGE = {
  Normal: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  Mild: "border-yellow-500/40 bg-yellow-500/15 text-yellow-300",
  Moderate: "border-orange-500/40 bg-orange-500/15 text-orange-300",
  Severe: "border-red-500/40 bg-red-500/15 text-red-300",
};

const TIER_BADGE = {
  Critical: "border-red-500/50 bg-red-500/20 text-red-300",
  High: "border-orange-500/50 bg-orange-500/20 text-orange-300",
  Medium: "border-yellow-500/50 bg-yellow-500/20 text-yellow-300",
  Low: "border-emerald-500/50 bg-emerald-500/20 text-emerald-300",
};

const MAINTENANCE_STATUSES = [
  "Pending",
  "Scheduled",
  "In Progress",
  "Repaired",
];

const MAINTENANCE_SELECT_STYLE = {
  Pending: "border-slate-700 bg-slate-950 text-slate-200",
  Scheduled: "border-sky-500/50 bg-sky-500/10 text-sky-200",
  "In Progress": "border-amber-500/50 bg-amber-500/10 text-amber-200",
  Repaired: "border-emerald-500/50 bg-emerald-500/10 text-emerald-200",
};

function scoreBarColor(score) {
  const s = Number(score ?? 0);
  if (s >= 80) return "#22c55e";
  if (s >= 60) return "#eab308";
  if (s >= 35) return "#f97316";
  return "#ef4444";
}

function escapeCsvCell(val) {
  const str = val === null || val === undefined ? "" : String(val);
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function exportMaintenanceCsv(rows) {
  const headers = [
    "rank",
    "segment_key",
    "lat",
    "lon",
    "health_score",
    "condition",
    "defect_count",
    "predicted_score_30d",
    "trend_label",
    "priority_score",
    "priority_tier",
    "maintenance_status",
  ];
  const lines = [headers.join(",")];
  for (const r of rows) {
    lines.push(
      [
        r.rank,
        r.segment_key,
        Number(r.center_lat).toFixed(6),
        Number(r.center_lon).toFixed(6),
        Number(r.health_score).toFixed(2),
        r.condition,
        r.defect_count ?? 0,
        Number(r.predicted_score_30d ?? r.health_score).toFixed(2),
        r.trend_label || "Stable",
        Number(r.priority_score ?? 0).toFixed(2),
        r.priority_tier || "Low",
        r.maintenance_status || "Pending",
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }

  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "roadpulse_maintenance_priority.csv";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function formatTrainedDate(iso) {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function PriorityPage({
  overview = null,
  currentUser = null,
  onLocateOnMap = null,
  onDataChanged = null,
}) {
  const [segments, setSegments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [tierFilter, setTierFilter] = useState("All");
  const [statusFilter, setStatusFilter] = useState("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [savingId, setSavingId] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = useCallback((message, isError = false) => {
    setToast({ message, isError });
    setTimeout(() => {
      setToast((curr) => (curr?.message === message ? null : curr));
    }, 2800);
  }, []);

  const loadPriority = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getPriorityRoads({ limit: 200 });
      setSegments(res?.segments || []);
    } catch (err) {
      setError(
        err?.response?.data?.detail ||
          err?.message ||
          "Failed to load priority queue."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPriority();
  }, [loadPriority]);

  const filteredSegments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return segments.filter((seg) => {
      const status = seg.maintenance_status || "Pending";
      if (tierFilter !== "All" && seg.priority_tier !== tierFilter) return false;
      if (statusFilter !== "All" && status !== statusFilter) return false;
      if (q && !String(seg.segment_key || "").toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [segments, tierFilter, statusFilter, searchQuery]);

  const conditionChartData = useMemo(() => {
    const dist = overview?.condition_distribution || {
      Normal: 0,
      Mild: 0,
      Moderate: 0,
      Severe: 0,
    };
    return ["Normal", "Mild", "Moderate", "Severe"].map((name) => ({
      name,
      count: Number(dist[name] || 0),
      color: CONDITION_COLORS[name],
    }));
  }, [overview]);

  const handleStatusChange = async (segment, newStatus) => {
    setSavingId(segment.segment_id);
    try {
      const updated = await updateSegmentMaintenance(segment.segment_id, {
        maintenance_status: newStatus,
        scheduled_date: segment.scheduled_date ?? null,
      });
      setSegments((prev) =>
        prev.map((item) =>
          item.segment_id === segment.segment_id
            ? {
                ...item,
                maintenance_status: updated.maintenance_status,
                scheduled_date: updated.scheduled_date,
              }
            : item
        )
      );
      showToast(`Saved "${newStatus}" for ${segment.segment_key}`);
      onDataChanged?.();
    } catch (err) {
      showToast(
        err?.response?.data?.detail ||
          err?.message ||
          "Failed to update maintenance status",
        true
      );
    } finally {
      setSavingId(null);
    }
  };

  const modelInfo = overview?.model_info || {};
  const isAuthority = currentUser?.role === "authority";

  return (
    <div className="h-full w-full overflow-y-auto bg-slate-950 p-4 text-slate-100 lg:p-6">
      <div className="mx-auto max-w-7xl space-y-5">
        {/* Toast notification */}
        {toast && (
          <div
            className={`fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-semibold shadow-2xl backdrop-blur-md ${
              toast.isError
                ? "border-red-500/50 bg-red-950/95 text-red-200"
                : "border-emerald-500/50 bg-emerald-950/95 text-emerald-200"
            }`}
          >
            {toast.isError ? (
              <AlertTriangle className="h-4 w-4 text-red-400" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            )}
            {toast.message}
          </div>
        )}

        {/* Top Analytics Row */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Road Condition Distribution */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-sky-400" />
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                  Road Condition Distribution
                </h2>
              </div>
              <span className="text-[11px] text-slate-400 tabular-nums">
                {overview?.total_segments ?? 0} total segments
              </span>
            </div>

            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={conditionChartData}
                  margin={{ top: 8, right: 12, left: -20, bottom: 0 }}
                >
                  <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                  <XAxis
                    dataKey="name"
                    tick={{ fill: "#cbd5e1", fontSize: 11 }}
                    axisLine={{ stroke: "#334155" }}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fill: "#94a3b8", fontSize: 10 }}
                    axisLine={{ stroke: "#334155" }}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: "rgba(148, 163, 184, 0.08)" }}
                    contentStyle={{
                      backgroundColor: "#020617",
                      border: "1px solid #334155",
                      borderRadius: "10px",
                      fontSize: "12px",
                    }}
                  />
                  <Bar dataKey="count" name="Segments" radius={[6, 6, 0, 0]}>
                    {conditionChartData.map((entry) => (
                      <Cell key={entry.name} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* ML Pipeline & Model Status */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cpu className="h-4 w-4 text-emerald-400" />
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                  ML Pipeline &amp; Model Status
                </h2>
              </div>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                  modelInfo.rf_loaded && modelInfo.kmeans_loaded
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : "border-amber-500/40 bg-amber-500/15 text-amber-300"
                }`}
              >
                {modelInfo.scoring_source || "ml_rf_kmeans_v1"}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3">
              <ModelStat
                label="RF Accuracy"
                value={
                  modelInfo.accuracy !== undefined && modelInfo.accuracy !== null
                    ? `${(Number(modelInfo.accuracy) * 100).toFixed(1)}%`
                    : "--"
                }
                accent="text-emerald-400"
              />
              <ModelStat
                label="RF Macro-F1"
                value={
                  modelInfo.macro_f1 !== undefined && modelInfo.macro_f1 !== null
                    ? Number(modelInfo.macro_f1).toFixed(4)
                    : "--"
                }
                accent="text-sky-400"
              />
              <ModelStat
                label="Train Windows"
                value={modelInfo.sample_windows ?? "--"}
              />
              <ModelStat
                label="K-Means Defects"
                value={modelInfo.kmeans_loaded ? "Active (k=3)" : "Offline"}
                accent={
                  modelInfo.kmeans_loaded ? "text-emerald-300" : "text-red-400"
                }
              />
              <ModelStat
                label="30d Forecast"
                value="Linear Reg."
                accent="text-sky-300"
              />
              <ModelStat
                label="Dataset Source"
                value={modelInfo.dataset_source || "--"}
              />
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-[11px] text-slate-400">
              <span>
                Trips:{" "}
                <strong className="text-slate-200">
                  {Array.isArray(modelInfo.trips_used) &&
                  modelInfo.trips_used.length > 0
                    ? modelInfo.trips_used.join(", ")
                    : "--"}
                </strong>
              </span>
              <span>
                Trained:{" "}
                <strong className="text-slate-200">
                  {formatTrainedDate(modelInfo.trained_at)}
                </strong>
              </span>
            </div>
          </div>
        </div>

        {/* Authority Maintenance Priority Table */}
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/60">
          {/* Controls Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-red-400" />
              <h2 className="text-sm font-bold text-white">
                Authority Maintenance Priority Queue
              </h2>
              <span className="rounded-md bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-300 tabular-nums">
                {filteredSegments.length} / {segments.length}
              </span>
              {isAuthority && (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                  <ShieldCheck className="h-3 w-3" />
                  Authority Edit Active
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5">
                <Search className="h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search segment key..."
                  className="w-36 bg-transparent text-xs text-slate-100 placeholder-slate-500 outline-none"
                />
              </div>

              <select
                value={tierFilter}
                onChange={(e) => setTierFilter(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-500"
              >
                {["All", "Critical", "High", "Medium", "Low"].map((t) => (
                  <option key={t} value={t}>
                    {t === "All" ? "All Tiers" : t}
                  </option>
                ))}
              </select>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-500"
              >
                {["All", ...MAINTENANCE_STATUSES].map((s) => (
                  <option key={s} value={s}>
                    {s === "All" ? "All Statuses" : s}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={loadPriority}
                title="Refresh priority queue"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-slate-950 text-slate-300 hover:border-sky-500/60 hover:text-white"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                />
              </button>

              <button
                type="button"
                disabled={filteredSegments.length === 0}
                onClick={() => exportMaintenanceCsv(filteredSegments)}
                className="flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                Export Maintenance CSV
              </button>
            </div>
          </div>

          {error ? (
            <div className="p-6 text-center text-xs text-red-300">{error}</div>
          ) : loading && segments.length === 0 ? (
            <div className="space-y-2 p-4 animate-pulse">
              <div className="h-10 rounded-lg bg-slate-800/70" />
              <div className="h-10 rounded-lg bg-slate-800/70" />
              <div className="h-10 rounded-lg bg-slate-800/70" />
            </div>
          ) : filteredSegments.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No road segments match the current filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 bg-slate-950/70 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Rank</th>
                    <th className="px-4 py-3">Road Segment</th>
                    <th className="px-4 py-3">Health Score</th>
                    <th className="px-4 py-3">Defects / Passes</th>
                    <th className="px-4 py-3">30-Day Forecast</th>
                    <th className="px-4 py-3">Priority Score</th>
                    <th className="px-4 py-3">Maintenance Status</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {filteredSegments.map((seg) => {
                    const trend = seg.trend_label || "Stable";
                    const TrendIcon =
                      trend === "Deteriorating"
                        ? TrendingDown
                        : trend === "Improving"
                        ? TrendingUp
                        : Minus;
                    const trendClass =
                      trend === "Deteriorating"
                        ? "text-red-400"
                        : trend === "Improving"
                        ? "text-emerald-400"
                        : "text-slate-400";
                    const mStatus = seg.maintenance_status || "Pending";

                    return (
                      <tr
                        key={seg.segment_id}
                        className="transition hover:bg-slate-800/40"
                      >
                        <td className="px-4 py-3 font-extrabold text-slate-300 tabular-nums">
                          #{seg.rank}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-mono text-[11px] font-semibold text-white">
                            {seg.segment_key}
                          </div>
                          <div className="text-[10px] text-slate-400 tabular-nums">
                            {Number(seg.center_lat).toFixed(5)},{" "}
                            {Number(seg.center_lon).toFixed(5)}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className="w-10 font-bold text-white tabular-nums">
                              {Number(seg.health_score).toFixed(0)}/100
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                CONDITION_BADGE[seg.condition] ||
                                "border-slate-700 bg-slate-800 text-slate-200"
                              }`}
                            >
                              {seg.condition}
                            </span>
                          </div>
                          <div className="mt-1.5 h-1.5 w-28 overflow-hidden rounded-full bg-slate-800">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.max(
                                  0,
                                  Math.min(100, Number(seg.health_score))
                                )}%`,
                                backgroundColor: scoreBarColor(seg.health_score),
                              }}
                            />
                          </div>
                        </td>
                        <td className="px-4 py-3 tabular-nums">
                          <span
                            className={`font-bold ${
                              (seg.defect_count ?? 0) > 0
                                ? "text-red-400"
                                : "text-slate-300"
                            }`}
                          >
                            {seg.defect_count ?? 0}
                          </span>
                          <span className="text-slate-500">
                            {" "}
                            / {seg.pass_count ?? 0} passes
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-bold text-white tabular-nums">
                            {Number(
                              seg.predicted_score_30d ?? seg.health_score
                            ).toFixed(1)}
                          </div>
                          <div
                            className={`mt-0.5 flex items-center gap-1 text-[10px] font-semibold ${trendClass}`}
                          >
                            <TrendIcon className="h-3 w-3" />
                            {trend}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className="font-extrabold text-white tabular-nums">
                              {Number(seg.priority_score).toFixed(1)}
                            </span>
                            <span
                              className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${
                                TIER_BADGE[seg.priority_tier] ||
                                "border-slate-700 bg-slate-800 text-slate-200"
                              }`}
                            >
                              {seg.priority_tier}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <select
                            value={mStatus}
                            disabled={savingId === seg.segment_id}
                            onChange={(e) =>
                              handleStatusChange(seg, e.target.value)
                            }
                            className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold outline-none transition disabled:opacity-50 ${
                              isAuthority ? "ring-1 ring-emerald-500/30" : ""
                            } ${
                              MAINTENANCE_SELECT_STYLE[mStatus] ||
                              MAINTENANCE_SELECT_STYLE.Pending
                            }`}
                          >
                            {MAINTENANCE_STATUSES.map((st) => (
                              <option
                                key={st}
                                value={st}
                                className="bg-slate-950 text-slate-100"
                              >
                                {st}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => onLocateOnMap?.(seg)}
                            className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 transition hover:bg-sky-500/25"
                          >
                            <MapPin className="h-3 w-3" />
                            Locate on Map
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ModelStat({ label, value, accent = "text-white" }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
      <div className="text-[10px] font-medium text-slate-400">{label}</div>
      <div className={`mt-0.5 text-sm font-extrabold tabular-nums ${accent}`}>
        {value}
      </div>
    </div>
  );
}
