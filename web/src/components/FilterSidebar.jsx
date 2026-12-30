import {
  ChevronLeft,
  Filter,
  Flame,
  MapPin,
  RefreshCw,
  RotateCcw,
  Route,
  SlidersHorizontal,
} from "lucide-react";

const CONDITIONS = ["All", "Normal", "Mild", "Moderate", "Severe"];
const PRIORITY_TIERS = ["All", "Critical", "High", "Medium", "Low"];

const CONDITION_STYLES = {
  All: "border-slate-600 bg-slate-800 text-slate-200",
  Normal: "border-emerald-500/50 bg-emerald-500/15 text-emerald-300",
  Mild: "border-yellow-500/50 bg-yellow-500/15 text-yellow-300",
  Moderate: "border-orange-500/50 bg-orange-500/15 text-orange-300",
  Severe: "border-red-500/50 bg-red-500/15 text-red-300",
};

const LEGEND_ITEMS = [
  { color: "bg-emerald-500", range: "80–100", label: "Good / Normal" },
  { color: "bg-yellow-500", range: "60–79", label: "Average / Mild" },
  { color: "bg-orange-500", range: "35–59", label: "Poor / Moderate" },
  { color: "bg-red-500", range: "0–34", label: "Very Poor / Severe" },
];

export default function FilterSidebar({
  open,
  onToggleOpen,
  filters,
  onChangeFilters,
  onResetFilters,
  overlays,
  onChangeOverlays,
  matchedCount,
  totalCount,
  loading,
  onRefresh,
}) {
  if (!open) {
    return (
      <button
        type="button"
        onClick={onToggleOpen}
        className="pointer-events-auto flex items-center gap-1.5 rounded-xl border border-slate-700/80 bg-slate-950/92 px-3 py-2 text-xs font-semibold text-slate-100 shadow-2xl backdrop-blur-md transition hover:border-sky-500/70 hover:bg-slate-900"
      >
        <SlidersHorizontal className="h-3.5 w-3.5 text-sky-400" />
        Filters
        <span className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 tabular-nums">
          {matchedCount}
        </span>
      </button>
    );
  }

  return (
    <aside className="pointer-events-auto flex max-h-[calc(100vh-250px)] w-72 flex-col overflow-hidden rounded-2xl border border-slate-700/80 bg-slate-950/94 text-slate-100 shadow-2xl backdrop-blur-md">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <Filter className="h-3.5 w-3.5 text-sky-400" />
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
            Map Filters
          </h2>
        </div>
        <button
          type="button"
          onClick={onToggleOpen}
          title="Collapse filters"
          className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-4 overflow-y-auto px-3.5 py-3 text-xs">
        {/* Segment Match Count */}
        <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2">
          <span className="text-[11px] text-slate-400">Visible segments</span>
          <span className="font-bold text-sky-300 tabular-nums">
            Showing {matchedCount} of {totalCount}
          </span>
        </div>

        {/* Condition Filter */}
        <div>
          <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Condition
          </label>
          <div className="flex flex-wrap gap-1.5">
            {CONDITIONS.map((cond) => {
              const active = filters.condition === cond;
              return (
                <button
                  key={cond}
                  type="button"
                  onClick={() => onChangeFilters({ condition: cond })}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                    active
                      ? `${CONDITION_STYLES[cond]} ring-1 ring-white/30`
                      : "border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                  }`}
                >
                  {cond}
                </button>
              );
            })}
          </div>
        </div>

        {/* Health Score Range */}
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Health Score Range
            </label>
            <span className="text-[11px] font-semibold text-slate-200 tabular-nums">
              {filters.minScore} – {filters.maxScore}
            </span>
          </div>
          <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/50 p-2.5">
            <div className="flex items-center gap-2">
              <span className="w-8 text-[10px] text-slate-400">Min</span>
              <input
                type="range"
                min={0}
                max={100}
                value={filters.minScore}
                onChange={(e) => {
                  const val = Math.min(Number(e.target.value), filters.maxScore);
                  onChangeFilters({ minScore: val });
                }}
                className="h-1.5 flex-1 cursor-pointer accent-sky-500"
              />
              <span className="w-6 text-right text-[11px] tabular-nums text-slate-300">
                {filters.minScore}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-8 text-[10px] text-slate-400">Max</span>
              <input
                type="range"
                min={0}
                max={100}
                value={filters.maxScore}
                onChange={(e) => {
                  const val = Math.max(Number(e.target.value), filters.minScore);
                  onChangeFilters({ maxScore: val });
                }}
                className="h-1.5 flex-1 cursor-pointer accent-sky-500"
              />
              <span className="w-6 text-right text-[11px] tabular-nums text-slate-300">
                {filters.maxScore}
              </span>
            </div>
          </div>
        </div>

        {/* Priority Tier */}
        <div>
          <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Priority Tier
          </label>
          <select
            value={filters.priorityTier}
            onChange={(e) => onChangeFilters({ priorityTier: e.target.value })}
            className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
          >
            {PRIORITY_TIERS.map((tier) => (
              <option key={tier} value={tier}>
                {tier === "All" ? "All Priority Tiers" : tier}
              </option>
            ))}
          </select>
        </div>

        {/* Map Overlays */}
        <div>
          <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Map Overlays
          </label>
          <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/50 p-2.5">
            <ToggleRow
              icon={Route}
              label="Road Health Segments"
              checked={overlays.showSegments}
              onChange={(val) => onChangeOverlays({ showSegments: val })}
              accent="bg-sky-500"
            />
            <ToggleRow
              icon={MapPin}
              label="Defect Hotspots"
              checked={overlays.showDefects}
              onChange={(val) => onChangeOverlays({ showDefects: val })}
              accent="bg-red-500"
            />
            {overlays.showDefects && (
              <div className="ml-5 border-l border-slate-800 pl-2.5">
                <ToggleRow
                  label="Recurring Defects Only"
                  checked={overlays.recurringOnly}
                  onChange={(val) => onChangeOverlays({ recurringOnly: val })}
                  accent="bg-amber-500"
                />
              </div>
            )}
            <ToggleRow
              icon={Flame}
              label="Defect Severity Heatmap"
              checked={overlays.showHeatmap}
              onChange={(val) => onChangeOverlays({ showHeatmap: val })}
              accent="bg-orange-500"
            />
          </div>
        </div>

        {/* Color Legend */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-2.5">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Health Score Legend
          </div>
          <div className="space-y-1.5">
            {LEGEND_ITEMS.map((item) => (
              <div
                key={item.range}
                className="flex items-center justify-between text-[11px]"
              >
                <span className="flex items-center gap-2 text-slate-200">
                  <span className={`h-2.5 w-5 rounded-full ${item.color}`} />
                  {item.label}
                </span>
                <span className="font-mono text-[10px] text-slate-400">
                  {item.range}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Footer Actions */}
      <div className="flex items-center gap-2 border-t border-slate-800 px-3.5 py-2.5">
        <button
          type="button"
          onClick={onResetFilters}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-slate-300 transition hover:bg-slate-800 hover:text-white"
        >
          <RotateCcw className="h-3 w-3" />
          Reset
        </button>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-sky-500 px-2.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-sky-400 disabled:opacity-60"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          Refresh Data
        </button>
      </div>
    </aside>
  );
}

function ToggleRow({ icon: Icon, label, checked, onChange, accent }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-2 text-left"
    >
      <span className="flex items-center gap-2 text-[11px] text-slate-200">
        {Icon && <Icon className="h-3.5 w-3.5 text-slate-400" />}
        {label}
      </span>
      <span
        className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition ${
          checked ? accent : "bg-slate-700"
        }`}
      >
        <span
          className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition ${
            checked ? "translate-x-3.5" : "translate-x-0.5"
          }`}
        />
      </span>
    </button>
  );
}
