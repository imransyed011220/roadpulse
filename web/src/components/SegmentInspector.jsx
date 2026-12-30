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

const STATUS_TAG_BADGE = {
  "Performing Well": "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  "Upgraded / Improving": "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  "Early Monitoring": "border-sky-500/40 bg-sky-500/15 text-sky-300",
  Degrading: "border-orange-500/40 bg-orange-500/15 text-orange-300",
  "Needs Repair": "border-amber-500/40 bg-amber-500/15 text-amber-300",
  "Severely Damaged": "border-red-500/40 bg-red-500/15 text-red-300",
};

const TIER_BADGE = {
  Critical: "border-red-500/50 bg-red-500/20 text-red-300",
  High: "border-orange-500/50 bg-orange-500/20 text-orange-300",
  Medium: "border-yellow-500/50 bg-yellow-500/20 text-yellow-300",
  Low: "border-emerald-500/50 bg-emerald-500/20 text-emerald-300",
};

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
  const val = pt.isPrediction ? pt.predicted_score : pt.health_score;
  return (
    <div className="rounded-xl border border-slate-700 bg-slate-950/95 p-2.5 text-[11px] shadow-xl">
      <div className="font-semibold text-white">
        {pt.isPrediction ? "30-Day Forecast" : pt.fullTime}
      </div>
      <div className="mt-1 flex items-center justify-between gap-4">
        <span className="text-slate-400">
          {pt.isPrediction ? "Predicted Score" : "Health Score"}
        </span>
        <span className="font-bold text-sky-300">
          {Number(val ?? 0).toFixed(1)} / 100
        </span>
      </div>
      {!pt.isPrediction && pt.cluster_pattern && (
        <div className="mt-1 text-[10px] text-slate-400">
          {pt.cluster_pattern}
        </div>
      )}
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
  const strokeColor = seg?.color_hex || "#38bdf8";
  const statusTag = seg?.status_tag || "Early Monitoring";
  const plainEnglish = seg?.plain_english || "";

  const radius = 33;
  const circumference = 2 * Math.PI * radius;
  const dashOffset =
    circumference * (1 - Math.max(0, Math.min(100, score)) / 100);

  const hasForecastPoint =
    history.length >= 3 &&
    forecast?.r2_score !== null &&
    forecast?.r2_score !== undefined &&
    forecast?.predicted_score_30d !== null &&
    forecast?.predicted_score_30d !== undefined;

  // Plot full recorded history from start to now + dashed 30-day predicted trajectory point
  const chartData = history.map((h) => ({
    shortDate: formatShortDate(h.recorded_at),
    fullTime: formatDateTime(h.recorded_at),
    health_score: Number(h.health_score),
    predicted_score: null,
    cluster_pattern: h.cluster_pattern || "",
    isPrediction: false,
  }));

  if (hasForecastPoint && chartData.length > 0) {
    // Anchor dashed forecast line seamlessly from the latest actual observation
    chartData[chartData.length - 1].predicted_score =
      chartData[chartData.length - 1].health_score;
    chartData.push({
      shortDate: "+30d",
      fullTime: "Projected in 30 days",
      health_score: null,
      predicted_score: Number(forecast.predicted_score_30d),
      cluster_pattern: "",
      isPrediction: true,
    });
  }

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
          <h2 className="text-sm font-bold text-white">Road Segment Health</h2>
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
            <div className="h-28 rounded-2xl bg-slate-800/80" />
            <div className="h-16 rounded-2xl bg-slate-800/80" />
            <div className="h-52 rounded-2xl bg-slate-800/80" />
            <div className="h-24 rounded-2xl bg-slate-800/80" />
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
            {/* Hero Score Ring + Status Tag */}
            <div className="flex items-center gap-4 rounded-2xl border border-slate-800 bg-slate-900/75 p-4">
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
                  <span className="text-base font-extrabold leading-none text-white tabular-nums">
                    {score.toFixed(1)}
                  </span>
                  <span className="mt-0.5 text-[9px] text-slate-400">/ 100</span>
                </div>
              </div>

              <div className="min-w-0 flex-1 space-y-2">
                <span
                  className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                    STATUS_TAG_BADGE[statusTag] ||
                    "border-slate-700 bg-slate-800 text-slate-200"
                  }`}
                >
                  {statusTag}
                </span>
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-bold ${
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
                <div className="text-[10px] text-slate-400">
                  {seg.pass_count ?? 0} passes · {seg.defect_count ?? 0} shock
                  events
                </div>
              </div>
            </div>

            {/* Plain-English Verdict Card */}
            {plainEnglish && (
              <div
                className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5"
                style={{ borderLeftWidth: 3, borderLeftColor: strokeColor }}
              >
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Plain-English Assessment
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-100">
                  {plainEnglish}
                </p>
              </div>
            )}

            {/* Road Health Pattern Over Time (Full History + 30d Trajectory) */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wide text-slate-300">
                  Road Health Pattern Over Time
                </span>
                <span className="text-[10px] text-slate-400">
                  {history.length} pass{history.length === 1 ? "" : "es"}
                </span>
              </div>

              {chartData.length > 0 ? (
                <div className="h-48 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={chartData}
                      margin={{ top: 8, right: 12, left: -24, bottom: 0 }}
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
                        strokeOpacity={0.35}
                      />
                      <ReferenceLine
                        y={40}
                        stroke="#ef4444"
                        strokeDasharray="4 4"
                        strokeOpacity={0.35}
                      />
                      <Tooltip content={<HistoryTooltip />} />
                      <Line
                        type="monotone"
                        dataKey="health_score"
                        stroke={strokeColor}
                        strokeWidth={2.5}
                        dot={{ r: 3.5, fill: strokeColor, stroke: "#0f172a" }}
                        activeDot={{ r: 5.5, fill: "#ffffff" }}
                        connectNulls={false}
                      />
                      {hasForecastPoint && (
                        <Line
                          type="monotone"
                          dataKey="predicted_score"
                          stroke="#94a3b8"
                          strokeWidth={2}
                          strokeDasharray="5 4"
                          dot={{ r: 4, fill: "#38bdf8", stroke: "#0f172a" }}
                          connectNulls={false}
                        />
                      )}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="py-6 text-center text-[11px] text-slate-500">
                  No historical observations recorded yet.
                </p>
              )}
            </div>

            {/* Concise 30-Day Forecast Metrics */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5">
              <div className="mb-2 flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-300">
                  <CalendarClock className="h-3.5 w-3.5 text-sky-400" />
                  30-Day Forecast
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

              {!hasForecastPoint && (
                <p className="mt-2 text-[10px] text-amber-300/90">
                  Needs ≥ 3 dated passes on different timestamps for a 30-day
                  regression trajectory.
                </p>
              )}
            </div>

            {/* Metadata + Nearby Defects */}
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-2.5">
                <div className="text-[10px] text-slate-400">Last Updated</div>
                <div className="mt-0.5 font-semibold text-slate-200">
                  {formatDateTime(seg.last_updated)}
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-2.5">
                <div className="text-[10px] text-slate-400">Coordinates</div>
                <div className="mt-0.5 font-mono text-[10px] text-slate-200">
                  {Number(seg.center_lat).toFixed(5)},{" "}
                  {Number(seg.center_lon).toFixed(5)}
                </div>
              </div>
            </div>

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
                          {d.cluster_pattern || "Shock Event"}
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
