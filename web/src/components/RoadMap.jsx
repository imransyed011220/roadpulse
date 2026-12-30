import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { Flame, Globe2, Layers, MapPin, Maximize2 } from "lucide-react";
import { DEFAULT_BASE_STYLE, MAP_STYLES, MAP_STYLE_LIST } from "./mapStyles";
import MiniHealthSparkline from "./MiniHealthSparkline";

// Required for maplibre-gl v6 in Vite so vector tile & GeoJSON workers load cleanly
maplibregl.setWorkerUrl(workerUrl);

const EMPTY_FC = { type: "FeatureCollection", features: [] };

const SEGMENTS_SOURCE_ID = "road-segments";
const SEGMENTS_OUTLINE_LAYER = "road-segments-selected-outline";
const SEGMENTS_CASING_LAYER = "road-segments-casing";
const SEGMENTS_LINE_LAYER = "road-segments-line";

const DEFECTS_SOURCE_ID = "defects";
const DEFECTS_HEATMAP_LAYER = "defects-heatmap";
const DEFECTS_POINTS_LAYER = "defects-points";

const REGION_CLUSTER_DEG = 1.0; // ~100 km grouping radius

const STATUS_TAG_CLASSES = {
  "Performing Well": "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
  "Upgraded / Improving": "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
  "Early Monitoring": "bg-sky-500/20 text-sky-300 border-sky-500/40",
  Degrading: "bg-orange-500/20 text-orange-300 border-orange-500/40",
  "Needs Repair": "bg-amber-500/20 text-amber-300 border-amber-500/40",
  "Severely Damaged": "bg-red-500/20 text-red-300 border-red-500/40",
};

function parseTimelineProperty(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function getFeatureCoords(feature) {
  const geom = feature?.geometry;
  if (!geom) return [];
  const coords = [];
  if (
    geom.type === "Point" &&
    Array.isArray(geom.coordinates) &&
    geom.coordinates.length >= 2
  ) {
    coords.push(geom.coordinates);
  } else if (geom.type === "LineString" && Array.isArray(geom.coordinates)) {
    for (const pt of geom.coordinates) {
      if (Array.isArray(pt) && pt.length >= 2) coords.push(pt);
    }
  } else if (
    geom.type === "MultiLineString" &&
    Array.isArray(geom.coordinates)
  ) {
    for (const line of geom.coordinates) {
      for (const pt of line) {
        if (Array.isArray(pt) && pt.length >= 2) coords.push(pt);
      }
    }
  }
  return coords.filter(
    ([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat)
  );
}

function getFeatureCentroid(feature) {
  const pts = getFeatureCoords(feature);
  if (!pts.length) return null;
  let sumLon = 0;
  let sumLat = 0;
  for (const [lon, lat] of pts) {
    sumLon += lon;
    sumLat += lat;
  }
  return { lon: sumLon / pts.length, lat: sumLat / pts.length };
}

function formatShortRegionLabel(lat, lon) {
  const latHemi = lat >= 0 ? "N" : "S";
  const lonHemi = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(1)}°${latHemi}, ${Math.abs(lon).toFixed(1)}°${lonHemi}`;
}

/**
 * Group loaded road segments into regional spatial clusters (~1.0° / ~100 km)
 * sorted from densest (most segments) to sparsest so cross-continent datasets
 * never zoom the map out to a global view.
 */
function clusterSegmentRegions(featureCollection) {
  const features = featureCollection?.features || [];
  const items = [];
  for (const f of features) {
    const c = getFeatureCentroid(f);
    if (c) items.push({ feature: f, ...c });
  }
  if (!items.length) return [];

  const visited = new Array(items.length).fill(false);
  const regions = [];

  for (let i = 0; i < items.length; i += 1) {
    if (visited[i]) continue;
    visited[i] = true;
    const queue = [items[i]];
    const members = [items[i]];

    while (queue.length > 0) {
      const curr = queue.shift();
      for (let j = 0; j < items.length; j += 1) {
        if (visited[j]) continue;
        const dLat = Math.abs(curr.lat - items[j].lat);
        const dLon = Math.abs(curr.lon - items[j].lon);
        if (dLat <= REGION_CLUSTER_DEG && dLon <= REGION_CLUSTER_DEG) {
          visited[j] = true;
          queue.push(items[j]);
          members.push(items[j]);
        }
      }
    }

    const bounds = new maplibregl.LngLatBounds();
    let sumLat = 0;
    let sumLon = 0;
    for (const m of members) {
      sumLat += m.lat;
      sumLon += m.lon;
      for (const [lon, lat] of getFeatureCoords(m.feature)) {
        bounds.extend([lon, lat]);
      }
    }

    const centerLat = sumLat / members.length;
    const centerLon = sumLon / members.length;
    regions.push({
      id: `${centerLat.toFixed(1)}_${centerLon.toFixed(1)}`,
      count: members.length,
      centerLat,
      centerLon,
      label: formatShortRegionLabel(centerLat, centerLon),
      bounds,
    });
  }

  regions.sort((a, b) => b.count - a.count);
  return regions;
}

export default function RoadMap({
  segmentsData,
  defectsData,
  selectedSegmentId = null,
  onSelectSegment = null,
  onSelectDefect = null,
  flyToLocation = null,
  searchPin = null,
  initialBaseStyle = DEFAULT_BASE_STYLE,
  showSegments = true,
  showHeatmap = false,
  showDefects = true,
  onToggleHeatmap = null,
  onToggleDefects = null,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const searchMarkerRef = useRef(null);
  const hasAutoFittedRef = useRef(false);
  const activeStyleIdRef = useRef(
    MAP_STYLES[initialBaseStyle] ? initialBaseStyle : DEFAULT_BASE_STYLE
  );

  const [baseStyle, setBaseStyle] = useState(activeStyleIdRef.current);
  const [activeRegionIdx, setActiveRegionIdx] = useState(0);
  const [hoverInfo, setHoverInfo] = useState(null);

  const regions = useMemo(
    () => clusterSegmentRegions(segmentsData),
    [segmentsData]
  );

  const regionsRef = useRef(regions);
  useEffect(() => {
    regionsRef.current = regions;
    if (activeRegionIdx >= regions.length && regions.length > 0) {
      setActiveRegionIdx(0);
    }
  }, [regions, activeRegionIdx]);

  // Keep latest data/UI state in refs so style.load re-hydration always uses fresh values
  const dataRefs = useRef({
    segmentsData: segmentsData || EMPTY_FC,
    defectsData: defectsData || EMPTY_FC,
    selectedSegmentId,
    showSegments,
    showHeatmap,
    showDefects,
  });

  useEffect(() => {
    dataRefs.current = {
      segmentsData: segmentsData || EMPTY_FC,
      defectsData: defectsData || EMPTY_FC,
      selectedSegmentId,
      showSegments,
      showHeatmap,
      showDefects,
    };
  }, [
    segmentsData,
    defectsData,
    selectedSegmentId,
    showSegments,
    showHeatmap,
    showDefects,
  ]);

  const onSelectSegmentRef = useRef(onSelectSegment);
  const onSelectDefectRef = useRef(onSelectDefect);
  const flyToLocationRef = useRef(flyToLocation);
  useEffect(() => {
    onSelectSegmentRef.current = onSelectSegment;
    onSelectDefectRef.current = onSelectDefect;
    flyToLocationRef.current = flyToLocation;
  }, [onSelectSegment, onSelectDefect, flyToLocation]);

  const applyCustomLayers = useCallback((map) => {
    const {
      segmentsData: segs,
      defectsData: defs,
      selectedSegmentId: selId,
      showSegments: segsOn,
      showHeatmap: heatOn,
      showDefects: ptsOn,
    } = dataRefs.current;

    const segVisibility = segsOn ? "visible" : "none";

    // 1. Road Segments source
    if (!map.getSource(SEGMENTS_SOURCE_ID)) {
      map.addSource(SEGMENTS_SOURCE_ID, {
        type: "geojson",
        data: segs || EMPTY_FC,
      });
    } else {
      map.getSource(SEGMENTS_SOURCE_ID).setData(segs || EMPTY_FC);
    }

    // Selected segment highlight outline (outermost glow)
    if (!map.getLayer(SEGMENTS_OUTLINE_LAYER)) {
      map.addLayer({
        id: SEGMENTS_OUTLINE_LAYER,
        type: "line",
        source: SEGMENTS_SOURCE_ID,
        layout: {
          "line-join": "round",
          "line-cap": "round",
          visibility: segVisibility,
        },
        paint: {
          "line-color": "#38bdf8",
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10,
            10,
            13,
            13,
            16,
            16,
          ],
          "line-opacity": 0.92,
        },
        filter: ["==", ["get", "segment_id"], selId || "__none__"],
      });
    } else {
      map.setLayoutProperty(SEGMENTS_OUTLINE_LAYER, "visibility", segVisibility);
      map.setFilter(SEGMENTS_OUTLINE_LAYER, [
        "==",
        ["get", "segment_id"],
        selId || "__none__",
      ]);
    }

    // Subtle dark casing underneath colored road lines for contrast on Light/Street/Dark maps
    if (!map.getLayer(SEGMENTS_CASING_LAYER)) {
      map.addLayer({
        id: SEGMENTS_CASING_LAYER,
        type: "line",
        source: SEGMENTS_SOURCE_ID,
        layout: {
          "line-join": "round",
          "line-cap": "round",
          visibility: segVisibility,
        },
        paint: {
          "line-color": "#0f172a",
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10,
            6.5,
            13,
            9,
            16,
            12,
          ],
          "line-opacity": 0.55,
        },
      });
    } else {
      map.setLayoutProperty(SEGMENTS_CASING_LAYER, "visibility", segVisibility);
    }

    // Main color-coded road segment lines (4px @ z10 -> 9px @ z16)
    if (!map.getLayer(SEGMENTS_LINE_LAYER)) {
      map.addLayer({
        id: SEGMENTS_LINE_LAYER,
        type: "line",
        source: SEGMENTS_SOURCE_ID,
        layout: {
          "line-join": "round",
          "line-cap": "round",
          visibility: segVisibility,
        },
        paint: {
          "line-color": [
            "coalesce",
            ["get", "color_hex"],
            [
              "step",
              ["coalesce", ["get", "health_score"], 50],
              "#ef4444",
              35,
              "#f97316",
              60,
              "#eab308",
              80,
              "#22c55e",
            ],
          ],
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10,
            4,
            13,
            6.5,
            16,
            9,
          ],
          "line-opacity": 0.96,
        },
      });
    } else {
      map.setLayoutProperty(SEGMENTS_LINE_LAYER, "visibility", segVisibility);
    }

    // 2. Defects source
    if (!map.getSource(DEFECTS_SOURCE_ID)) {
      map.addSource(DEFECTS_SOURCE_ID, {
        type: "geojson",
        data: defs || EMPTY_FC,
      });
    } else {
      map.getSource(DEFECTS_SOURCE_ID).setData(defs || EMPTY_FC);
    }

    // Native WebGL heatmap weighted by occurrence_count
    if (!map.getLayer(DEFECTS_HEATMAP_LAYER)) {
      map.addLayer({
        id: DEFECTS_HEATMAP_LAYER,
        type: "heatmap",
        source: DEFECTS_SOURCE_ID,
        layout: {
          visibility: heatOn ? "visible" : "none",
        },
        paint: {
          "heatmap-weight": [
            "interpolate",
            ["linear"],
            ["coalesce", ["get", "occurrence_count"], 1],
            1,
            0.35,
            3,
            0.75,
            6,
            1.0,
          ],
          "heatmap-intensity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10,
            1.2,
            16,
            2.4,
          ],
          "heatmap-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10,
            16,
            15,
            28,
            18,
            38,
          ],
          "heatmap-opacity": 0.78,
          "heatmap-color": [
            "interpolate",
            ["linear"],
            ["heatmap-density"],
            0,
            "rgba(0, 0, 0, 0)",
            0.2,
            "rgba(253, 224, 71, 0.55)",
            0.5,
            "rgba(249, 115, 22, 0.78)",
            0.8,
            "rgba(239, 68, 68, 0.9)",
            1,
            "rgba(153, 27, 27, 0.95)",
          ],
        },
      });
    } else {
      map.setLayoutProperty(
        DEFECTS_HEATMAP_LAYER,
        "visibility",
        heatOn ? "visible" : "none"
      );
    }

    // Clickable defect markers (larger rings for recurring defects)
    if (!map.getLayer(DEFECTS_POINTS_LAYER)) {
      map.addLayer({
        id: DEFECTS_POINTS_LAYER,
        type: "circle",
        source: DEFECTS_SOURCE_ID,
        layout: {
          visibility: ptsOn ? "visible" : "none",
        },
        paint: {
          "circle-radius": [
            "case",
            ["==", ["get", "is_recurring"], true],
            ["interpolate", ["linear"], ["zoom"], 11, 7, 16, 11],
            ["interpolate", ["linear"], ["zoom"], 11, 4.5, 16, 7],
          ],
          "circle-color": [
            "case",
            ["==", ["get", "is_recurring"], true],
            "#ef4444",
            "#f59e0b",
          ],
          "circle-stroke-width": [
            "case",
            ["==", ["get", "is_recurring"], true],
            2.5,
            1.5,
          ],
          "circle-stroke-color": [
            "case",
            ["==", ["get", "is_recurring"], true],
            "#fef08a",
            "#ffffff",
          ],
          "circle-opacity": 0.94,
        },
      });
    } else {
      map.setLayoutProperty(
        DEFECTS_POINTS_LAYER,
        "visibility",
        ptsOn ? "visible" : "none"
      );
    }
  }, []);

  const fitToRegion = useCallback((idx = 0) => {
    const map = mapRef.current;
    const list = regionsRef.current;
    if (!map || !list.length) return;
    const targetIdx = idx % list.length;
    setActiveRegionIdx(targetIdx);
    map.fitBounds(list[targetIdx].bounds, {
      padding: 60,
      maxZoom: 16,
      duration: 800,
    });
  }, []);

  const handleFitButtonClick = useCallback(() => {
    const list = regionsRef.current;
    if (!list.length) return;
    if (list.length > 1) {
      fitToRegion((activeRegionIdx + 1) % list.length);
    } else {
      fitToRegion(0);
    }
  }, [activeRegionIdx, fitToRegion]);

  // Initialize MapLibre map once with OpenFreeMap vector style
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const styleUrl =
      MAP_STYLES[activeStyleIdRef.current]?.style || MAP_STYLES.light.style;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: styleUrl,
      center: [78.4867, 17.385],
      zoom: 11,
      attributionControl: true,
    });

    map.addControl(
      new maplibregl.NavigationControl({ visualizePitch: true }),
      "top-right"
    );
    map.addControl(
      new maplibregl.ScaleControl({ maxWidth: 120, unit: "metric" }),
      "bottom-right"
    );

    // Log MapLibre errors visibly in DevTools
    map.on("error", (e) => {
      console.error("MapLibre error:", e);
    });

    const handleReady = () => {
      applyCustomLayers(map);
      if (!hasAutoFittedRef.current && regionsRef.current.length > 0) {
        hasAutoFittedRef.current = true;
        if (!flyToLocationRef.current) {
          fitToRegion(0);
        }
      }
    };

    // Re-add custom GeoJSON sources and layers whenever a style loads/switches
    map.on("style.load", handleReady);
    map.on("load", handleReady);

    // Hover & click interactions for road segments
    map.on("mousemove", SEGMENTS_LINE_LAYER, (e) => {
      map.getCanvas().style.cursor = "pointer";
      const feature = e.features?.[0];
      if (!feature) return;
      setHoverInfo({
        type: "segment",
        x: e.point.x,
        y: e.point.y,
        props: feature.properties || {},
      });
    });

    map.on("mouseleave", SEGMENTS_LINE_LAYER, () => {
      map.getCanvas().style.cursor = "";
      setHoverInfo(null);
    });

    map.on("click", SEGMENTS_LINE_LAYER, (e) => {
      const feature = e.features?.[0];
      const segId = feature?.properties?.segment_id;
      if (segId && onSelectSegmentRef.current) {
        onSelectSegmentRef.current(segId);
      }
    });

    // Hover & click interactions for defect markers
    map.on("mousemove", DEFECTS_POINTS_LAYER, (e) => {
      map.getCanvas().style.cursor = "pointer";
      const feature = e.features?.[0];
      if (!feature) return;
      setHoverInfo({
        type: "defect",
        x: e.point.x,
        y: e.point.y,
        props: feature.properties || {},
      });
    });

    map.on("mouseleave", DEFECTS_POINTS_LAYER, () => {
      map.getCanvas().style.cursor = "";
      setHoverInfo(null);
    });

    map.on("click", DEFECTS_POINTS_LAYER, (e) => {
      const feature = e.features?.[0];
      const props = feature?.properties || {};
      if (onSelectDefectRef.current) {
        onSelectDefectRef.current(props);
      } else if (props.segment_id && onSelectSegmentRef.current) {
        onSelectSegmentRef.current(props.segment_id);
      }
    });

    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [applyCustomLayers, fitToRegion]);

  // Switch OpenFreeMap style cleanly without losing custom GeoJSON overlays
  useEffect(() => {
    const map = mapRef.current;
    if (!map || activeStyleIdRef.current === baseStyle) return;
    const styleUrl = MAP_STYLES[baseStyle]?.style;
    if (!styleUrl) return;
    activeStyleIdRef.current = baseStyle;
    map.setStyle(styleUrl);
  }, [baseStyle]);

  // Sync GeoJSON data, layer visibility, and auto-fit to densest region on first load
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const sync = () => {
      applyCustomLayers(map);
      if (!hasAutoFittedRef.current && regionsRef.current.length > 0) {
        hasAutoFittedRef.current = true;
        if (!flyToLocationRef.current) {
          fitToRegion(0); // Densest region cluster first
        }
      }
    };

    if (map.isStyleLoaded()) {
      sync();
    } else {
      map.once("style.load", sync);
    }
  }, [
    segmentsData,
    defectsData,
    selectedSegmentId,
    showSegments,
    showHeatmap,
    showDefects,
    applyCustomLayers,
    fitToRegion,
  ]);

  // Temporary search pin marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (searchMarkerRef.current) {
      searchMarkerRef.current.remove();
      searchMarkerRef.current = null;
    }

    if (searchPin) {
      const lat = Number(searchPin.lat);
      const lon = Number(searchPin.lon);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        const marker = new maplibregl.Marker({ color: "#0ea5e9" })
          .setLngLat([lon, lat])
          .addTo(map);
        searchMarkerRef.current = marker;
      }
    }

    return () => {
      if (searchMarkerRef.current) {
        searchMarkerRef.current.remove();
        searchMarkerRef.current = null;
      }
    };
  }, [searchPin]);

  // Fly to searched location from Nominatim SearchBar
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !flyToLocation) return;

    if (Array.isArray(flyToLocation.bbox) && flyToLocation.bbox.length === 4) {
      const [south, north, west, east] = flyToLocation.bbox.map(Number);
      if ([south, north, west, east].every(Number.isFinite)) {
        map.fitBounds(
          [
            [west, south],
            [east, north],
          ],
          { padding: 60, maxZoom: 15, duration: 900 }
        );
        return;
      }
    }

    const lat = Number(flyToLocation.lat);
    const lon = Number(flyToLocation.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      map.flyTo({
        center: [lon, lat],
        zoom: flyToLocation.zoom || 14,
        duration: 900,
      });
    }
  }, [flyToLocation]);

  const activeRegion = regions[activeRegionIdx] || null;

  return (
    <div className="relative h-full w-full overflow-hidden bg-slate-900">
      <div ref={containerRef} className="h-full w-full" />

      {/* Floating Bottom-Left Controls: Basemap + Overlays + Regional Fit */}
      <div className="pointer-events-auto absolute bottom-5 left-4 z-10 flex flex-col gap-2">
        <div className="flex items-center gap-1 rounded-xl border border-slate-700/80 bg-slate-900/90 p-1 shadow-xl backdrop-blur-md">
          <span className="flex items-center gap-1 px-2 text-[11px] font-medium text-slate-400">
            <Layers className="h-3.5 w-3.5" />
            Map
          </span>
          {MAP_STYLE_LIST.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setBaseStyle(item.id)}
              className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                baseStyle === item.id
                  ? "bg-sky-500 text-white shadow"
                  : "text-slate-300 hover:bg-slate-800 hover:text-white"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {onToggleHeatmap && (
            <button
              type="button"
              onClick={onToggleHeatmap}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold shadow-lg backdrop-blur-md transition ${
                showHeatmap
                  ? "border-orange-500 bg-slate-900/95 text-orange-300 ring-1 ring-orange-500/40"
                  : "border-slate-700 bg-slate-900/90 text-slate-100 hover:bg-slate-800"
              }`}
            >
              <Flame
                className={`h-3.5 w-3.5 ${
                  showHeatmap ? "text-orange-400" : "text-slate-400"
                }`}
              />
              Heatmap
            </button>
          )}

          {onToggleDefects && (
            <button
              type="button"
              onClick={onToggleDefects}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold shadow-lg backdrop-blur-md transition ${
                showDefects
                  ? "border-red-500 bg-slate-900/95 text-red-300 ring-1 ring-red-500/40"
                  : "border-slate-700 bg-slate-900/90 text-slate-100 hover:bg-slate-800"
              }`}
            >
              <MapPin
                className={`h-3.5 w-3.5 ${
                  showDefects ? "text-red-400" : "text-slate-400"
                }`}
              />
              Defects
            </button>
          )}

          <button
            type="button"
            onClick={handleFitButtonClick}
            disabled={regions.length === 0}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900/90 px-2.5 py-1.5 text-xs font-semibold text-slate-100 shadow-lg backdrop-blur-md transition hover:border-sky-500/70 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Maximize2 className="h-3.5 w-3.5 text-sky-400" />
            {regions.length > 1 ? "Next Region" : "Fit to Road Data"}
          </button>

          {regions.length > 1 && activeRegion && (
            <button
              type="button"
              onClick={() => fitToRegion((activeRegionIdx + 1) % regions.length)}
              title="Click to jump between geographic regions"
              className="flex items-center gap-1.5 rounded-lg border border-sky-500/70 bg-slate-900/95 px-2.5 py-1.5 text-[11px] font-semibold text-sky-300 shadow-lg backdrop-blur-md transition hover:bg-slate-800"
            >
              <Globe2 className="h-3.5 w-3.5 text-sky-400" />
              Region {activeRegionIdx + 1}/{regions.length} · {activeRegion.label} ({activeRegion.count})
            </button>
          )}
        </div>

        {/* Smooth Continuous Gradient Legend */}
        <div className="w-60 rounded-xl border border-slate-700/80 bg-slate-900/92 px-3 py-2 text-[10px] text-slate-300 shadow-lg backdrop-blur-md">
          <div
            className="h-2.5 w-full rounded-full"
            style={{
              background:
                "linear-gradient(90deg, #dc2626 0%, #f97316 40%, #eab308 65%, #22c55e 85%, #22c55e 100%)",
            }}
          />
          <div className="mt-1 flex items-center justify-between font-semibold text-slate-300">
            <span>0 Poor</span>
            <span>50 Fair</span>
            <span>100 Smooth</span>
          </div>
        </div>
      </div>

      {/* Hover Tooltip */}
      {hoverInfo && (
        <div
          className="pointer-events-none absolute z-20 w-[250px] rounded-xl border border-slate-700 bg-slate-950/96 p-3 text-xs text-slate-100 shadow-2xl backdrop-blur-md"
          style={{
            left: Math.min(
              hoverInfo.x + 14,
              (containerRef.current?.clientWidth || 800) - 270
            ),
            top: Math.max(hoverInfo.y - 16, 12),
          }}
        >
          {hoverInfo.type === "segment" ? (
            <>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-base font-extrabold text-white tabular-nums">
                  {Number(hoverInfo.props.health_score ?? 0).toFixed(1)}
                  <span className="text-[11px] font-normal text-slate-400">
                    {" "}
                    / 100
                  </span>
                </span>
                <span
                  className={`truncate rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    STATUS_TAG_CLASSES[hoverInfo.props.status_tag] ||
                    "border-slate-600 bg-slate-800 text-slate-200"
                  }`}
                >
                  {hoverInfo.props.status_tag || "Monitoring"}
                </span>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-1.5 py-1">
                <MiniHealthSparkline
                  timeline={parseTimelineProperty(hoverInfo.props.score_timeline)}
                  statusTag={hoverInfo.props.status_tag}
                  score={hoverInfo.props.health_score}
                  width={210}
                  height={64}
                />
              </div>

              {hoverInfo.props.plain_english ? (
                <p className="mt-2 text-[11px] leading-snug text-slate-300">
                  {hoverInfo.props.plain_english}
                </p>
              ) : null}

              <div className="mt-1.5 text-[10px] font-medium text-sky-400">
                Click road for full details
              </div>
            </>
          ) : (
            <>
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="font-semibold text-white">Defect Hotspot</span>
                {String(hoverInfo.props.is_recurring) === "true" && (
                  <span className="rounded-full border border-red-500/50 bg-red-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-red-300">
                    Recurring
                  </span>
                )}
              </div>
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Condition</span>
                <span className="font-semibold text-slate-200">
                  {hoverInfo.props.condition}
                </span>
              </div>
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Occurrences</span>
                <span className="font-semibold text-amber-300">
                  {hoverInfo.props.occurrence_count ?? 1}
                </span>
              </div>
              <div className="mt-1 text-[10px] text-slate-400">
                {hoverInfo.props.cluster_pattern}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
