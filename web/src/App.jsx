import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  LogIn,
  LogOut,
  Map as MapIcon,
  RefreshCw,
  Route,
  ShieldAlert,
  ShieldCheck,
  User,
} from "lucide-react";
import {
  clearStoredAuth,
  getAnalyticsOverview,
  getCurrentUser,
  getDefects,
  getHealth,
  getSegments,
  getStoredAuth,
} from "./api/client";
import AuthModal from "./components/AuthModal";
import FilterSidebar from "./components/FilterSidebar";
import RoadMap from "./components/RoadMap";
import SearchBar from "./components/SearchBar";
import SegmentInspector from "./components/SegmentInspector";
import AdminConsolePage from "./pages/AdminConsolePage";
import JourneysPage from "./pages/JourneysPage";
import PriorityPage from "./pages/PriorityPage";

const ADMIN_PATH = import.meta.env.VITE_ADMIN_PATH || "/rp-ops-9x4k";

const TABS = [
  { id: "map", label: "Live Map", icon: MapIcon },
  { id: "journeys", label: "Journeys", icon: Route },
  { id: "priority", label: "Priority", icon: ShieldAlert },
];

const DEFAULT_FILTERS = {
  condition: "All",
  minScore: 0,
  maxScore: 100,
  priorityTier: "All",
};

const DEFAULT_OVERLAYS = {
  showSegments: true,
  showDefects: true,
  recurringOnly: false,
  showHeatmap: false,
};

export default function App() {
  const isAdminRoute =
    typeof window !== "undefined" &&
    window.location.pathname === ADMIN_PATH;

  if (isAdminRoute) {
    return <AdminConsolePage />;
  }

  return <RoadPulseDashboard />;
}

function RoadPulseDashboard() {
  const [activeTab, setActiveTab] = useState("map");
  const [health, setHealth] = useState(null);
  const [overview, setOverview] = useState(null);
  const [segments, setSegments] = useState({
    type: "FeatureCollection",
    features: [],
  });
  const [defects, setDefects] = useState({
    type: "FeatureCollection",
    features: [],
  });

  const [currentUser, setCurrentUser] = useState(() => getStoredAuth().user);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [overlays, setOverlays] = useState(DEFAULT_OVERLAYS);
  const [selectedSegmentId, setSelectedSegmentId] = useState(null);
  const [flyToLocation, setFlyToLocation] = useState(null);
  const [searchPin, setSearchPin] = useState(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadDashboardData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [healthRes, overviewRes, segRes, defRes] = await Promise.all([
        getHealth(),
        getAnalyticsOverview(),
        getSegments({ limit: 1000 }),
        getDefects(),
      ]);
      setHealth(healthRes);
      setOverview(overviewRes);
      setSegments(segRes);
      setDefects(defRes);
    } catch (err) {
      setError(
        err?.response?.data?.detail ||
          err?.message ||
          "Could not connect to the RoadPulse FastAPI backend."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboardData();
  }, [loadDashboardData]);

  // Silently validate stored JWT session on startup
  useEffect(() => {
    const { token } = getStoredAuth();
    if (!token) return;
    getCurrentUser()
      .then((user) => {
        if (user?.id) setCurrentUser(user);
      })
      .catch(() => {
        clearStoredAuth();
        setCurrentUser(null);
      });
  }, []);

  const filteredSegments = useMemo(() => {
    const all = segments?.features || [];
    const matched = all.filter((f) => {
      const p = f.properties || {};
      const score = Number(p.health_score ?? 0);
      if (filters.condition !== "All" && p.condition !== filters.condition) {
        return false;
      }
      if (score < filters.minScore || score > filters.maxScore) {
        return false;
      }
      if (
        filters.priorityTier !== "All" &&
        p.priority_tier !== filters.priorityTier
      ) {
        return false;
      }
      return true;
    });
    return { type: "FeatureCollection", features: matched };
  }, [segments, filters]);

  const filteredDefects = useMemo(() => {
    const all = defects?.features || [];
    if (!overlays.recurringOnly) {
      return { type: "FeatureCollection", features: all };
    }
    return {
      type: "FeatureCollection",
      features: all.filter((f) => f.properties?.is_recurring === true),
    };
  }, [defects, overlays.recurringOnly]);

  const handleSelectLocation = useCallback((loc) => {
    setFlyToLocation(loc);
    setSearchPin({ lat: loc.lat, lon: loc.lon, label: loc.label });
  }, []);

  const handleClearLocation = useCallback(() => {
    setSearchPin(null);
  }, []);

  // Cross-tab jump from Priority Table -> Live Map + SegmentInspector
  const handleLocateOnMap = useCallback((seg) => {
    if (!seg) return;
    setActiveTab("map");
    setSelectedSegmentId(seg.segment_id);
    setFlyToLocation({
      lat: Number(seg.center_lat),
      lon: Number(seg.center_lon),
      zoom: 16,
      key: Date.now(),
    });
  }, []);

  const handleLogout = () => {
    clearStoredAuth();
    setCurrentUser(null);
  };

  const mlActive = Boolean(
    health?.ml_models_loaded ||
      (overview?.model_info?.rf_loaded && overview?.model_info?.kmeans_loaded)
  );

  const avgHealth = overview?.avg_network_health ?? 0;
  const avgHealthColor =
    avgHealth >= 80
      ? "text-emerald-400"
      : avgHealth >= 60
      ? "text-yellow-400"
      : avgHealth >= 40
      ? "text-orange-400"
      : "text-red-400";

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      {/* Top Navigation & KPI Bar */}
      <header className="z-30 flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/95 px-4 py-2.5 backdrop-blur-md">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-sky-500 to-indigo-600 shadow-lg shadow-sky-500/20">
            <Activity className="h-5 w-5 text-white" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-extrabold tracking-tight text-white">
                RoadPulse
              </h1>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                  error
                    ? "border-red-500/40 bg-red-500/15 text-red-300"
                    : mlActive
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : "border-amber-500/40 bg-amber-500/15 text-amber-300"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    error
                      ? "bg-red-400"
                      : mlActive
                      ? "bg-emerald-400"
                      : "bg-amber-400"
                  }`}
                />
                {error
                  ? "Backend Offline"
                  : mlActive
                  ? "RF + K-Means Active"
                  : "Connecting..."}
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Crowdsourced Road Health &amp; Defect Intelligence
            </p>
          </div>
        </div>

        {/* 4 Compact KPI Pills */}
        <div className="hidden items-center gap-2 2xl:flex">
          <KpiPill
            label="Total Segments"
            value={overview?.total_segments ?? "--"}
          />
          <KpiPill
            label="Avg Road Health"
            value={
              overview?.avg_network_health !== undefined
                ? `${Number(overview.avg_network_health).toFixed(1)}`
                : "--"
            }
            valueClass={avgHealthColor}
          />
          <KpiPill
            label="Recurring Defects"
            value={overview?.recurring_defects ?? "--"}
            valueClass={
              (overview?.recurring_defects ?? 0) > 0
                ? "text-red-400"
                : "text-slate-100"
            }
          />
          <KpiPill
            label="Total Journeys"
            value={overview?.total_journeys ?? "--"}
          />
        </div>

        {/* Tabs + Auth + Refresh */}
        <div className="flex items-center gap-2">
          <nav className="flex items-center rounded-xl border border-slate-800 bg-slate-900 p-1">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    isActive
                      ? "bg-sky-500 text-white shadow"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </nav>

          {/* Role Login / Active Session */}
          {currentUser ? (
            <div className="flex items-center gap-1.5">
              <span
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold ${
                  currentUser.role === "authority"
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : "border-sky-500/40 bg-sky-500/15 text-sky-300"
                }`}
                title={`${currentUser.name} (${currentUser.email})`}
              >
                {currentUser.role === "authority" ? (
                  <ShieldCheck className="h-3.5 w-3.5" />
                ) : (
                  <User className="h-3.5 w-3.5" />
                )}
                {currentUser.role === "authority" ? "Authority" : "Driver"}
              </span>
              <button
                type="button"
                onClick={handleLogout}
                title="Sign out"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-slate-400 transition hover:border-red-500/50 hover:text-red-300"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-sky-500/60 hover:text-white"
            >
              <LogIn className="h-3.5 w-3.5 text-sky-400" />
              Sign In
            </button>
          )}

          <button
            type="button"
            onClick={loadDashboardData}
            title="Refresh live data"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-slate-300 transition hover:border-sky-500/60 hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </header>

      {/* Error Banner */}
      {error && (
        <div className="z-20 flex items-center justify-between border-b border-red-500/30 bg-red-950/80 px-4 py-2 text-xs text-red-200">
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-red-400" />
            {error}
          </span>
          <button
            type="button"
            onClick={loadDashboardData}
            className="rounded-md border border-red-400/40 px-2.5 py-1 text-[11px] font-semibold hover:bg-red-900/60"
          >
            Retry
          </button>
        </div>
      )}

      {/* Main Content */}
      <main className="relative flex flex-1 overflow-hidden">
        {activeTab === "map" ? (
          <>
            <div className="relative flex-1 overflow-hidden">
              <RoadMap
                segmentsData={filteredSegments}
                defectsData={filteredDefects}
                selectedSegmentId={selectedSegmentId}
                onSelectSegment={(id) => setSelectedSegmentId(id)}
                flyToLocation={flyToLocation}
                searchPin={searchPin}
                showSegments={overlays.showSegments}
                showHeatmap={overlays.showHeatmap}
                showDefects={overlays.showDefects}
                onToggleHeatmap={() =>
                  setOverlays((prev) => ({
                    ...prev,
                    showHeatmap: !prev.showHeatmap,
                  }))
                }
                onToggleDefects={() =>
                  setOverlays((prev) => ({
                    ...prev,
                    showDefects: !prev.showDefects,
                  }))
                }
              />

              {/* Floating Top-Left Search + Collapsible Filter Sidebar */}
              <div className="pointer-events-none absolute left-4 top-4 z-20 flex flex-col items-start gap-2.5">
                <div className="pointer-events-auto w-72">
                  <SearchBar
                    onSelectLocation={handleSelectLocation}
                    onClearLocation={handleClearLocation}
                  />
                </div>
                <FilterSidebar
                  open={sidebarOpen}
                  onToggleOpen={() => setSidebarOpen((v) => !v)}
                  filters={filters}
                  onChangeFilters={(patch) =>
                    setFilters((prev) => ({ ...prev, ...patch }))
                  }
                  onResetFilters={() => setFilters(DEFAULT_FILTERS)}
                  overlays={overlays}
                  onChangeOverlays={(patch) =>
                    setOverlays((prev) => ({ ...prev, ...patch }))
                  }
                  matchedCount={filteredSegments.features.length}
                  totalCount={segments.features.length}
                  loading={loading}
                  onRefresh={loadDashboardData}
                />
              </div>

              {/* Subtle cloud cold-start indicator during initial load */}
              {loading && !error && (segments?.features?.length || 0) === 0 && (
                <div className="pointer-events-none absolute inset-x-0 top-4 z-10 flex justify-center">
                  <div className="inline-flex items-center gap-2 rounded-full border border-sky-500/40 bg-slate-950/92 px-4 py-1.5 text-xs font-medium text-sky-200 shadow-xl backdrop-blur-md">
                    <RefreshCw className="h-3.5 w-3.5 animate-spin text-sky-400" />
                    Connecting to cloud backend (may take ~40s on cold start)...
                  </div>
                </div>
              )}

              {!loading && !error && (segments?.features?.length || 0) === 0 && (
                <div className="pointer-events-none absolute inset-x-0 top-6 z-10 flex justify-center">
                  <div className="rounded-xl border border-amber-500/40 bg-slate-950/90 px-4 py-2.5 text-xs text-amber-200 shadow-xl backdrop-blur-md">
                    No road segments in MongoDB yet. Run{" "}
                    <code className="rounded bg-slate-800 px-1.5 py-0.5 text-amber-300">
                      python backend/seed_pvs_demo.py --minutes 4 --simulate-history
                    </code>{" "}
                    to populate demo roads.
                  </div>
                </div>
              )}
            </div>

            {selectedSegmentId && (
              <div className="z-30 h-full shrink-0">
                <SegmentInspector
                  segmentId={selectedSegmentId}
                  onClose={() => setSelectedSegmentId(null)}
                />
              </div>
            )}
          </>
        ) : activeTab === "journeys" ? (
          <JourneysPage onDataChanged={loadDashboardData} />
        ) : (
          <PriorityPage
            overview={overview}
            currentUser={currentUser}
            onLocateOnMap={handleLocateOnMap}
            onDataChanged={loadDashboardData}
          />
        )}
      </main>

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthSuccess={(user) => setCurrentUser(user)}
      />
    </div>
  );
}

function KpiPill({ label, value, valueClass = "text-white" }) {
  return (
    <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-1.5">
      <span className="text-[10px] font-medium uppercase tracking-wide text-slate-400">
        {label}
      </span>
      <span className={`text-sm font-extrabold tabular-nums ${valueClass}`}>
        {value}
      </span>
    </div>
  );
}
