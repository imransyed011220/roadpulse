import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { Layers } from "lucide-react";
import { MAP_STYLES } from "./mapStyles";

// Ensure MapLibre GL JS v6 worker is configured cleanly in Vite
maplibregl.setWorkerUrl(workerUrl);

const EMPTY_FC = { type: "FeatureCollection", features: [] };
const ROUTE_SOURCE_ID = "replay-route-segments";
const ROUTE_CASING_LAYER = "replay-route-casing";
const ROUTE_LINE_LAYER = "replay-route-line";

function scoreToColor(score) {
  const s = Number(score ?? 0);
  if (s >= 80) return "#22c55e";
  if (s >= 60) return "#eab308";
  if (s >= 35) return "#f97316";
  return "#ef4444";
}

function createBadgeMarkerElement(label, bgClass, ringClass) {
  const el = document.createElement("div");
  el.className = `flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-extrabold text-white shadow-lg ring-2 ${bgClass} ${ringClass}`;
  el.textContent = label;
  return el;
}

function createVehicleMarkerElement() {
  const wrap = document.createElement("div");
  wrap.className = "relative flex h-6 w-6 items-center justify-center";
  wrap.innerHTML = `
    <span class="absolute h-6 w-6 animate-ping rounded-full bg-sky-400/50"></span>
    <span class="relative h-4 w-4 rounded-full border-2 border-white bg-sky-500 shadow-lg shadow-sky-500/50"></span>
  `;
  return wrap;
}

export default function JourneyReplayMap({
  windows = [],
  activeIndex = 0,
  journeyKey = "",
  onSelectWindowIndex = null,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const startMarkerRef = useRef(null);
  const endMarkerRef = useRef(null);
  const vehicleMarkerRef = useRef(null);
  const lastFittedKeyRef = useRef("");
  const activeStyleRef = useRef("light");

  const [baseStyle, setBaseStyle] = useState("light");

  // Filter valid geolocated windows while keeping original window index for replay scrubbing
  const geoPoints = useMemo(() => {
    const out = [];
    for (let i = 0; i < windows.length; i += 1) {
      const w = windows[i];
      const lat = Number(w?.center_lat);
      const lon = Number(w?.center_lon);
      if (
        w?.center_lat !== null &&
        w?.center_lat !== undefined &&
        w?.center_lon !== null &&
        w?.center_lon !== undefined &&
        Number.isFinite(lat) &&
        Number.isFinite(lon)
      ) {
        out.push({
          origIndex: i,
          lat,
          lon,
          score: Number(w.health_score ?? w.provisional_score ?? 0),
          condition: w.condition || "Unknown",
        });
      }
    }
    return out;
  }, [windows]);

  const routeGeoJson = useMemo(() => {
    if (geoPoints.length === 0) return EMPTY_FC;
    if (geoPoints.length === 1) {
      const p = geoPoints[0];
      const dLon = 10 / (111320 * Math.max(0.1, Math.cos((p.lat * Math.PI) / 180)));
      return {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "LineString",
              coordinates: [
                [p.lon - dLon, p.lat],
                [p.lon + dLon, p.lat],
              ],
            },
            properties: {
              origIndex: p.origIndex,
              color: scoreToColor(p.score),
              score: p.score,
              condition: p.condition,
            },
          },
        ],
      };
    }

    const features = [];
    for (let i = 1; i < geoPoints.length; i += 1) {
      const prev = geoPoints[i - 1];
      const curr = geoPoints[i];
      features.push({
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: [
            [prev.lon, prev.lat],
            [curr.lon, curr.lat],
          ],
        },
        properties: {
          origIndex: curr.origIndex,
          color: scoreToColor(curr.score),
          score: curr.score,
          condition: curr.condition,
        },
      });
    }
    return { type: "FeatureCollection", features };
  }, [geoPoints]);

  const geoPointsRef = useRef(geoPoints);
  const journeyKeyRef = useRef(journeyKey);
  useEffect(() => {
    geoPointsRef.current = geoPoints;
    journeyKeyRef.current = journeyKey;
  }, [geoPoints, journeyKey]);

  const routeGeoJsonRef = useRef(routeGeoJson);
  useEffect(() => {
    routeGeoJsonRef.current = routeGeoJson;
  }, [routeGeoJson]);

  const fitCurrentJourney = useCallback((map, force = false) => {
    const pts = geoPointsRef.current;
    if (!map || !pts.length) return;
    const fitKey = `${journeyKeyRef.current}-${pts.length}`;
    if (!force && lastFittedKeyRef.current === fitKey) return;
    lastFittedKeyRef.current = fitKey;

    const bounds = new maplibregl.LngLatBounds();
    for (const pt of pts) {
      bounds.extend([pt.lon, pt.lat]);
    }
    map.fitBounds(bounds, {
      padding: 50,
      maxZoom: 16,
      duration: 600,
    });
  }, []);

  const onSelectRef = useRef(onSelectWindowIndex);
  useEffect(() => {
    onSelectRef.current = onSelectWindowIndex;
  }, [onSelectWindowIndex]);

  const applyRouteLayers = useCallback((map) => {
    const fc = routeGeoJsonRef.current || EMPTY_FC;
    if (!map.getSource(ROUTE_SOURCE_ID)) {
      map.addSource(ROUTE_SOURCE_ID, {
        type: "geojson",
        data: fc,
      });
    } else {
      map.getSource(ROUTE_SOURCE_ID).setData(fc);
    }

    if (!map.getLayer(ROUTE_CASING_LAYER)) {
      map.addLayer({
        id: ROUTE_CASING_LAYER,
        type: "line",
        source: ROUTE_SOURCE_ID,
        layout: {
          "line-join": "round",
          "line-cap": "round",
        },
        paint: {
          "line-color": "#0f172a",
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10,
            6.5,
            16,
            12,
          ],
          "line-opacity": 0.5,
        },
      });
    }

    if (!map.getLayer(ROUTE_LINE_LAYER)) {
      map.addLayer({
        id: ROUTE_LINE_LAYER,
        type: "line",
        source: ROUTE_SOURCE_ID,
        layout: {
          "line-join": "round",
          "line-cap": "round",
        },
        paint: {
          "line-color": ["get", "color"],
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10,
            4,
            16,
            8.5,
          ],
          "line-opacity": 0.96,
        },
      });
    }
  }, []);

  // Initialize MapLibre once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: MAP_STYLES.light.style,
      center: [78.4867, 17.385],
      zoom: 12,
      attributionControl: true,
    });

    map.addControl(
      new maplibregl.NavigationControl({ showCompass: true }),
      "top-right"
    );

    map.on("error", (e) => {
      console.error("JourneyReplayMap error:", e);
    });

    const handleReady = () => {
      applyRouteLayers(map);
      fitCurrentJourney(map, false);
    };

    map.on("style.load", handleReady);
    map.on("load", handleReady);

    map.on("mouseenter", ROUTE_LINE_LAYER, () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", ROUTE_LINE_LAYER, () => {
      map.getCanvas().style.cursor = "";
    });
    map.on("click", ROUTE_LINE_LAYER, (e) => {
      const idx = e.features?.[0]?.properties?.origIndex;
      if (idx !== undefined && onSelectRef.current) {
        onSelectRef.current(Number(idx));
      }
    });

    mapRef.current = map;

    return () => {
      startMarkerRef.current?.remove();
      endMarkerRef.current?.remove();
      vehicleMarkerRef.current?.remove();
      startMarkerRef.current = null;
      endMarkerRef.current = null;
      vehicleMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, [applyRouteLayers, fitCurrentJourney]);

  // Switch between light (positron) & street (liberty) cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map || activeStyleRef.current === baseStyle) return;
    const styleUrl = MAP_STYLES[baseStyle]?.style;
    if (!styleUrl) return;
    activeStyleRef.current = baseStyle;
    map.setStyle(styleUrl);
  }, [baseStyle]);

  // Update route layers, Start/End markers, and auto-fit bounds when journey changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const sync = () => {
      applyRouteLayers(map);

      startMarkerRef.current?.remove();
      endMarkerRef.current?.remove();
      startMarkerRef.current = null;
      endMarkerRef.current = null;

      if (geoPoints.length > 0) {
        const first = geoPoints[0];
        const last = geoPoints[geoPoints.length - 1];

        startMarkerRef.current = new maplibregl.Marker({
          element: createBadgeMarkerElement(
            "S",
            "bg-emerald-600",
            "ring-white"
          ),
        })
          .setLngLat([first.lon, first.lat])
          .addTo(map);

        if (geoPoints.length > 1) {
          endMarkerRef.current = new maplibregl.Marker({
            element: createBadgeMarkerElement("E", "bg-red-600", "ring-white"),
          })
            .setLngLat([last.lon, last.lat])
            .addTo(map);
        }

        fitCurrentJourney(map, false);
      }
    };

    if (map.isStyleLoaded()) {
      sync();
    } else {
      map.once("style.load", sync);
    }
  }, [geoPoints, journeyKey, applyRouteLayers, fitCurrentJourney]);

  // Move animated Replay Vehicle Marker to active window
  useEffect(() => {
    const map = mapRef.current;
    if (!map || geoPoints.length === 0) {
      vehicleMarkerRef.current?.remove();
      vehicleMarkerRef.current = null;
      return;
    }

    // Find exact match or closest preceding geolocated window
    let target = geoPoints[0];
    for (const pt of geoPoints) {
      if (pt.origIndex <= activeIndex) {
        target = pt;
      } else {
        break;
      }
    }

    if (!vehicleMarkerRef.current) {
      vehicleMarkerRef.current = new maplibregl.Marker({
        element: createVehicleMarkerElement(),
      })
        .setLngLat([target.lon, target.lat])
        .addTo(map);
    } else {
      vehicleMarkerRef.current.setLngLat([target.lon, target.lat]);
    }
  }, [geoPoints, activeIndex]);

  return (
    <div className="relative h-full w-full overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
      <div ref={containerRef} className="h-full w-full" />

      {/* Compact basemap toggle */}
      <div className="absolute left-3 top-3 z-10 flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900/92 p-1 shadow-lg backdrop-blur-md">
        <Layers className="ml-1 mr-0.5 h-3 w-3 text-slate-400" />
        {["light", "street"].map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => setBaseStyle(id)}
            className={`rounded-md px-2 py-0.5 text-[10px] font-semibold transition ${
              baseStyle === id
                ? "bg-sky-500 text-white"
                : "text-slate-300 hover:bg-slate-800 hover:text-white"
            }`}
          >
            {MAP_STYLES[id].label}
          </button>
        ))}
      </div>

      {geoPoints.length === 0 && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-950/75 text-xs text-slate-400 backdrop-blur-sm">
          No geolocated sensor windows available for this journey.
        </div>
      )}
    </div>
  );
}
