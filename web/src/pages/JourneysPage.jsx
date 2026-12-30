import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckSquare,
  Download,
  Gauge,
  Pause,
  Play,
  RefreshCw,
  Route,
  Search,
  Square,
  Tag,
  Trash2,
  Zap,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  API_BASE_URL,
  deleteJourney,
  getJourneyDetail,
  getJourneys,
} from "../api/client";
import JourneyReplayMap from "../components/JourneyReplayMap";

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

const PLAYBACK_SPEEDS = [1, 2, 4];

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
  });
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec || 0)));
  if (s === 0) return "--";
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }
  return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`;
}

function scoreBadgeClass(score) {
  if (score === null || score === undefined) {
    return "border-slate-700 bg-slate-800 text-slate-400";
  }
  const s = Number(score);
  if (s >= 80) return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
  if (s >= 60) return "border-yellow-500/40 bg-yellow-500/15 text-yellow-300";
  if (s >= 35) return "border-orange-500/40 bg-orange-500/15 text-orange-300";
  return "border-red-500/40 bg-red-500/15 text-red-300";
}

function getBreakdown(journey, windows = []) {
  const b = journey?.condition_breakdown;
  if (b && Object.values(b).reduce((acc, v) => acc + Number(v || 0), 0) > 0) {
    return {
      Normal: Number(b.Normal || 0),
      Mild: Number(b.Mild || 0),
      Moderate: Number(b.Moderate || 0),
      Severe: Number(b.Severe || 0),
    };
  }
  const fallback = { Normal: 0, Mild: 0, Moderate: 0, Severe: 0 };
  for (const w of windows) {
    if (w?.condition in fallback) fallback[w.condition] += 1;
  }
  return fallback;
}

/**
 * Resample a journey's health scores onto a uniform 0..100% progress axis
 * (step 2% -> 51 points) so two journeys of different lengths overlay cleanly.
 */
function resampleJourneyProgress(windows, step = 2) {
  const scores = windows
    .map((w) => Number(w?.health_score ?? w?.provisional_score))
    .filter((v) => Number.isFinite(v));
  const result = {};
  if (scores.length === 0) return result;
  if (scores.length === 1) {
    for (let pct = 0; pct <= 100; pct += step) result[pct] = scores[0];
    return result;
  }
  for (let pct = 0; pct <= 100; pct += step) {
    const pos = (pct / 100) * (scores.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(scores.length - 1, lo + 1);
    const frac = pos - lo;
    result[pct] = Number((scores[lo] * (1 - frac) + scores[hi] * frac).toFixed(2));
  }
  return result;
}

function BreakdownBar({ breakdown, title }) {
  const total =
    breakdown.Normal +
    breakdown.Mild +
    breakdown.Moderate +
    breakdown.Severe;
  const order = ["Normal", "Mild", "Moderate", "Severe"];

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
      {title && (
        <div className="mb-2 flex items-center justify-between text-[11px]">
          <span className="font-semibold text-slate-300">{title}</span>
          <span className="text-slate-500">{total} windows</span>
        </div>
      )}
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-800">
        {total > 0 &&
          order.map((cond) => {
            const pct = (breakdown[cond] / total) * 100;
            if (pct <= 0) return null;
            return (
              <div
                key={cond}
                style={{
                  width: `${pct}%`,
                  backgroundColor: CONDITION_COLORS[cond],
                }}
                title={`${cond}: ${breakdown[cond]} (${pct.toFixed(1)}%)`}
              />
            );
          })}
      </div>
      <div className="mt-2 grid grid-cols-4 gap-1.5 text-[10px]">
        {order.map((cond) => {
          const pct = total > 0 ? (breakdown[cond] / total) * 100 : 0;
          return (
            <div key={cond} className="flex items-center gap-1 text-slate-300">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: CONDITION_COLORS[cond] }}
              />
              <span className="truncate">{cond}</span>
              <span className="ml-auto font-bold tabular-nums text-slate-200">
                {pct.toFixed(0)}%
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ProfileTooltip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const pt = payload[0].payload;
  return (
    <div className="rounded-xl border border-slate-700 bg-slate-950/95 p-2.5 text-[11px] shadow-xl">
      <div className="font-semibold text-white">Window #{pt.index + 1}</div>
      <div className="text-[10px] text-slate-400">{pt.timeLabel}</div>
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
      <div className="mt-0.5 text-[10px] text-slate-400">
        {pt.cluster_pattern || "Unknown pattern"}
      </div>
    </div>
  );
}

export default function JourneysPage({ onDataChanged = null }) {
  const [journeys, setJourneys] = useState([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");

  // Normal mode selection
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState(null);

  // Delete confirmation state
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Replay controls
  const [activeIndex, setActiveIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);

  // Compare mode
  const [compareMode, setCompareMode] = useState(false);
  const [compareIds, setCompareIds] = useState([]);
  const [compareDetails, setCompareDetails] = useState([null, null]);
  const [loadingCompare, setLoadingCompare] = useState(false);

  const loadJourneys = useCallback(async () => {
    setLoadingList(true);
    setListError(null);
    try {
      const res = await getJourneys({ limit: 50 });
      const items = res?.journeys || [];
      setJourneys(items);
      if (items.length > 0) {
        setSelectedId((prev) =>
          prev && items.some((j) => j.id === prev) ? prev : items[0].id
        );
      } else {
        setSelectedId(null);
      }
    } catch (err) {
      setListError(
        err?.response?.data?.detail ||
          err?.message ||
          "Failed to fetch journeys."
      );
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    loadJourneys();
  }, [loadJourneys]);

  // Fetch active journey detail in normal mode
  useEffect(() => {
    if (compareMode || !selectedId) {
      if (!selectedId) setDetail(null);
      return;
    }

    let cancelled = false;
    setLoadingDetail(true);
    setDetailError(null);
    setConfirmDelete(false);
    setIsPlaying(false);
    setActiveIndex(0);

    getJourneyDetail(selectedId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setDetailError(
            err?.response?.data?.detail ||
              err?.message ||
              "Failed to load journey details."
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedId, compareMode]);

  // Fetch both journeys when 2 are picked in Compare Mode
  useEffect(() => {
    if (!compareMode || compareIds.length !== 2) {
      setCompareDetails([null, null]);
      return;
    }

    let cancelled = false;
    setLoadingCompare(true);

    Promise.all([
      getJourneyDetail(compareIds[0]),
      getJourneyDetail(compareIds[1]),
    ])
      .then(([a, b]) => {
        if (!cancelled) setCompareDetails([a, b]);
      })
      .catch(() => {
        if (!cancelled) setCompareDetails([null, null]);
      })
      .finally(() => {
        if (!cancelled) setLoadingCompare(false);
      });

    return () => {
      cancelled = true;
    };
  }, [compareMode, compareIds]);

  const windows = detail?.windows || [];
  const activeJourney = detail?.journey || null;
  const activeWindow = windows[activeIndex] || null;

  // Playback timer
  useEffect(() => {
    if (!isPlaying || windows.length <= 1) return undefined;
    const intervalMs = Math.max(120, Math.round(700 / playbackSpeed));
    const timer = setInterval(() => {
      setActiveIndex((prev) => {
        if (prev + 1 >= windows.length) {
          setIsPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, intervalMs);
    return () => clearInterval(timer);
  }, [isPlaying, playbackSpeed, windows.length]);

  const filteredJourneys = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return journeys;
    return journeys.filter((j) => {
      return (
        String(j.vehicle_type || "").toLowerCase().includes(q) ||
        String(j.status || "").toLowerCase().includes(q) ||
        String(j.device_id || "").toLowerCase().includes(q) ||
        String(j.notes || "").toLowerCase().includes(q)
      );
    });
  }, [journeys, searchQuery]);

  const profileData = useMemo(
    () =>
      windows.map((w, idx) => {
        const d = w.window_start ? new Date(w.window_start) : null;
        return {
          index: idx,
          health_score: Number(w.health_score ?? w.provisional_score ?? 0),
          condition: w.condition || "Unknown",
          cluster_pattern: w.cluster_pattern || "Unknown",
          timeLabel:
            d && !Number.isNaN(d.getTime())
              ? d.toLocaleTimeString(undefined, {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })
              : `#${idx + 1}`,
        };
      }),
    [windows]
  );

  const compareChartData = useMemo(() => {
    const [a, b] = compareDetails;
    if (!a || !b) return [];
    const mapA = resampleJourneyProgress(a.windows || [], 2);
    const mapB = resampleJourneyProgress(b.windows || [], 2);
    const rows = [];
    for (let pct = 0; pct <= 100; pct += 2) {
      rows.push({
        progress: `${pct}%`,
        pct,
        journeyA: mapA[pct] ?? null,
        journeyB: mapB[pct] ?? null,
      });
    }
    return rows;
  }, [compareDetails]);

  const toggleCompareSelection = (id) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= 2) return [prev[1], id];
      return [...prev, id];
    });
  };

  const handleToggleCompareMode = () => {
    setIsPlaying(false);
    setCompareMode((prev) => {
      const next = !prev;
      if (next && selectedId && compareIds.length === 0) {
        setCompareIds([selectedId]);
      }
      return next;
    });
  };

  const handleDeleteJourney = async () => {
    if (!activeJourney?.id) return;
    setDeleting(true);
    try {
      await deleteJourney(activeJourney.id);
      setConfirmDelete(false);
      setDetail(null);
      setSelectedId(null);
      await loadJourneys();
      onDataChanged?.();
    } catch (err) {
      setDetailError(
        err?.response?.data?.detail ||
          err?.message ||
          "Failed to delete journey."
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-slate-950 text-slate-100 lg:flex-row">
      {/* Left Panel: Journey List */}
      <aside className="flex w-full shrink-0 flex-col border-b border-slate-800 bg-slate-950 lg:w-96 lg:border-b-0 lg:border-r">
        <div className="space-y-2.5 border-b border-slate-800 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Route className="h-4 w-4 text-sky-400" />
              <h2 className="text-sm font-bold text-white">
                Recorded Journeys
              </h2>
              <span className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300 tabular-nums">
                {journeys.length}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleToggleCompareMode}
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                  compareMode
                    ? "border-sky-500 bg-sky-500/20 text-sky-200"
                    : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
                }`}
              >
                <ArrowRightLeft className="h-3 w-3" />
                Compare
              </button>
              <button
                type="button"
                onClick={loadJourneys}
                title="Refresh journeys"
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-300 transition hover:border-sky-500/60 hover:text-white"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loadingList ? "animate-spin" : ""}`}
                />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-1.5">
            <Search className="h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter by vehicle, status, or notes..."
              className="w-full bg-transparent text-xs text-slate-100 placeholder-slate-500 outline-none"
            />
          </div>

          {compareMode && (
            <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-200">
              Select <strong>2 journeys</strong> to compare ({compareIds.length}/2 selected).
            </div>
          )}
        </div>

        {/* List Body */}
        <div className="max-h-64 flex-1 space-y-2 overflow-y-auto p-3 lg:max-h-none">
          {listError ? (
            <div className="rounded-xl border border-red-500/40 bg-red-950/40 p-3 text-xs text-red-200">
              {listError}
            </div>
          ) : loadingList && journeys.length === 0 ? (
            <div className="space-y-2 animate-pulse">
              <div className="h-20 rounded-xl bg-slate-900" />
              <div className="h-20 rounded-xl bg-slate-900" />
              <div className="h-20 rounded-xl bg-slate-900" />
            </div>
          ) : filteredJourneys.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              No journeys match your filter.
            </div>
          ) : (
            filteredJourneys.map((j) => {
              const isSelected = compareMode
                ? compareIds.includes(j.id)
                : selectedId === j.id;
              const compareSlot = compareMode ? compareIds.indexOf(j.id) : -1;
              return (
                <button
                  key={j.id}
                  type="button"
                  onClick={() =>
                    compareMode
                      ? toggleCompareSelection(j.id)
                      : setSelectedId(j.id)
                  }
                  className={`w-full rounded-xl border p-3 text-left transition ${
                    isSelected
                      ? "border-sky-500/70 bg-sky-500/10 shadow-lg"
                      : "border-slate-800 bg-slate-900/60 hover:border-slate-700 hover:bg-slate-900"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        {compareMode &&
                          (isSelected ? (
                            <CheckSquare className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                          ) : (
                            <Square className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                          ))}
                        <span className="truncate text-xs font-bold text-white">
                          {formatDateTime(j.started_at)}
                        </span>
                        {compareSlot >= 0 && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9px] font-extrabold ${
                              compareSlot === 0
                                ? "bg-sky-500 text-white"
                                : "bg-amber-500 text-slate-950"
                            }`}
                          >
                            {compareSlot === 0 ? "A" : "B"}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                          {j.vehicle_type}
                        </span>
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                            j.status === "completed"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-amber-500/15 text-amber-300"
                          }`}
                        >
                          {j.status}
                        </span>
                        {j.label_mode && (
                          <span className="inline-flex items-center gap-0.5 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-300">
                            <Tag className="h-2.5 w-2.5" />
                            Label Mode
                          </span>
                        )}
                      </div>
                    </div>

                    <span
                      className={`shrink-0 rounded-lg border px-2 py-1 text-xs font-extrabold tabular-nums ${scoreBadgeClass(
                        j.avg_health_score
                      )}`}
                    >
                      {j.avg_health_score !== null &&
                      j.avg_health_score !== undefined
                        ? `${Number(j.avg_health_score).toFixed(0)}/100`
                        : "--"}
                    </span>
                  </div>

                  <div className="mt-2 grid grid-cols-4 gap-1 border-t border-slate-800/80 pt-2 text-[10px] text-slate-400">
                    <span>
                      <strong className="text-slate-200 tabular-nums">
                        {j.distance_km !== null && j.distance_km !== undefined
                          ? `${Number(j.distance_km).toFixed(2)}`
                          : "--"}
                      </strong>{" "}
                      km
                    </span>
                    <span className="tabular-nums">
                      {formatDuration(j.duration_sec ?? j.duration_seconds)}
                    </span>
                    <span>
                      <strong className="text-slate-200 tabular-nums">
                        {j.window_count ?? 0}
                      </strong>{" "}
                      win
                    </span>
                    <span className="text-right">
                      <strong
                        className={
                          (j.defects_detected ?? 0) > 0
                            ? "text-red-400 tabular-nums"
                            : "text-slate-200 tabular-nums"
                        }
                      >
                        {j.defects_detected ?? 0}
                      </strong>{" "}
                      def
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Panel: Normal Detail/Replay OR Compare Mode */}
      <section className="flex-1 overflow-y-auto p-4 lg:p-5">
        {compareMode ? (
          <CompareView
            compareIds={compareIds}
            compareDetails={compareDetails}
            loadingCompare={loadingCompare}
            compareChartData={compareChartData}
          />
        ) : loadingDetail ? (
          <div className="space-y-4 animate-pulse">
            <div className="h-20 rounded-2xl bg-slate-900" />
            <div className="h-80 rounded-2xl bg-slate-900" />
            <div className="h-52 rounded-2xl bg-slate-900" />
          </div>
        ) : detailError ? (
          <div className="rounded-2xl border border-red-500/40 bg-red-950/40 p-5 text-sm text-red-200">
            <div className="flex items-center gap-2 font-bold">
              <AlertTriangle className="h-4 w-4 text-red-400" />
              {detailError}
            </div>
          </div>
        ) : !activeJourney ? (
          <div className="flex h-full items-center justify-center text-sm text-slate-500">
            Select a journey from the left panel to inspect and replay its route.
          </div>
        ) : (
          <div className="space-y-4">
            {/* Header & Actions */}
            <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-extrabold text-white">
                    {formatDateTime(activeJourney.started_at)}
                  </h2>
                  <span className="rounded-md bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-slate-300">
                    {activeJourney.vehicle_type}
                  </span>
                  {activeJourney.label_mode && (
                    <span className="rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-[11px] font-semibold text-indigo-300">
                      Label Mode
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  Device:{" "}
                  <span className="font-mono text-slate-300">
                    {activeJourney.device_id}
                  </span>
                  {activeJourney.notes ? ` · ${activeJourney.notes}` : ""}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {activeJourney.label_mode && (
                  <a
                    href={`${API_BASE_URL}/api/journeys/${encodeURIComponent(
                      activeJourney.id
                    )}/export-csv`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1.5 rounded-lg border border-sky-500/50 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/25"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download Raw CSV
                  </a>
                )}

                {confirmDelete ? (
                  <div className="flex items-center gap-1.5 rounded-lg border border-red-500/50 bg-red-950/60 px-2.5 py-1">
                    <span className="text-[11px] text-red-200">Delete trip?</span>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={handleDeleteJourney}
                      className="rounded bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-red-500 disabled:opacity-60"
                    >
                      {deleting ? "..." : "Confirm"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="rounded px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-red-300 transition hover:border-red-500/50 hover:bg-red-950/40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Journey
                  </button>
                )}
              </div>
            </div>

            {/* 4 Stat Cards */}
            <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
              <StatCard
                label="Avg Health"
                value={
                  activeJourney.avg_health_score !== null &&
                  activeJourney.avg_health_score !== undefined
                    ? `${Number(activeJourney.avg_health_score).toFixed(1)} / 100`
                    : "--"
                }
                accent={
                  (activeJourney.avg_health_score ?? 0) >= 80
                    ? "text-emerald-400"
                    : (activeJourney.avg_health_score ?? 0) >= 60
                    ? "text-yellow-400"
                    : "text-red-400"
                }
              />
              <StatCard
                label="Lowest Score"
                value={
                  activeJourney.min_health_score !== null &&
                  activeJourney.min_health_score !== undefined
                    ? `${Number(activeJourney.min_health_score).toFixed(1)}`
                    : "--"
                }
                accent="text-orange-300"
              />
              <StatCard
                label="Distance"
                value={
                  activeJourney.distance_km !== null &&
                  activeJourney.distance_km !== undefined
                    ? `${Number(activeJourney.distance_km).toFixed(2)} km`
                    : "--"
                }
              />
              <StatCard
                label="Defects Detected"
                value={activeJourney.defects_detected ?? 0}
                accent={
                  (activeJourney.defects_detected ?? 0) > 0
                    ? "text-red-400"
                    : "text-emerald-400"
                }
              />
            </div>

            {/* Interactive MapLibre Route Replay + Controls + Live Telemetry HUD */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-3.5">
              <div className="mb-2.5 flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                  Interactive Route Replay
                </h3>
                <span className="text-[11px] text-slate-400 tabular-nums">
                  Window {windows.length > 0 ? activeIndex + 1 : 0} / {windows.length}
                </span>
              </div>

              <div className="h-[340px] w-full">
                {windows.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center rounded-2xl border border-slate-800 bg-slate-950/80 px-6 text-center">
                    <AlertTriangle className="mb-2 h-6 w-6 text-amber-400" />
                    <p className="max-w-md text-xs leading-relaxed text-slate-300">
                      Detailed route replay was archived after 30 days to
                      preserve database storage. Road health scores and
                      historical trends remain saved.
                    </p>
                  </div>
                ) : (
                  <JourneyReplayMap
                    windows={windows}
                    activeIndex={activeIndex}
                    journeyKey={activeJourney.id}
                    onSelectWindowIndex={(idx) => {
                      setIsPlaying(false);
                      setActiveIndex(idx);
                    }}
                  />
                )}
              </div>

              {/* Scrubber & Playback Controls */}
              {windows.length > 0 && (
                <div className="mt-3 space-y-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        if (activeIndex + 1 >= windows.length) setActiveIndex(0);
                        setIsPlaying((v) => !v);
                      }}
                      className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500 text-white shadow transition hover:bg-sky-400"
                      aria-label={isPlaying ? "Pause replay" : "Play replay"}
                    >
                      {isPlaying ? (
                        <Pause className="h-4 w-4" />
                      ) : (
                        <Play className="h-4 w-4" />
                      )}
                    </button>

                    <div className="flex items-center rounded-lg border border-slate-800 bg-slate-950 p-0.5">
                      {PLAYBACK_SPEEDS.map((spd) => (
                        <button
                          key={spd}
                          type="button"
                          onClick={() => setPlaybackSpeed(spd)}
                          className={`rounded-md px-2 py-1 text-[11px] font-bold transition ${
                            playbackSpeed === spd
                              ? "bg-slate-700 text-white"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          {spd}x
                        </button>
                      ))}
                    </div>

                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, windows.length - 1)}
                      value={activeIndex}
                      onChange={(e) => {
                        setIsPlaying(false);
                        setActiveIndex(Number(e.target.value));
                      }}
                      className="h-1.5 flex-1 cursor-pointer accent-sky-500"
                    />
                  </div>

                  {/* Live Telemetry HUD */}
                  {activeWindow && (
                    <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800 bg-slate-950/80 p-3 text-xs sm:grid-cols-5">
                      <div>
                        <div className="text-[10px] text-slate-400">
                          Health Score
                        </div>
                        <div className="mt-0.5 text-sm font-extrabold text-white tabular-nums">
                          {Number(
                            activeWindow.health_score ??
                              activeWindow.provisional_score ??
                              0
                          ).toFixed(1)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">
                          Condition
                        </div>
                        <span
                          className={`mt-0.5 inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                            CONDITION_BADGE[activeWindow.condition] ||
                            "border-slate-700 bg-slate-800 text-slate-200"
                          }`}
                        >
                          {activeWindow.condition}
                        </span>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">
                          K-Means Pattern
                        </div>
                        <div className="mt-0.5 truncate text-[11px] font-semibold text-sky-300">
                          {activeWindow.cluster_pattern || "Unknown"}
                        </div>
                      </div>
                      <div>
                        <div className="flex items-center gap-1 text-[10px] text-slate-400">
                          <Gauge className="h-3 w-3" />
                          Speed
                        </div>
                        <div className="mt-0.5 font-bold text-slate-100 tabular-nums">
                          {Number(activeWindow.avg_speed_kmh ?? 0).toFixed(1)} km/h
                        </div>
                      </div>
                      <div>
                        <div className="flex items-center gap-1 text-[10px] text-slate-400">
                          <Zap className="h-3 w-3" />
                          Spike Count
                        </div>
                        <div
                          className={`mt-0.5 font-bold tabular-nums ${
                            Number(activeWindow.spike_count ?? 0) > 0
                              ? "text-amber-300"
                              : "text-slate-100"
                          }`}
                        >
                          {activeWindow.spike_count ?? 0}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Trip Road Health Profile & Condition Breakdown */}
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
              <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4 xl:col-span-2">
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                    Trip Road Health Profile
                  </h3>
                  <span className="text-[10px] text-slate-400">
                    Click point or scrub slider to replay
                  </span>
                </div>
                {profileData.length > 0 ? (
                  <div className="h-52 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={profileData}
                        margin={{ top: 8, right: 12, left: -22, bottom: 0 }}
                        onClick={(state) => {
                          if (state?.activeTooltipIndex !== undefined) {
                            setIsPlaying(false);
                            setActiveIndex(Number(state.activeTooltipIndex));
                          }
                        }}
                      >
                        <defs>
                          <linearGradient
                            id="healthGrad"
                            x1="0"
                            y1="0"
                            x2="0"
                            y2="1"
                          >
                            <stop
                              offset="5%"
                              stopColor="#38bdf8"
                              stopOpacity={0.35}
                            />
                            <stop
                              offset="95%"
                              stopColor="#38bdf8"
                              stopOpacity={0.02}
                            />
                          </linearGradient>
                        </defs>
                        <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                        <XAxis
                          dataKey="timeLabel"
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
                          strokeOpacity={0.5}
                        />
                        <ReferenceLine
                          y={35}
                          stroke="#ef4444"
                          strokeDasharray="4 4"
                          strokeOpacity={0.5}
                        />
                        {profileData[activeIndex] && (
                          <ReferenceLine
                            x={profileData[activeIndex].timeLabel}
                            stroke="#f8fafc"
                            strokeWidth={1.5}
                          />
                        )}
                        <Tooltip content={<ProfileTooltip />} />
                        <Area
                          type="monotone"
                          dataKey="health_score"
                          stroke="#38bdf8"
                          strokeWidth={2}
                          fill="url(#healthGrad)"
                          activeDot={{ r: 5, fill: "#7dd3fc" }}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <p className="py-12 text-center text-xs text-slate-500">
                    No sensor windows recorded for this trip.
                  </p>
                )}
              </div>

              <div className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
                <div>
                  <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-300">
                    Condition Breakdown
                  </h3>
                  <BreakdownBar breakdown={getBreakdown(activeJourney, windows)} />
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-[11px] text-slate-400">
                  <div className="flex justify-between">
                    <span>Duration</span>
                    <strong className="text-slate-200">
                      {formatDuration(
                        activeJourney.duration_sec ??
                          activeJourney.duration_seconds
                      )}
                    </strong>
                  </div>
                  <div className="mt-1 flex justify-between">
                    <span>Worst Condition</span>
                    <strong className="text-slate-200">
                      {activeJourney.worst_condition || "--"}
                    </strong>
                  </div>
                  <div className="mt-1 flex justify-between">
                    <span>Scoring Engine</span>
                    <strong className="font-mono text-sky-300">
                      {activeJourney.scoring_source || "ml_rf_kmeans_v1"}
                    </strong>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function CompareView({
  compareIds,
  compareDetails,
  loadingCompare,
  compareChartData,
}) {
  if (compareIds.length < 2) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="max-w-md rounded-2xl border border-slate-800 bg-slate-900/60 p-6 text-center">
          <ArrowRightLeft className="mx-auto h-8 w-8 text-sky-400" />
          <h3 className="mt-3 text-base font-bold text-white">
            Compare Two Journeys
          </h3>
          <p className="mt-1.5 text-xs text-slate-400">
            Select two journeys from the left list to overlay their health
            profiles (0%–100% progress) and inspect score &amp; defect deltas.
          </p>
        </div>
      </div>
    );
  }

  if (loadingCompare) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-28 rounded-2xl bg-slate-900" />
        <div className="h-72 rounded-2xl bg-slate-900" />
      </div>
    );
  }

  const [detailA, detailB] = compareDetails;
  if (!detailA || !detailB) {
    return (
      <div className="rounded-2xl border border-red-500/40 bg-red-950/40 p-5 text-sm text-red-200">
        Unable to load both selected journeys for comparison.
      </div>
    );
  }

  const jA = detailA.journey;
  const jB = detailB.journey;
  const avgA = Number(jA.avg_health_score ?? 0);
  const avgB = Number(jB.avg_health_score ?? 0);
  const avgDelta = avgB - avgA;

  const minA = Number(jA.min_health_score ?? 0);
  const minB = Number(jB.min_health_score ?? 0);
  const minDelta = minB - minA;

  const defA = Number(jA.defects_detected ?? 0);
  const defB = Number(jB.defects_detected ?? 0);
  const defDelta = defB - defA;

  const distA = Number(jA.distance_km ?? 0);
  const distB = Number(jB.distance_km ?? 0);

  return (
    <div className="space-y-4">
      {/* Header Legend */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-2xl border border-sky-500/40 bg-sky-500/10 p-3.5">
          <div className="flex items-center gap-2">
            <span className="rounded bg-sky-500 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
              A
            </span>
            <span className="text-sm font-bold text-white">
              {formatDateTime(jA.started_at)}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-sky-200/80">
            {jA.vehicle_type} · {jA.window_count} windows · {jA.notes || jA.device_id}
          </p>
        </div>
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3.5">
          <div className="flex items-center gap-2">
            <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-extrabold text-slate-950">
              B
            </span>
            <span className="text-sm font-bold text-white">
              {formatDateTime(jB.started_at)}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-amber-200/80">
            {jB.vehicle_type} · {jB.window_count} windows · {jB.notes || jB.device_id}
          </p>
        </div>
      </div>

      {/* Delta Cards */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <DeltaCard
          label="Avg Health (B vs A)"
          value={`${avgA.toFixed(1)} → ${avgB.toFixed(1)}`}
          delta={`${avgDelta >= 0 ? "+" : ""}${avgDelta.toFixed(1)}`}
          positive={avgDelta >= 0}
        />
        <DeltaCard
          label="Defects (B vs A)"
          value={`${defA} → ${defB}`}
          delta={`${defDelta >= 0 ? "+" : ""}${defDelta}`}
          positive={defDelta <= 0}
        />
        <DeltaCard
          label="Min Score (B vs A)"
          value={`${minA.toFixed(1)} → ${minB.toFixed(1)}`}
          delta={`${minDelta >= 0 ? "+" : ""}${minDelta.toFixed(1)}`}
          positive={minDelta >= 0}
        />
        <DeltaCard
          label="Distance"
          value={`${distA.toFixed(2)} vs ${distB.toFixed(2)} km`}
          delta={`${(distB - distA >= 0 ? "+" : "")}${(distB - distA).toFixed(2)} km`}
          neutral
        />
      </div>

      {/* Overlaid Normalized Trip Progress Chart */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
        <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-300">
          Normalized Health Profile Overlay (0%–100% Trip Progress)
        </h3>
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={compareChartData}
              margin={{ top: 8, right: 16, left: -20, bottom: 0 }}
            >
              <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
              <XAxis
                dataKey="progress"
                tick={{ fill: "#94a3b8", fontSize: 10 }}
                axisLine={{ stroke: "#334155" }}
                interval={4}
              />
              <YAxis
                domain={[0, 100]}
                tick={{ fill: "#94a3b8", fontSize: 10 }}
                axisLine={{ stroke: "#334155" }}
              />
              <ReferenceLine
                y={80}
                stroke="#22c55e"
                strokeDasharray="4 4"
                strokeOpacity={0.45}
              />
              <ReferenceLine
                y={35}
                stroke="#ef4444"
                strokeDasharray="4 4"
                strokeOpacity={0.45}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: "#020617",
                  border: "1px solid #334155",
                  borderRadius: "12px",
                  fontSize: "11px",
                }}
              />
              <Legend wrapperStyle={{ fontSize: "11px" }} />
              <Line
                type="monotone"
                dataKey="journeyA"
                name={`Journey A (${formatDateTime(jA.started_at)})`}
                stroke="#38bdf8"
                strokeWidth={2.5}
                dot={false}
                connectNulls
              />
              <Line
                type="monotone"
                dataKey="journeyB"
                name={`Journey B (${formatDateTime(jB.started_at)})`}
                stroke="#f59e0b"
                strokeWidth={2.5}
                dot={false}
                connectNulls
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Side-by-side Breakdown Bars */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <BreakdownBar
          title="Journey A Condition Breakdown"
          breakdown={getBreakdown(jA, detailA.windows)}
        />
        <BreakdownBar
          title="Journey B Condition Breakdown"
          breakdown={getBreakdown(jB, detailB.windows)}
        />
      </div>
    </div>
  );
}

function StatCard({ label, value, accent = "text-white" }) {
  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
        {label}
      </div>
      <div className={`mt-1 text-xl font-extrabold tabular-nums ${accent}`}>
        {value}
      </div>
    </div>
  );
}

function DeltaCard({ label, value, delta, positive = true, neutral = false }) {
  const badgeClass = neutral
    ? "bg-slate-800 text-slate-300"
    : positive
    ? "bg-emerald-500/20 text-emerald-300"
    : "bg-red-500/20 text-red-300";
  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
        {label}
      </div>
      <div className="mt-1 flex items-baseline justify-between gap-2">
        <span className="text-sm font-bold text-white tabular-nums">{value}</span>
        <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-extrabold tabular-nums ${badgeClass}`}>
          {delta}
        </span>
      </div>
    </div>
  );
}
