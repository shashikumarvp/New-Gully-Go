import { useCallback, useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import ControlPanel from "./components/ControlPanel";
import NavOverlay, { type NavState } from "./components/NavOverlay";
import LeafletFallback from "./components/LeafletFallback";
import { installInlineWorker } from "./lib/mapSetup";
import type { Place } from "./lib/photon";
import { computeFiveRoutes, computeSingleRoute, type Maneuver, type Route, type RouteKind, type VehicleMode } from "./lib/valhalla";
import { enrichRouteWithTraffic, getTomTomKey, lookAhead, ratioColor, riderSpeedFactor } from "./lib/traffic";
import { fetchTomTomRoutes, routeMatch, type TTRoute } from "./lib/tomtom";
import { BLR_CENTER, bearing, haversine, lerpAngle, lerpLngLat, pointAlong, snapToLine, type LngLat } from "./lib/geo";
import { bikePuckMarkup } from "./lib/puck";
import { setVoiceEnabled, speak, startVoiceSession, stopVoiceSession } from "./lib/voice";

// Must run before the first Map is constructed (see lib/mapSetup.ts).
installInlineWorker();

const NIGHT_URL = "https://tiles.openfreemap.org/styles/dark";
const DAY_URL = "https://tiles.openfreemap.org/styles/liberty";
export type MapTheme = "night" | "day";
const THEME_KEY = "gullygo.mapTheme";

/** Independent raster providers keep guidance usable if the vector tile server is down. */
function rasterStyle(id: string, tiles: string, attribution: string): maplibregl.StyleSpecification {
  return {
    version: 8,
    sources: { [id]: { type: "raster", tiles: [tiles], tileSize: 256, maxzoom: 19, attribution } },
    layers: [{ id: `${id}-map`, type: "raster", source: id }],
  };
}

// Each theme: [preferred vector style, keyless raster fallback]. The same
// provider order (openmaptiles vector → OSM raster) is used by the tile watchdog.
const THEMES: Record<MapTheme, (string | maplibregl.StyleSpecification)[]> = {
  night: [NIGHT_URL, rasterStyle("osm", "https://tile.openstreetmap.org/{z}/{x}/{y}.png", "© OpenStreetMap contributors")],
  day: [DAY_URL, rasterStyle("osm", "https://tile.openstreetmap.org/{z}/{x}/{y}.png", "© OpenStreetMap contributors")],
};
const BASEMAP_SOURCE_IDS = ["openmaptiles", "osm"];

function initialTheme(): MapTheme {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "day" || saved === "night") return saved;
  } catch {
    /* ignore */
  }
  // Default to the device's color scheme; night is the flagship default.
  try {
    return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "day" : "night";
  } catch {
    return "night";
  }
}

type Mode = "plan" | "nav";
type MapStatus = "loading" | "ok" | "fallback" | "unavailable" | "error";

interface Fix {
  coord: LngLat;
  heading: number | null;
  speed: number | null; // m/s
  ts: number;
}

const SIM_SPEEDUP = 4;
const NO_PADDING = { top: 0, bottom: 0, left: 0, right: 0 };

/** A fix is usable for guidance only if it is actually in the Bengaluru region. */
const gpsUsable = (f: Fix | null): f is Fix => !!f && haversine(f.coord, BLR_CENTER) < 70_000;

/* ---------- marker DOM factories (4 strictly separate markers) ---------- */
function makeGpsDot() {
  const el = document.createElement("div");
  el.className = "gps-dot";
  el.innerHTML = `<span class="gps-pulse"></span><span class="gps-core"></span>`;
  return el;
}
function makePin(color: string, label: string) {
  const el = document.createElement("div");
  el.className = "pin";
  el.style.setProperty("--pin", color);
  el.innerHTML = `<div class="pin-head">${label}</div><div class="pin-tail"></div>`;
  return el;
}
function makePuck() {
  const el = document.createElement("div");
  el.className = "puck";
  el.innerHTML = bikePuckMarkup(76);
  return el;
}

/* ---------- route layers (re-installed whenever a style loads) ---------- */
function installRouteLayers(map: maplibregl.Map, night: boolean) {
  if (map.getSource("alt-routes")) return;
  // The dark theme's roads are nearly black — lift street and park contrast so
  // narrow Bengaluru lanes stay legible in pitched follow view. The day (liberty)
  // theme already has legible light roads, so we leave it untouched.
  if (night) {
    const streetPalette: Record<string, string> = {
      highway_path: "#26394c",
      highway_minor: "#2a3d50",
      highway_major_inner: "#36536e",
      highway_major_subtle: "#36536e",
      highway_major_casing: "#192b41",
      highway_motorway_inner: "#447095",
      highway_motorway_casing: "#1d344e",
      landuse_park: "#173b30",
    };
    for (const [id, color] of Object.entries(streetPalette)) {
      const layer = map.getLayer(id);
      if (layer) map.setPaintProperty(id, layer.type === "fill" ? "fill-color" : "line-color", color);
    }
  }
  map.addSource("alt-routes", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addSource("active-route", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  const round = { "line-cap": "round", "line-join": "round" } as const;
  map.addLayer({ id: "alt-casing", type: "line", source: "alt-routes", layout: round, paint: { "line-color": "#0b1220", "line-width": 7, "line-opacity": 0.45 } });
  map.addLayer({ id: "alt-line", type: "line", source: "alt-routes", layout: round, paint: { "line-color": ["get", "color"], "line-width": 4, "line-opacity": 0.8 } });
  map.addLayer({ id: "active-casing", type: "line", source: "active-route", layout: round, paint: { "line-color": ["get", "casing"], "line-width": 12.5 } });
  map.addLayer({ id: "active-line", type: "line", source: "active-route", layout: round, paint: { "line-color": ["get", "color"], "line-width": 6.5 } });
}

/**
 * Alternatives are drawn in their profile colour. The selected route keeps its profile colour as the
 * outline (so you can tell which of the 5 it is) and shows live traffic colours in its core.
 */
function drawRoutes(map: maplibregl.Map | null, alt: Route[], active: Route | null, casing: string, navigating = false) {
  if (!map) return;
  const altSrc = map.getSource("alt-routes") as maplibregl.GeoJSONSource | undefined;
  const actSrc = map.getSource("active-route") as maplibregl.GeoJSONSource | undefined;
  if (!altSrc || !actSrc) return;
  altSrc.setData({
    type: "FeatureCollection",
    features: alt.map((r) => ({
      type: "Feature",
      properties: { id: r.id, color: r.profile.color },
      geometry: { type: "LineString", coordinates: r.coords },
    })),
  });
  actSrc.setData({
    type: "FeatureCollection",
    features: active
      ? active.segments.map((s) => ({
          type: "Feature",
          properties: { color: navigating ? "#1687ff" : ratioColor(s.ratio), casing: navigating ? ratioColor(s.ratio) : casing },
          geometry: { type: "LineString", coordinates: s.coords },
        }))
      : [],
  });
}

/** Traffic-adjusted time (s) from `along` metres to the end of the route. */
function remainingTimeFor(route: Route, along: number) {
  const n = route.segments.length;
  const step = route.distance / n;
  const base = route.distance / Math.max(1, route.duration);
  let t = 0;
  for (let i = 0; i < n; i++) {
    const len = Math.max(0, (i + 1) * step - Math.max(i * step, along));
    if (len > 0) t += len / (base * (route.segments[i].live ? riderSpeedFactor(route.segments[i].ratio) : 1));
  }
  return t;
}

const BLANK_NAV: NavState = {
  nextIdx: 0,
  nextType: 8,
  nextInstruction: "",
  nextRoad: "",
  distToTurn: 0,
  remainingDist: 0,
  remainingTime: 0,
  speedKmh: 0,
  following: true,
  rerouting: false,
  notice: null,
  trafficAhead: null,
  gpsOk: false,
  demo: false,
};

function maneuverRoad(m: Maneuver): string {
  return m.street_names?.[0] || m.instruction.match(/(?:onto|on to|toward|towards) (.+?)(?:\.|$)/i)?.[1] || "";
}

/** Guidance state derived purely from the route, so the banner is populated the instant navigation starts. */
function initialNav(route: Route, gpsOk: boolean): NavState {
  const idx = Math.min(1, route.maneuvers.length - 1);
  const m = route.maneuvers[idx];
  return {
    ...BLANK_NAV,
    nextIdx: idx,
    nextType: m.type,
    nextInstruction: m.instruction,
    nextRoad: maneuverRoad(m),
    distToTurn: route.cum[m.begin_shape_index] ?? 0,
    remainingDist: route.distance,
    remainingTime: remainingTimeFor(route, 0),
    gpsOk,
  };
}

export default function App() {
  const mapRef = useRef<maplibregl.Map | null>(null);
  const mapEl = useRef<HTMLDivElement>(null);
  const gpsMarker = useRef<maplibregl.Marker | null>(null);
  const startMarker = useRef<maplibregl.Marker | null>(null);
  const destMarker = useRef<maplibregl.Marker | null>(null);
  const puckMarker = useRef<maplibregl.Marker | null>(null);
  const retryStyle = useRef<() => void>(() => {});
  const [mapReady, setMapReady] = useState(false);
  const [mapStatus, setMapStatus] = useState<MapStatus>("loading");
  const [mapTheme, setMapTheme] = useState<MapTheme>(() => initialTheme());
  const themeRef = useRef<MapTheme>(mapTheme);
  useEffect(() => {
    themeRef.current = mapTheme;
    try {
      localStorage.setItem(THEME_KEY, mapTheme);
    } catch {
      /* ignore */
    }
  }, [mapTheme]);
  const applyThemeRef = useRef<(t: MapTheme) => void>(() => {});

  const [mode, setMode] = useState<Mode>("plan");
  const [startText, setStartText] = useState("");
  const [destText, setDestText] = useState("");
  const [start, setStart] = useState<LngLat | null>(null);
  const [dest, setDest] = useState<LngLat | null>(null);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [navRoute, setNavRoute] = useState<Route | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view3d, setView3d] = useState(false);
  const [trafficLive, setTrafficLive] = useState(false);
  const [voiceOn, setVoiceOn] = useState(true);
  const [paused, setPaused] = useState(false);
  const [gpsFix, setGpsFix] = useState<Fix | null>(null);
  const [locatingStart, setLocatingStart] = useState(false);
  const [nav, setNav] = useState<NavState>(BLANK_NAV);
  const [bikePosition, setBikePosition] = useState<{ coord: LngLat; heading: number } | null>(null);
  const [updateReady, setUpdateReady] = useState(false);
  const [vehicle, setVehicle] = useState<VehicleMode>(() => {
    try {
      return localStorage.getItem("gullygo.vehicle") === "bike" ? "bike" : "motorcycle";
    } catch {
      return "motorcycle";
    }
  });
  const vehicleRef = useRef<VehicleMode>(vehicle);
  useEffect(() => {
    vehicleRef.current = vehicle;
    try {
      localStorage.setItem("gullygo.vehicle", vehicle);
    } catch {
      /* ignore */
    }
  }, [vehicle]);

  /* ---------- refs for the 60fps engine (no React re-render per frame) ---------- */
  const modeRef = useRef<Mode>("plan");
  const pausedRef = useRef(false);
  const activeRouteRef = useRef<Route | null>(null);
  const routesRef = useRef<Route[]>([]);
  const drawState = useRef<{ alt: Route[]; active: Route | null; casing: string; navigating: boolean }>({ alt: [], active: null, casing: "#ffffff", navigating: false });
  const destRef = useRef<LngLat | null>(null);
  const view3dRef = useRef(false);
  const gpsFixRef = useRef<Fix | null>(null);
  const targetFix = useRef<Fix | null>(null);
  const shown = useRef<{ coord: LngLat; heading: number } | null>(null);
  const followRef = useRef(true);
  // Zoom the rider explicitly chose (pinch/wheel) — the follow camera adopts it
  // instead of snapping back to the default. Null = use the default follow zoom.
  const userZoom = useRef<number | null>(null);
  const userZooming = useRef(false);
  // Until this timestamp the follow camera eases (glides) instead of jumping,
  // so entering navigation or tapping Recenter never teleports the view.
  const softFollowUntil = useRef(0);
  const segHint = useRef(0);
  const offRouteCount = useRef(0);
  const rerouting = useRef(false);
  const lastRerouteAt = useRef(0);
  const announced = useRef<Record<string, boolean>>({});
  const lastUiPush = useRef(0);
  const simTimer = useRef<number | null>(null);
  const watchId = useRef<number | null>(null);
  const arrived = useRef(false);
  const arriveTimer = useRef<number | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const routeReq = useRef(0);
  const wakeLock = useRef<WakeLockSentinel | null>(null);
  const api = useRef<{ reroute: (from: LngLat, kind: RouteKind, msg: string) => void; exitNav: () => void }>({
    reroute: () => {},
    exitNav: () => {},
  });

  useEffect(() => {
    destRef.current = dest;
  }, [dest]);
  useEffect(() => {
    view3dRef.current = view3d;
  }, [view3d]);

  /* ---------- hash/state routing (#/plan, #/nav) ---------- */
  useEffect(() => {
    modeRef.current = mode;
    try {
      const h = mode === "nav" ? "#/nav" : "#/plan";
      if (location.hash !== h) location.hash = h;
    } catch {
      /* sandboxed contexts may block navigation — routing still works from state */
    }
  }, [mode]);
  useEffect(() => {
    const onHash = () => {
      if (location.hash === "#/plan" && modeRef.current === "nav") api.current.exitNav();
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // A newly activated service worker cannot replace the JS already running in
  // an installed PWA. Offer a safe reload while planning, never mid-ride.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    let hadController = !!navigator.serviceWorker.controller;
    const onControllerChange = () => {
      if (hadController) setUpdateReady(true);
      hadController = true;
    };
    const checkForUpdate = () => {
      navigator.serviceWorker.getRegistration("./").then((reg) => reg?.update()).catch(() => {});
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    document.addEventListener("visibilitychange", checkForUpdate);
    return () => {
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
      document.removeEventListener("visibilitychange", checkForUpdate);
    };
  }, []);

  /* ---------- map init ---------- */
  useEffect(() => {
    if (!mapEl.current || mapRef.current) return;
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: mapEl.current,
        style: THEMES[themeRef.current][0],
        center: BLR_CENTER,
        zoom: 12,
        pitch: 0,
        bearing: 0,
        attributionControl: false,
        maxPitch: 70,
      });
    } catch (err) {
      console.error("[GullyGo] map could not start", err);
      setMapStatus("error");
      return;
    }
    mapRef.current = map;
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
    map.touchZoomRotate.enableRotation();

    // A style can load successfully even when *all its tiles* fail. Only a real
    // basemap tile ends the watchdog. Route GeoJSON tiles must not count here.
    const st = {
      provider: 0,
      tileReady: false,
      errors: 0,
      lastTileAt: 0,
      timer: 0,
      disposed: false,
      baseMaps: THEMES[themeRef.current],
    };
    const armWatchdog = () => {
      window.clearTimeout(st.timer);
      st.timer = window.setTimeout(() => {
        if (!st.tileReady) nextProvider();
      }, 10000);
    };
    const nextProvider = (force = false) => {
      if ((st.tileReady && !force) || st.disposed) return;
      window.clearTimeout(st.timer);
      st.provider++;
      st.tileReady = false;
      st.errors = 0;
      if (st.provider >= st.baseMaps.length) {
        setMapStatus("unavailable");
        return;
      }
      setMapStatus("loading");
      armWatchdog();
      map.setStyle(st.baseMaps[st.provider]);
    };
    armWatchdog();
    const resetProvider = () => {
      window.clearTimeout(st.timer);
      st.provider = 0;
      st.tileReady = false;
      st.errors = 0;
      st.lastTileAt = 0;
      setMapStatus("loading");
      armWatchdog();
    };
    retryStyle.current = () => {
      resetProvider();
      map.setStyle(st.baseMaps[0]);
    };
    // Day/night switch: swap the whole base-map chain for the theme and reload.
    applyThemeRef.current = (t) => {
      if (st.disposed || t === themeRef.current) return;
      themeRef.current = t;
      st.baseMaps = THEMES[t];
      resetProvider();
      map.setStyle(t === "night" ? NIGHT_URL : DAY_URL);
      setMapTheme(t);
    };

    map.on("style.load", () => {
      installRouteLayers(map, themeRef.current === "night");
      drawRoutes(map, drawState.current.alt, drawState.current.active, drawState.current.casing, drawState.current.navigating);
      setMapReady(true);
    });
    map.on("sourcedata", (e: maplibregl.MapSourceDataEvent) => {
      // MapLibre v6 tile-completion events carry `tile` and `coord`, but no
      // sourceDataType. `content` alone is only source metadata, not a tile.
      if (e.sourceId !== BASEMAP_SOURCE_IDS[st.provider] || !e.tile || !e.coord) return;
      st.tileReady = true;
      st.errors = 0;
      st.lastTileAt = Date.now();
      window.clearTimeout(st.timer);
      setMapStatus(st.provider === 0 ? "ok" : "fallback");
    });
    map.on("error", (e: { error?: { message?: string } }) => {
      console.warn("[GullyGo] map error:", e?.error?.message ?? e);
      // Abort/cancel errors from a camera move are expected; repeated real
      // tile/style failures are not. The watchdog covers silent failures.
      const msg = e?.error?.message ?? "";
      if (/aborted|cancelled|canceled/i.test(msg)) return;
      st.errors++;
      if (!st.tileReady && st.errors >= 4) nextProvider();
      // A previously healthy map can lose connectivity while riding into
      // uncached tiles. Don't mistake one missing glyph for a tile outage.
      else if (st.tileReady && st.errors >= 8 && Date.now() - st.lastTileAt > 8000) nextProvider(true);
    });

    // The basemap style references a few icons its sprite sheet does not ship; give them a blank
    // placeholder so they are skipped quietly instead of flooding the console.
    map.setMissingStyleImageResolver((id: string) => {
      if (!map.hasImage(id)) map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
    });

    map.on("click", "alt-line", (e: maplibregl.MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] }) => {
      const id = e.features?.[0]?.properties?.id;
      if (id) setActiveId(String(id));
    });
    map.on("mouseenter", "alt-line", () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", "alt-line", () => (map.getCanvas().style.cursor = ""));

    // Any user-initiated pan/rotate during navigation releases the follow camera.
    // The map is then left entirely in the user's hands (no snapping, no
    // forced bearing) until they tap Recenter.
    map.on("movestart", (e: { originalEvent?: unknown }) => {
      if (e.originalEvent && modeRef.current === "nav" && followRef.current) {
        followRef.current = false;
        setNav((n) => ({ ...n, following: false }));
      }
    });

    // User zoom (pinch / wheel) is honoured while following: we adopt the user's
    // zoom level instead of fighting it back to the default every frame.
    map.on("zoomstart", (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) {
        userZooming.current = true;
        userZoom.current = map.getZoom();
      }
    });
    map.on("zoom", () => {
      if (userZooming.current) userZoom.current = map.getZoom();
    });
    map.on("zoomend", () => {
      userZooming.current = false;
    });

    // Minimal diagnostic hook (used by automated tests; harmless in production).
    try {
      (window as unknown as Record<string, unknown>).__gullygoMap = map;
      (window as unknown as Record<string, unknown>).__gullygoNavState = () => ({
        userZoom: userZoom.current,
        userZooming: userZooming.current,
        following: followRef.current,
        softActive: softFollowUntil.current > performance.now(),
      });
    } catch {
      /* non-browser context */
    }

    const onResize = () => map.resize();
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);

    return () => {
      st.disposed = true;
      window.clearTimeout(st.timer);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
      gpsMarker.current = startMarker.current = destMarker.current = puckMarker.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  /* ---------- GPS (hardware dot is always separate from the nav puck) ---------- */
  const ingestFix = useCallback((f: Fix) => {
    const prev = targetFix.current;
    let heading = f.heading;
    if (heading == null) {
      heading = prev && haversine(prev.coord, f.coord) > 2 ? bearing(prev.coord, f.coord) : (prev?.heading ?? null);
    }
    targetFix.current = { ...f, heading };
  }, []);

  const handlePosition = useCallback(
    (pos: GeolocationPosition) => {
      const coord: LngLat = [pos.coords.longitude, pos.coords.latitude];
      const prev = gpsFixRef.current;
      const now = Date.now();
      let speed = pos.coords.speed != null && !Number.isNaN(pos.coords.speed) && pos.coords.speed >= 0 ? pos.coords.speed : null;
      if (speed == null && prev) {
        const dt = (now - prev.ts) / 1000;
        if (dt > 0.5 && dt < 10) speed = haversine(prev.coord, coord) / dt;
      }
      // Compass course is only trustworthy while actually moving.
      const heading = pos.coords.heading != null && !Number.isNaN(pos.coords.heading) && (speed ?? 0) > 0.8 ? pos.coords.heading : null;
      const f: Fix = { coord, heading, speed, ts: now };
      gpsFixRef.current = f;
      setGpsFix(f);
      if (modeRef.current === "nav" && simTimer.current == null && gpsUsable(f)) ingestFix(f);
    },
    [ingestFix]
  );

  const startWatch = useCallback(() => {
    if (!("geolocation" in navigator) || watchId.current != null) return;
    try {
      watchId.current = navigator.geolocation.watchPosition(
        handlePosition,
        (err) => {
          if (err.code === 1 && watchId.current != null) {
            navigator.geolocation.clearWatch(watchId.current);
            watchId.current = null;
          }
        },
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 }
      );
    } catch {
      /* geolocation blocked by permissions policy */
    }
  }, [handlePosition]);

  // Only auto-start the GPS watch if permission was already granted; otherwise wait for a tap
  // (Locate Me / Start Navigation) so the app opens clean with no permission prompt.
  useEffect(() => {
    let cancelled = false;
    try {
      navigator.permissions
        ?.query({ name: "geolocation" })
        .then((p) => {
          if (!cancelled && p.state === "granted") startWatch();
        })
        .catch(() => {});
    } catch {
      /* Permissions API unavailable */
    }
    return () => {
      cancelled = true;
      if (watchId.current != null) {
        navigator.geolocation.clearWatch(watchId.current);
        watchId.current = null;
      }
    };
  }, [startWatch]);

  // (1) Live hardware GPS dot
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !gpsFix) return;
    if (!gpsMarker.current) gpsMarker.current = new maplibregl.Marker({ element: makeGpsDot(), pitchAlignment: "map" }).setLngLat(gpsFix.coord).addTo(map);
    else gpsMarker.current.setLngLat(gpsFix.coord);
  }, [gpsFix, mapReady]);

  // (2) Start pin
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (start) {
      if (!startMarker.current) startMarker.current = new maplibregl.Marker({ element: makePin("#38bdf8", "A"), anchor: "bottom" }).setLngLat(start).addTo(map);
      else startMarker.current.setLngLat(start);
    } else {
      startMarker.current?.remove();
      startMarker.current = null;
    }
  }, [start, mapReady]);

  // (3) Destination pin
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (dest) {
      if (!destMarker.current) destMarker.current = new maplibregl.Marker({ element: makePin("#f43f5e", "B"), anchor: "bottom" }).setLngLat(dest).addTo(map);
      else destMarker.current.setLngLat(dest);
    } else {
      destMarker.current?.remove();
      destMarker.current = null;
    }
  }, [dest, mapReady]);

  /* ---------- routing ---------- */
  const computeRoutes = useCallback(async (from: LngLat, to: LngLat) => {
    const req = ++routeReq.current;
    const mode = vehicleRef.current;
    setLoading(true);
    setError(null);
    try {
      // Valhalla provides geometry + turn-by-turn; TomTom Routing (live traffic)
      // supplies authoritative ETAs, delay and the avoid-motorways gully shortcut.
      const [base, ttFastest, ttGully] = await Promise.all([
        computeFiveRoutes(from, to, mode),
        fetchTomTomRoutes(from, to, { routeType: "fastest", maxAlternatives: 4, mode }),
        fetchTomTomRoutes(from, to, { routeType: "shortest", avoid: "motorways", mode }),
      ]);
      const key = getTomTomKey();
      let enriched = await Promise.all(base.map((r) => enrichRouteWithTraffic(r, key)));
      if (req !== routeReq.current) return;

      // Adopt TomTom's live traffic numbers where a route's geometry genuinely
      // matches a TomTom result (overlap ≥ 70%); keep Valhalla's otherwise.
      const bestTT = (vc: LngLat[], pool: TTRoute[]) => {
        let best: TTRoute | null = null;
        let bs = 0;
        for (const tt of pool) {
          const s = routeMatch(vc, tt.coords, 45);
          if (s > bs) {
            bs = s;
            best = tt;
          }
        }
        return bs >= 0.7 ? best : null;
      };
      enriched = enriched.map((r) => {
        const pool = r.kind === "gully" || r.kind === "lowtraffic" ? ttGully : ttFastest;
        const tt = bestTT(r.coords, pool.length ? pool : [...ttFastest, ...ttGully]);
        // Adopt TomTom's live numbers only when they're a sane match for this
        // geometry (0.5×–2× Valhalla's own traffic-adjusted time); otherwise a
        // near-geometry could carry a wildly different ETA. Valhalla's ETA is
        // always consistent with the geometry we actually navigate.
        if (tt && tt.travelTime > 0 && tt.travelTime >= r.trafficDuration * 0.5 && tt.travelTime <= r.trafficDuration * 2) {
          return { ...r, distance: tt.distance, trafficDuration: tt.travelTime, trafficDelay: tt.trafficDelay, trafficLive: true };
        }
        return r;
      });

      // Deduplicate near-identical geometries (>85% coordinate match).
      const deduped: Route[] = [];
      for (const r of enriched) {
        const dup = deduped.find((d) => routeMatch(r.coords, d.coords, 40) > 0.85);
        deduped.push(dup ? { ...r, sameAs: dup.profile.label } : r);
      }
      enriched = deduped;

      setRoutes(enriched);
      setTrafficLive(enriched.some((r) => r.trafficLive));
      setActiveId([...enriched].sort((a, b) => a.trafficDuration - b.trafficDuration)[0].id);
    } catch (e) {
      if (req !== routeReq.current) return;
      setError((e as Error).message || "Routing failed — please try again.");
      setRoutes([]);
      setActiveId(null);
    } finally {
      if (req === routeReq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (start && dest) computeRoutes(start, dest);
    else {
      routeReq.current++;
      setRoutes([]);
      setActiveId(null);
      setLoading(false);
    }
    // Re-compute the 5 routes whenever the vehicle mode (motorcycle/bicycle) changes.
  }, [start, dest, computeRoutes, vehicle]);

  const fitToRoutes = useCallback((list: Route[]) => {
    const map = mapRef.current;
    if (!map || !list.length) return;
    const b = new maplibregl.LngLatBounds();
    list.forEach((r) => r.coords.forEach((c) => b.extend(c)));
    const mobile = window.innerWidth < 768;
    const panelH = document.getElementById("plan-panel")?.offsetHeight ?? 320;
    map.setPadding(NO_PADDING);
    map.fitBounds(b, {
      padding: mobile
        ? { top: 84, bottom: Math.min(window.innerHeight * 0.72, panelH + 24), left: 36, right: 76 } // right: clear of the map buttons
        : { top: 70, bottom: 70, left: 430, right: 80 },
      pitch: view3dRef.current ? 50 : 0,
      bearing: 0,
      duration: 800,
      maxZoom: 16.5,
    });
  }, []);

  useEffect(() => {
    routesRef.current = routes;
    if (!routes.length || modeRef.current !== "plan") return;
    const id = window.setTimeout(() => fitToRoutes(routes), 90);
    return () => window.clearTimeout(id);
  }, [routes, fitToRoutes]);

  // Draw: all 5 alternatives while planning, only the ridden route while navigating.
  useEffect(() => {
    const selected = routes.find((r) => r.id === activeId) ?? null;
    const active = mode === "nav" ? navRoute : selected;
    activeRouteRef.current = active;
    const casing = mode === "nav" || !active ? "#ffffff" : active.profile.color;
    drawState.current = { alt: mode === "nav" ? [] : routes.filter((r) => r.id !== activeId), active, casing, navigating: mode === "nav" };
    drawRoutes(mapRef.current, drawState.current.alt, active, casing, mode === "nav");
  }, [routes, activeId, navRoute, mode, mapReady]);

  /* ---------- helpers ---------- */
  const flash = useCallback((msg: string, ms = 5000) => {
    setNav((n) => ({ ...n, notice: msg }));
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNav((n) => ({ ...n, notice: null })), ms);
  }, []);

  const locateMe = () => {
    if (!("geolocation" in navigator)) return setError("Location is not available in this browser.");
    startWatch();
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        handlePosition(pos);
        setError(null);
        mapRef.current?.flyTo({ center: [pos.coords.longitude, pos.coords.latitude], zoom: 16, duration: 1200 });
      },
      () => setError("Couldn't get your location. Allow location access for this site and try again."),
      { enableHighAccuracy: true, timeout: 12000 }
    );
  };

  const useGpsAsStart = () => {
    const usePosition = (coord: LngLat) => {
      setLocatingStart(false);
      setError(null);
      setStart(coord);
      setStartText("My location");
    };
    const fix = gpsFixRef.current;
    if (fix && gpsUsable(fix) && Date.now() - fix.ts < 60_000) {
      usePosition(fix.coord);
      return;
    }
    if (!("geolocation" in navigator)) {
      setError("Location is unavailable. Search for a starting place instead.");
      return;
    }
    setLocatingStart(true);
    startWatch();
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        handlePosition(pos);
        usePosition([pos.coords.longitude, pos.coords.latitude]);
      },
      () => {
        setLocatingStart(false);
        setError("Location access is blocked. Allow it in Safari settings, or search for a start.");
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    );
  };

  const acquireWakeLock = async () => {
    try {
      if ("wakeLock" in navigator) wakeLock.current = await navigator.wakeLock.request("screen");
    } catch {
      /* unsupported or denied — voice guidance still works with the screen off */
    }
  };
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "visible" && modeRef.current === "nav") acquireWakeLock();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  const applyNavRoute = useCallback((r: Route) => {
    segHint.current = 0;
    announced.current = {};
    offRouteCount.current = 0;
    activeRouteRef.current = r;
    setNavRoute(r);
  }, []);

  /* ---------- rerouting ---------- */
  const reroute = async (from: LngLat, kind: RouteKind, msg: string) => {
    const to = destRef.current;
    if (!to || rerouting.current) return;
    rerouting.current = true;
    lastRerouteAt.current = performance.now();
    setNav((n) => ({ ...n, rerouting: true }));
    try {
      const r = await computeSingleRoute(from, to, kind, vehicleRef.current);
      const e = await enrichRouteWithTraffic(r, getTomTomKey());
      if (modeRef.current !== "nav") return;
      applyNavRoute(e);
      flash(msg);
      speak("Route updated.");
    } catch {
      flash("Couldn't recalculate — staying on the current route");
    } finally {
      rerouting.current = false;
      lastRerouteAt.current = performance.now();
      setNav((n) => ({ ...n, rerouting: false }));
    }
  };

  /* ---------- 60fps engine: puck + follow camera + guidance ---------- */
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const map = mapRef.current;
      const route = activeRouteRef.current;
      if (modeRef.current !== "nav" || !route || route.coords.length < 2) return;
      if (pausedRef.current) {
        // A paused ride freezes location/guidance, not the course-up rule.
        if (map && shown.current && Math.abs(((map.getBearing() - shown.current.heading + 540) % 360) - 180) > 0.35) {
          map.setBearing(shown.current.heading);
        }
        return;
      }

      // Until a real (or demo) fix arrives, hold the rider at the route start so
      // the banner, puck and camera are all live from the first frame.
      const t = targetFix.current;
      const raw = t ? t.coord : route.coords[0];
      const snap = snapToLine(raw, route.coords, route.cum, segHint.current);
      segHint.current = snap.segIndex;

      // Dead reckoning: GPS fixes arrive at ~1 Hz (or slower under cover). Between
      // fixes, advance the rider along the route by speed × elapsed so the puck
      // and guidance stay fluid instead of stuttering on each new fix.
      const fixAge = t ? (performance.now() - t.ts) / 1000 : 0;
      const drSpeed = t?.speed ?? 0;
      let drAlong = snap.along;
      if (snap.distance < 30 && fixAge > 0.8 && drSpeed > 1) {
        drAlong = Math.min(route.distance, drAlong + drSpeed * Math.min(fixAge, 3));
      }
      const snappedAtAlong = pointAlong(route.coords, route.cum, drAlong);

      let targetCoord = raw;
      let targetHeading = t?.heading ?? shown.current?.heading ?? 0;
      const devHeading = t?.heading ?? null;
      let routeTangent: number | null = null;
      if (snap.distance < 30) {
        targetCoord = snappedAtAlong.point;
        const ahead = pointAlong(route.coords, route.cum, Math.min(route.distance, drAlong + 18)).point;
        if (haversine(snappedAtAlong.point, ahead) > 2) routeTangent = bearing(snappedAtAlong.point, ahead);
      }
      // GPS heading is preferred while it is available and the rider is moving.
      // Fall back to the forward route direction when heading is unavailable,
      // the rider is stationary, or a stale compass points ~backward so the
      // route always stays in front of the rider, never behind.
      const contradictsRoute =
        routeTangent != null && devHeading != null && Math.abs(((devHeading - routeTangent + 540) % 360) - 180) > 150;
      if (routeTangent != null && (devHeading == null || (t?.speed ?? 0) < 1.4 || contradictsRoute)) {
        targetHeading = routeTangent;
      }

      // Exponential smoothing toward the target (frame-rate independent).
      if (!shown.current || haversine(shown.current.coord, targetCoord) > 400) {
        shown.current = { coord: targetCoord, heading: targetHeading };
      } else {
        shown.current = {
          coord: lerpLngLat(shown.current.coord, targetCoord, 1 - Math.exp(-dt * 6)),
          heading: lerpAngle(shown.current.heading, targetHeading, 1 - Math.exp(-dt * 4)),
        };
      }

      // (4) Navigation bike puck — its own marker, never the GPS dot.
      if (map) {
        if (!puckMarker.current) {
          puckMarker.current = new maplibregl.Marker({ element: makePuck(), rotationAlignment: "map", pitchAlignment: "map" })
            .setLngLat(shown.current.coord)
            .addTo(map);
        }
        puckMarker.current.setLngLat(shown.current.coord).setRotation(shown.current.heading);
      }

      // Pitched 3D follow camera, keeping the rider anchored low-centre so the
      // road ahead is always in front. The anchor band adapts to portrait and
      // landscape because the banner/telemetry heights change.
      if (map && followRef.current) {
        const ch = map.getContainer().clientHeight;
        const cw = map.getContainer().clientWidth;
        const landscape = cw > ch;
        const topPad = Math.round(ch * (landscape ? 0.46 : 0.35));
        // Adopt the zoom the rider chose (pinch/wheel) — never snap it back.
        const defaultZoom = landscape ? 16.6 : 17.1;
        const zoom = Math.max(15.4, Math.min(18.9, userZoom.current ?? defaultZoom));
        const pose = {
          center: shown.current.coord,
          bearing: shown.current.heading,
          pitch: landscape ? 50 : 55,
          zoom,
          padding: { top: topPad, bottom: 0, left: 0, right: 0 },
        };
        if (now < softFollowUntil.current) {
          // Gliding window (nav start / recenter): ease every frame so the view
          // arrives smoothly instead of teleporting.
          map.easeTo({ ...pose, duration: 420 });
        } else {
          map.jumpTo(pose);
        }
      }
      // While the rider has the map (pan/rotate/zoom), we never touch the camera:
      // no snapping back, no fighting their rotation. Recenter restores course-up.

      // Guidance + telemetry (throttled to 5 Hz).
      if (now - lastUiPush.current < 200) return;
      lastUiPush.current = now;
      setBikePosition({ ...shown.current });

      const along = snap.along;
      const remainingDist = Math.max(0, route.distance - along);
      let idx = route.maneuvers.findIndex((m, i) => i > 0 && route.cum[m.begin_shape_index] > along - 5);
      if (idx < 0) idx = route.maneuvers.length - 1;
      const next = route.maneuvers[idx];
      const distToTurn = Math.max(0, route.cum[next.begin_shape_index] - along);

      if (t) {
        // Voice prompts
        const key = `${route.id}:${next.begin_shape_index}`;
        if (distToTurn < 280 && distToTurn > 70 && !announced.current[key + ":far"]) {
          announced.current[key + ":far"] = true;
          const say = next.verbal_transition_alert_instruction || next.instruction;
          speak(`In ${Math.max(50, Math.round(distToTurn / 50) * 50)} meters, ${say}`);
        }
        if (distToTurn < 45 && !announced.current[key + ":near"]) {
          announced.current[key + ":near"] = true;
          speak(next.verbal_pre_transition_instruction || next.instruction, true);
        }

        // Off-route → recalculate from the live position (with a cooldown).
        if (snap.distance > 45) offRouteCount.current++;
        else offRouteCount.current = 0;
        if (offRouteCount.current >= 4 && !rerouting.current && now - lastRerouteAt.current > 12000) {
          offRouteCount.current = 0;
          api.current.reroute(
            t.coord,
            route.kind,
            snap.distance > 300 ? "You're away from the planned route — rerouted from your current location" : "Off route — recalculated"
          );
        }

        // Arrival
        if (remainingDist < 25 && !arrived.current) {
          arrived.current = true;
          speak("You have arrived at your destination.", true);
          flash("You have arrived", 6000);
          arriveTimer.current = window.setTimeout(() => api.current.exitNav(), 6000);
        }
      }

      setNav((n) => ({
        ...n,
        nextIdx: idx,
        nextType: next.type,
        nextInstruction: next.instruction,
        nextRoad: maneuverRoad(next),
        distToTurn,
        remainingDist,
        remainingTime: remainingTimeFor(route, along),
        speedKmh: (t?.speed ?? 0) * 3.6,
        gpsOk: !!t,
      }));
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [flash]);

  /* ---------- 3-minute predictive gully rerouting ---------- */
  useEffect(() => {
    if (mode !== "nav") return;
    let lastSwitchAt = 0;

    const check = async () => {
      const route = activeRouteRef.current;
      const t = targetFix.current;
      const to = destRef.current;
      if (!route || !t || !to || pausedRef.current || rerouting.current || modeRef.current !== "nav") return;
      const snap = snapToLine(t.coord, route.coords, route.cum, segHint.current);
      // Look 100–600 m ahead (covers the 300–600 m "before the intersection" band)
      // so we react before the rider reaches the junction, not on top of it.
      const winFrom = snap.along + 100;
      const winTo = Math.min(route.distance, snap.along + 600);
      const key = getTomTomKey();
      const ahead = await lookAhead(route, winFrom, winTo, key);
      if (modeRef.current !== "nav") return;
      try {
        (window as unknown as Record<string, unknown>).__gullygoLookahead = { ...ahead, at: Date.now(), window: [winFrom, winTo] };
      } catch {
        /* non-browser */
      }

      // Estimated delay over the look-ahead window, for the pill + the >2-min trigger.
      const freeSpeed = Math.max(1, route.distance / route.duration); // m/s
      const span = Math.max(0, winTo - winFrom);
      const delaySec = span > 100 ? (span / freeSpeed) * (1 / Math.max(0.2, ahead.avg) - 1) : 0;
      const penaltyMin = ahead.worst < 0.6 && delaySec > 0 ? Math.round(delaySec / 60) : null;
      setNav((n) => ({ ...n, trafficAhead: penaltyMin !== null && penaltyMin >= 1 ? penaltyMin : null }));

      // Trigger only on a real jam: <40% of free-flow speed ahead, or a >2-min delay spike.
      const severeJam = ahead.worst < 0.4 || delaySec > 120;
      if (!severeJam || rerouting.current) return;

      // Congestion ahead: look for a faster gully / low-traffic detour from the
      // current position, but only re-route (not just warn) when it genuinely
      // beats the remaining trip and we haven't switched in the last minute.
      rerouting.current = true;
      setNav((n) => ({ ...n, rerouting: true }));
      try {
        const currentRemaining = remainingTimeFor(route, snap.along);
        const candidates = await Promise.allSettled(
          (["gully", "lowtraffic"] as RouteKind[]).map((k) => computeSingleRoute(t.coord, to, k, vehicleRef.current).then((r) => enrichRouteWithTraffic(r, key)))
        );
        if (modeRef.current !== "nav") return;
        const ok = candidates.filter((c): c is PromiseFulfilledResult<Route> => c.status === "fulfilled").map((c) => c.value);
        ok.sort((a, b) => a.trafficDuration - b.trafficDuration);
        const best = ok[0];
        // Switch as soon as a genuinely faster detour exists (≥3% better), with a
        // short 30 s anti-flap cooldown so we reroute promptly but not choppily.
        if (best && best.trafficDuration < currentRemaining * 0.97 && Date.now() - lastSwitchAt > 30_000) {
          lastSwitchAt = Date.now();
          applyNavRoute(best);
          const via = best.maneuvers.find((m, i) => i > 0 && m.street_names?.length)?.street_names?.[0];
          const saved = Math.max(1, Math.round((currentRemaining - best.trafficDuration) / 60));
          flash(`Traffic ahead — switched to ${best.kind === "gully" ? "a gully shortcut" : "a low-traffic road"}${via ? ` via ${via}` : ""} (saves ~${saved} min)`, 8000);
          speak(`Heavy traffic ahead. Switching to a ${best.kind === "gully" ? "gully shortcut" : "low traffic road"}${via ? ` via ${via}` : ""}.`, true);
        } else if (best) {
          flash("Traffic ahead — watching for a clearer gully route", 4000);
        }
      } finally {
        rerouting.current = false;
        lastRerouteAt.current = performance.now();
        setNav((n) => ({ ...n, rerouting: false }));
      }
    };

    // First look within 5 s of starting, then every 15 s (spec cadence).
    const first = window.setTimeout(check, 5_000);
    const id = window.setInterval(check, 15_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [mode, applyNavRoute, flash]);

  /* ---------- navigation lifecycle ---------- */
  const stopDemo = () => {
    if (simTimer.current != null) {
      window.clearInterval(simTimer.current);
      simTimer.current = null;
    }
  };

  /** Virtual rider along the active route (4× speed, slows down in congested segments). */
  const startDemo = () => {
    const first = activeRouteRef.current;
    if (!first) return;
    stopDemo();
    segHint.current = 0;
    arrived.current = false;
    offRouteCount.current = 0;
    announced.current = {};
    followRef.current = true;
    targetFix.current = { coord: first.coords[0], heading: null, speed: 0, ts: Date.now() };
    let lastT = performance.now();
    simTimer.current = window.setInterval(() => {
      const r = activeRouteRef.current;
      const cur = targetFix.current;
      if (!r || !cur) return;
      const now = performance.now();
      if (pausedRef.current) {
        lastT = now;
        return;
      }
      const dt = Math.min(0.5, (now - lastT) / 1000);
      lastT = now;
      const snap = snapToLine(cur.coord, r.coords, r.cum, segHint.current);
      const segIdx = Math.min(r.segments.length - 1, Math.floor((snap.along / r.distance) * r.segments.length));
      const ratio = r.segments[segIdx]?.ratio ?? 1;
      const realV = 11 * riderSpeedFactor(ratio); // m/s, ≈ up to 40 km/h in free flow
      const along = Math.min(r.distance, snap.along + realV * SIM_SPEEDUP * dt);
      ingestFix({ coord: pointAlong(r.coords, r.cum, along).point, heading: null, speed: realV, ts: Date.now() });
    }, 100);
    setNav((n) => ({ ...n, demo: true, gpsOk: true, following: true }));
  };

  const beginNav = (demo: boolean) => {
    const route = routes.find((r) => r.id === activeId);
    if (!route || route.coords.length < 2) return;

    // Everything audio-related must happen inside this tap to unlock iOS audio.
    startVoiceSession();
    setVoiceEnabled(voiceOn);
    acquireWakeLock();
    if (!demo) startWatch();

    stopDemo();
    if (arriveTimer.current) window.clearTimeout(arriveTimer.current);
    followRef.current = true;
    userZoom.current = null;
    softFollowUntil.current = performance.now() + 700; // glide into the follow camera
    pausedRef.current = false;
    setPaused(false);
    segHint.current = 0;
    announced.current = {};
    arrived.current = false;
    offRouteCount.current = 0;
    lastRerouteAt.current = 0;
    targetFix.current = null;
    shown.current = { coord: route.coords[0], heading: bearing(route.coords[0], route.coords[1]) };
    activeRouteRef.current = route;
    modeRef.current = "nav";

    const g = gpsFixRef.current;
    const haveGps = !demo && gpsUsable(g) && Date.now() - g.ts < 60_000;
    setNavRoute(route);
    setBikePosition(shown.current);
    setNav(initialNav(route, haveGps));
    setMode("nav");

    if (demo) startDemo();
    else if (haveGps && g) ingestFix(g);
  };

  const exitNav = () => {
    stopDemo();
    pausedRef.current = false;
    setPaused(false);
    if (arriveTimer.current) window.clearTimeout(arriveTimer.current);
    stopVoiceSession();
    wakeLock.current?.release().catch(() => {});
    wakeLock.current = null;
    puckMarker.current?.remove();
    puckMarker.current = null;
    shown.current = null;
    setBikePosition(null);
    targetFix.current = null;
    userZoom.current = null;
    modeRef.current = "plan";
    setNavRoute(null);
    setNav(BLANK_NAV);
    setMode("plan");
    // Planned alternatives are kept intact — just reframe them.
    window.setTimeout(() => fitToRoutes(routesRef.current), 140);
  };

  useEffect(() => {
    api.current = { reroute, exitNav };
  });

  const recenter = () => {
    followRef.current = true;
    // Drop any user-chosen zoom so the view returns to the natural follow zoom,
    // and glide (not teleport) back onto the course-up follow camera.
    userZoom.current = null;
    softFollowUntil.current = performance.now() + 700;
    setNav((n) => ({ ...n, following: true }));
  };

  const togglePause = () => {
    const next = !pausedRef.current;
    pausedRef.current = next;
    setPaused(next);
    setVoiceEnabled(!next && voiceOn);
  };

  const zoomNavigation = (delta: number) => {
    if (mapStatus === "loading" || mapStatus === "error" || mapStatus === "unavailable") {
      window.dispatchEvent(new CustomEvent("gullygo:zoom", { detail: delta }));
    } else {
      mapRef.current?.zoomTo((mapRef.current.getZoom() || 17) + delta, { duration: 250 });
    }
  };

  const toggleView = () => {
    const nv = !view3d;
    setView3d(nv);
    mapRef.current?.easeTo({ pitch: nv ? 55 : 0, bearing: nv ? mapRef.current.getBearing() : 0, duration: 600 });
  };

  const onKeyChanged = () => {
    setTrafficLive(false);
    if (start && dest) computeRoutes(start, dest);
  };

  /* ---------- render ---------- */
  return (
    <div className="fixed inset-0 overflow-hidden bg-[#0b1220]">
      {/* Inline size/position on purpose: MapLibre's own `.maplibregl-map { position: relative }`
          would otherwise override utility classes and collapse the container to zero height. */}
      <div ref={mapEl} data-testid="map" className={mode === "nav" ? "navigation-map" : ""} style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%" }} />

      {mapStatus !== "ok" && mapStatus !== "fallback" && (
        <LeafletFallback
          routes={mode === "nav" ? (navRoute ? [navRoute] : []) : routes}
          active={mode === "nav" ? navRoute : routes.find((r) => r.id === activeId) ?? null}
          start={start}
          dest={dest}
          gps={gpsFix?.coord ?? null}
          bike={bikePosition}
          navigating={mode === "nav"}
          following={nav.following}
          onPick={setActiveId}
          onPan={() => {
            if (modeRef.current === "nav") {
              followRef.current = false;
              setNav((n) => ({ ...n, following: false }));
            }
          }}
        />
      )}

      {/* Map status */}
      {mapStatus === "loading" && (
        <div className="pointer-events-none fixed left-1/2 z-20 -translate-x-1/2 rounded-full bg-[#0b1220]/90 px-3.5 py-1.5 text-xs text-slate-200 shadow-lg ring-1 ring-white/10" style={{ top: "calc(env(safe-area-inset-top) + 14px)" }}>
          <span className="mr-2 inline-block h-3 w-3 animate-spin rounded-full border-2 border-slate-600 border-t-lime-400 align-[-2px]" />
          Loading Bengaluru map…
        </div>
      )}
      {mapStatus === "fallback" && mode === "plan" && (
        <div className="fixed left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full bg-[#0b1220]/90 py-1 pl-3.5 pr-1 text-xs text-slate-200 shadow-lg ring-1 ring-white/10" style={{ top: "calc(env(safe-area-inset-top) + 14px)" }}>
          Vector map unreachable — showing basic map
          <button onClick={() => retryStyle.current()} className="rounded-full bg-white/15 px-2.5 py-1 font-semibold hover:bg-white/25">
            Retry
          </button>
        </div>
      )}
      {(mapStatus === "error" || mapStatus === "unavailable") && mode === "plan" && (
        <button
          onClick={() => (mapRef.current ? retryStyle.current() : window.location.reload())}
          className="fixed bottom-4 right-4 z-20 rounded-full bg-[#0b1220] px-4 py-2 text-xs font-semibold text-white shadow-xl"
        >
          Retry 3D map
        </button>
      )}

      {updateReady && mode === "plan" && (
        <div className="fixed left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-full border border-lime-400/30 bg-[#0b1220] py-1 pl-3 pr-1 text-xs text-white shadow-xl" style={{ top: "calc(env(safe-area-inset-top) + 64px)" }}>
          New version available
          <button onClick={() => window.location.reload()} className="rounded-full bg-lime-400 px-3 py-1.5 font-bold text-black">Update now</button>
        </div>
      )}

      {/* Map-side controls (planning) */}
      {mode === "plan" && (
        <div className="fixed right-3 z-30 flex flex-col gap-2 md:right-4" style={{ top: "calc(env(safe-area-inset-top) + 12px)" }}>
          <button
            onClick={locateMe}
            className="flex h-11 w-11 items-center justify-center rounded-xl bg-white text-sky-600 shadow-xl ring-1 ring-black/10 active:scale-95"
            title="Locate me"
            aria-label="Locate me"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
              <circle cx="12" cy="12" r="6" />
              <circle cx="12" cy="12" r="1.6" fill="currentColor" />
              <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
            </svg>
          </button>
          <button
            onClick={toggleView}
            className="flex h-11 w-11 items-center justify-center rounded-xl bg-white text-xs font-black text-slate-900 shadow-xl ring-1 ring-black/10 active:scale-95"
            title={view3d ? "Switch to 2D north-up" : "Switch to 3D pitched view"}
            aria-label="Toggle 2D / 3D view"
          >
            {view3d ? "2D" : "3D"}
          </button>
          <button
            onClick={() => mapRef.current?.easeTo({ bearing: 0, duration: 400 })}
            className="flex h-11 w-11 items-center justify-center rounded-xl bg-white shadow-xl ring-1 ring-black/10 active:scale-95"
            title="North up"
            aria-label="Reset bearing to north"
          >
            <span className="font-black text-rose-500">N</span>
          </button>
        </div>
      )}

      {mode === "plan" && (
        <ControlPanel
          startText={startText}
          destText={destText}
          setStartText={(text) => {
            setStartText(text);
            setStart(null);
          }}
          setDestText={(text) => {
            setDestText(text);
            setDest(null);
          }}
          onSelectStart={(p: Place) => {
            setStartText(p.name);
            setStart(p.coord);
          }}
          onSelectDest={(p: Place) => {
            setDestText(p.name);
            setDest(p.coord);
            // Start remains empty on launch. Once a destination is chosen, a
            // previously granted fresh GPS fix is the most useful default.
            const fix = gpsFixRef.current;
            if (!start && !startText.trim() && gpsUsable(fix) && Date.now() - fix.ts < 60_000) {
              setStart(fix.coord);
              setStartText("My location");
            }
          }}
          onClearStart={() => {
            setStartText("");
            setStart(null);
          }}
          onClearDest={() => {
            setDestText("");
            setDest(null);
          }}
          onUseGpsStart={useGpsAsStart}
          locatingStart={locatingStart}
          hasDestination={!!dest}
          vehicle={vehicle}
          onVehicleChange={setVehicle}
          onSwap={() => {
            const s = start,
              st = startText;
            setStart(dest);
            setStartText(destText);
            setDest(s);
            setDestText(st);
          }}
          routes={routes}
          activeId={activeId}
          onPick={setActiveId}
          loading={loading}
          error={error}
          onStartNav={() => beginNav(false)}
          onSimulate={() => beginNav(true)}
          trafficLive={trafficLive}
          onKeyChanged={onKeyChanged}
          mapTheme={mapTheme}
          onToggleTheme={() => applyThemeRef.current(mapTheme === "night" ? "day" : "night")}
        />
      )}

      {mode === "nav" && (
        <NavOverlay
          s={nav}
          route={navRoute}
          paused={paused}
          heading={bikePosition?.heading ?? 0}
          onExit={exitNav}
          onRecenter={recenter}
          onDemo={startDemo}
          onPause={togglePause}
          onZoom={zoomNavigation}
          voiceOn={voiceOn}
          onToggleVoice={() => {
            const v = !voiceOn;
            setVoiceEnabled(v && !pausedRef.current);
            setVoiceOn(v);
            // On enabling, an audible sample lets the rider confirm clarity instantly.
            if (v && !pausedRef.current) speak("Voice guidance on.", true);
          }}
          mapTheme={mapTheme}
          onToggleTheme={() => applyThemeRef.current(mapTheme === "night" ? "day" : "night")}
        />
      )}
    </div>
  );
}
