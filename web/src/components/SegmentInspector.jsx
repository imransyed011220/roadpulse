import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  MapPin,
  Minus,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  X,
} from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { getSegmentHistory } from "../api/client";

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

function getScoreStroke(score) {
  if (score >= 80) return "#22c55e";
  if (score >= 60) return "#eab308";
  if (score >= 35) return "#f97316";
  return "#ef4444";
}

function formatShortDate(iso) {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function formatDateTime(iso) {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function HistoryTooltip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const pt = payload[0].payload;
  return (
    <div className="rounded-xl border border-slate-700 bg-slate-950/95 p-2.5 text-[11px] shadow-xl">
      <div className="font-semibold text-white">{pt.fullTime}</div>
      <div className="mt-1 flex items-center justify-between gap-4">
        <span className="text-slate-400">Health Score</span>
        <span className="font-bold text-sky-300">
          {Number(pt.health_score).toFixed(1)}
        </span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-slate-400">Condition</span>
        <span className="font-semibold text-slate-100">{pt.condition}</span>
      </div>
      <div className="mt-1 text-[10px] text-slate-400">
        {pt.cluster_pattern || "Unknown pattern"}
      </div>
    </div>
  );
}

export default function SegmentInspector({ segmentId, onClose }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!segmentId) {
      setData(null);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    getSegmentHistory(segmentId)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err?.response?.data?.detail ||
              err?.message ||
              "Failed to load segment history."
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [segmentId]);

  if (!segmentId) return null;

  const seg = data?.segment;
  const history = data?.history || [];
  const forecast = data?.deterioration || data?.forecast;
  const defects = data?.nearby_defects || [];

  const score = Number(seg?.health_score ?? 0);
  const strokeColor = getScoreStroke(score);
  const radius = 32;
  const circumference = 2 * Math.PI * radius;
  const dashOffset =
    circumference * (1 - Math.max(0, Math.min(100, score)) / 100);

  const chartData = history.map((h) => ({
    ...h,
    shortDate: formatShortDate(h.recorded_at),
    fullTime: formatDateTime(h.recorded_at),
  }));

  const trendLabel = forecast?.trend_label || "Stable";
  const TrendIcon =
    trendLabel === "Deteriorating"
      ? TrendingDown
      : trendLabel === "Improving"
      ? TrendingUp
      : Minus;
  const trendColor =
    trendLabel === "Deteriorating"
      ? "text-red-400"
      : trendLabel === "Improving"
      ? "text-emerald-400"
      : "text-slate-300";

  return (
    <aside className="pointer-events-auto flex h-full w-full max-w-sm flex-col border-l border-slate-800 bg-slate-950/96 text-slate-100 shadow-2xl backdrop-blur-md">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <div>
          <h2 className="text-sm font-bold text-white">Segment Inspector</h2>
          <p className="font-mono text-[10px] text-slate-400">
            {seg?.segment_key || segmentId}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close inspector"
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
        {loading ? (
          <div className="space-y-3 animate-pulse">
            <div className="h-24 rounded-2xl bg-slate-800/80" />
            <div className="grid grid-cols-2 gap-2">
              <div className="h-16 rounded-xl bg-slate-800/80" />
              <div className="h-16 rounded-xl bg-slate-800/80" />
              <div className="h-16 rounded-xl bg-slate-800/80" />
              <div className="h-16 rounded-xl bg-slate-800/80" />
            </div>
            <div className="h-28 rounded-2xl bg-slate-800/80" />
            <div className="h-48 rounded-2xl bg-slate-800/80" />
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-red-500/40 bg-red-950/40 p-4 text-red-200">
            <div className="flex items-center gap-2 font-semibold">
              <AlertTriangle className="h-4 w-4 text-red-400" />
              Unable to load segment
            </div>
            <p className="mt-1 text-[11px] text-red-300/90">{error}</p>
          </div>
        ) : seg ? (
          <>
            {/* Health Score Ring + Badges */}
            <div className="flex items-center gap-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="relative h-20 w-20 shrink-0">
                <svg className="h-20 w-20 -rotate-90" viewBox="0 0 80 80">
                  <circle
                    cx="40"
                    cy="40"
                    r={radius}
                    fill="none"
                    stroke="#1e293b"
                    strokeWidth="7"
                  />
                  <circle
                    cx="40"
                    cy="40"
                    r={radius}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth="7"
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={dashOffset}
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-lg font-extrabold leading-none text-white tabular-nums">
                    {score.toFixed(0)}
                  </span>
                  <span className="text-[9px] text-slate-400">/ 100</span>
                </div>
              </div>

              <div className="min-w-0 flex-1 space-y-2">
                <div>
                  <div className="text-[10px] uppercase tracking-wide text-slate-400">
                    Condition
                  </div>
                  <span
                    className={`mt-0.5 inline-flex rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                      CONDITION_BADGE[seg.condition] ||
                      "border-slate-700 bg-slate-800 text-slate-200"
                    }`}
                  >
                    {seg.condition} ({seg.quality_label})
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-bold ${
                      TIER_BADGE[seg.priority_tier] ||
                      "border-slate-700 bg-slate-800 text-slate-200"
                    }`}
                  >
                    <ShieldAlert className="h-3 w-3" />
                    {seg.priority_tier}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    Priority{" "}
                    <strong className="text-white tabular-nums">
                      {Number(seg.priority_score ?? 0).toFixed(1)}
                    </strong>
                  </span>
                </div>
              </div>
            </div>

            {/* Stats Grid */}
            <div className="grid grid-cols-2 gap-2">
              <StatTile label="Total Passes" value={seg.pass_count ?? 0} />
              <StatTile
                label="Defects Detected"
                value={seg.defect_count ?? 0}
                valueClass={
                  (seg.defect_count ?? 0) > 0 ? "text-red-400" : "text-white"
                }
              />
              <StatTile
                label="Last Recorded"
                value={formatDateTime(seg.last_updated)}
                compact
              />
              <StatTile
                label="GPS Coordinates"
                value={`${Number(seg.center_lat).toFixed(5)}, ${Number(
                  seg.center_lon
                ).toFixed(5)}`}
                compact
                mono
              />
            </div>

            {/* 30-Day Deterioration Forecast */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5">
              <div className="mb-2 flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-300">
                  <CalendarClock className="h-3.5 w-3.5 text-sky-400" />
                  30-Day Deterioration Forecast
                </span>
                <span
                  className={`flex items-center gap-1 text-xs font-bold ${trendColor}`}
                >
                  <TrendIcon className="h-3.5 w-3.5" />
                  {trendLabel}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl bg-slate-950/70 p-2">
                  <div className="text-[10px] text-slate-400">Slope/day</div>
                  <div className={`mt-0.5 font-bold tabular-nums ${trendColor}`}>
                    {Number(forecast?.slope_per_day ?? 0).toFixed(3)}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-950/70 p-2">
                  <div className="text-[10px] text-slate-400">Pred. 30d</div>
                  <div className="mt-0.5 font-bold text-white tabular-nums">
                    {Number(forecast?.predicted_score_30d ?? score).toFixed(1)}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-950/70 p-2">
                  <div className="text-[10px] text-slate-400">R² Fit</div>
                  <div className="mt-0.5 font-bold text-sky-300 tabular-nums">
                    {forecast?.r2_score !== null &&
                    forecast?.r2_score !== undefined
                      ? Number(forecast.r2_score).toFixed(2)
                      : "N/A"}
                  </div>
                </div>
              </div>

              {(history.length < 3 ||
                forecast?.r2_score === null ||
                forecast?.r2_score === undefined) && (
                <p className="mt-2 text-[10px] text-amber-300/90">
                  Needs ≥ 3 dated passes on different timestamps for a reliable
                  Linear Regression trend fit.
                </p>
              )}
            </div>

            {/* Historical Health Chart */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wide text-slate-300">
                  Health Score History
                </span>
                <span className="text-[10px] text-slate-400">
                  {history.length} observation{history.length === 1 ? "" : "s"}
                </span>
              </div>

              {chartData.length > 0 ? (
                <div className="h-48 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={chartData}
                      margin={{ top: 8, right: 10, left: -24, bottom: 0 }}
                    >
                      <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                      <XAxis
                        dataKey="shortDate"
                        tick={{ fill: "#94a3b8", fontSize: 10 }}
                        axisLine={{ stroke: "#334155" }}
                        tickLine={false}
                      />
                      <YAxis
                        domain={[0, 100]}
                        tick={{ fill: "#94a3b8", fontSize: 10 }}
                        axisLine={{ stroke: "#334155" }}
                        tickLine={false}
                      />
                      <ReferenceLine
                        y={80}
                        stroke="#22c55e"
                        strokeDasharray="4 4"
                        strokeOpacity={0.6}
                      />
                      <ReferenceLine
                        y={35}
                        stroke="#ef4444"
                        strokeDasharray="4 4"
                        strokeOpacity={0.6}
                      />
                      <Tooltip content={<HistoryTooltip />} />
                      <Line
                        type="monotone"
                        dataKey="health_score"
                        stroke="#38bdf8"
                        strokeWidth={2.5}
                        dot={{ r: 3.5, fill: "#38bdf8", stroke: "#0f172a" }}
                        activeDot={{ r: 5.5, fill: "#7dd3fc" }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="py-6 text-center text-[11px] text-slate-500">
                  No historical observations recorded yet.
                </p>
              )}
            </div>

            {/* Nearby Recurring Defects */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5">
              <div className="mb-2 flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-300">
                  <MapPin className="h-3.5 w-3.5 text-red-400" />
                  Nearby Defects
                </span>
                <span className="text-[10px] text-slate-400">
                  {defects.length} found
                </span>
              </div>

              {defects.length === 0 ? (
                <p className="py-3 text-center text-[11px] text-slate-500">
                  No defect hotspots detected within 60 m.
                </p>
              ) : (
                <ul className="space-y-2">
                  {defects.map((d) => (
                    <li
                      key={d.defect_id}
                      className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-white">
                          {d.condition}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {d.is_recurring && (
                            <span className="rounded-full border border-red-500/50 bg-red-500/20 px-1.5 py-0.5 text-[9px] font-bold uppercase text-red-300">
                              Recurring
                            </span>
                          )}
                          <span className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-amber-300 tabular-nums">
                            {d.occurrence_count}×
                          </span>
                        </div>
                      </div>
                      <div className="mt-1 text-[10px] text-slate-400">
                        {d.cluster_pattern}
                      </div>
                      <div className="mt-0.5 text-[10px] text-slate-500">
                        Last seen: {formatDateTime(d.last_seen_at)}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        ) : null}
      </div>
    </aside>
  );
}

function StatTile({ label, value, compact = false, mono = false, valueClass = "text-white" }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-2.5">
      <div className="text-[10px] text-slate-400">{label}</div>
      <div
        className={`mt-0.5 font-bold ${valueClass} ${
          compact ? "text-[11px]" : "text-base tabular-nums"
        } ${mono ? "font-mono text-[10px]" : ""}`}
      >
        {value}
      </div>
    </div>
  );
}
