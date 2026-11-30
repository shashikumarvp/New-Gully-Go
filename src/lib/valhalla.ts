import { decodePolyline6, cumulative, type LngLat } from "./geo";

const VALHALLA = "https://valhalla1.openstreetmap.de/route";

export type RouteKind = "fastest" | "shortest" | "balanced" | "lowtraffic" | "gully";

export type VehicleMode = "motorcycle" | "bike";

export interface RouteProfile {
  kind: RouteKind;
  label: string;
  short: string;
  color: string;
  blurb: string;
}

// Profile colours deliberately avoid green / orange / red — those are reserved for the traffic overlay.
export const PROFILES: RouteProfile[] = [
  { kind: "fastest", label: "Fastest", short: "Fast", color: "#2563eb", blurb: "Main arterials & flyovers" },
  { kind: "shortest", label: "Shortest", short: "Short", color: "#9333ea", blurb: "Minimum distance" },
  { kind: "balanced", label: "Balanced", short: "Bal", color: "#0891b2", blurb: "Time vs. distance trade-off" },
  { kind: "lowtraffic", label: "Fewest Signals", short: "Signals", color: "#db2777", blurb: "Calm roads · few traffic signals & cameras" },
  { kind: "gully", label: "Gully Shortcut", short: "Gully", color: "#a16207", blurb: "Internal gullies & layouts · signal-free" },
];

export interface Maneuver {
  type: number;
  instruction: string;
  verbal_pre_transition_instruction?: string;
  verbal_post_transition_instruction?: string;
  verbal_transition_alert_instruction?: string;
  street_names?: string[];
  begin_shape_index: number;
  end_shape_index: number;
  length: number; // km
  time: number; // s
}

export interface Route {
  id: string;
  kind: RouteKind;
  profile: RouteProfile;
  coords: LngLat[];
  cum: number[];
  distance: number; // m
  duration: number; // s (base from Valhalla)
  trafficDuration: number; // s (traffic adjusted)
  trafficDelay?: number; // s of traffic delay, from TomTom Routing when available
  trafficLive?: boolean; // true only when at least one TomTom sample succeeded
  maneuvers: Maneuver[];
  congestion: number; // 0..1 fraction of sampled length that is slow
  segments: { coords: LngLat[]; ratio: number; live?: boolean }[]; // for traffic colouring and ETA
  sameAs?: string; // label of an earlier profile that produced the identical path for this trip
}

/**
 * Two-wheeler costing options per profile.
 * The public Valhalla service has no BRouter-backed "bike" costing, so bicycle
 * mode is emulated on the motorcycle engine with bike tuning: no highways or
 * flyovers, lower top speed, and cheaper residential lanes, alleys and tracks.
 */
function costingOptions(kind: RouteKind, mode: VehicleMode) {
  const base =
    mode === "bike"
      ? {
          use_highways: 0.0,
          use_tolls: 0.0,
          use_trails: 0.8,
          use_living_streets: 0.9,
          use_tracks: 0.8,
          alley_factor: 0.5,
          maneuver_penalty: 3,
          gate_cost: 20,
          gate_penalty: 200,
          private_access_penalty: 300,
          country_crossing_cost: 600,
          destination_only_penalty: 300,
          top_speed: 28,
          shortest: false,
        }
      : {
          use_highways: 0.6,
          use_tolls: 0.5,
          use_trails: 0.0,
          use_living_streets: 0.5,
          use_tracks: 0.3,
          alley_factor: 1.0,
          maneuver_penalty: 5,
          gate_cost: 30,
          gate_penalty: 300,
          private_access_penalty: 450,
          country_crossing_cost: 600,
          destination_only_penalty: 600,
          top_speed: 80,
          shortest: false,
        };
  switch (kind) {
    case "fastest":
      return mode === "bike"
        ? { ...base, use_trails: 0.3, use_tracks: 0.4, use_living_streets: 0.5, maneuver_penalty: 6, top_speed: 34 }
        : { ...base, use_highways: 1.0, use_tolls: 1.0, use_tracks: 0.1, use_living_streets: 0.3, maneuver_penalty: 6 };
    case "shortest":
      return { ...base, shortest: true, use_tracks: 0.8, use_living_streets: 0.9, alley_factor: 0.5, top_speed: 24 };
    case "balanced":
      return {
        ...base,
        use_highways: mode === "bike" ? 0.0 : 0.5,
        use_tracks: 0.5,
        use_living_streets: 0.6,
        alley_factor: 0.8,
        maneuver_penalty: 4,
        top_speed: mode === "bike" ? 30 : base.top_speed,
      };
    case "lowtraffic":
      // "Fewest Signals": no highways, LOW living-street use and a HIGH maneuver
      // penalty so the router prefers continuous higher-order collectors with
      // fewer junctions — the best available proxy for avoiding signalised
      // intersections (OSM has no signal data, so fewer turns ≈ fewer signals).
      // This deliberately sits on the opposite side of Gully (which dives into
      // the residential maze), so the two stay distinct.
      return {
        ...base,
        use_highways: 0.0,
        use_tolls: 0.0,
        use_tracks: mode === "bike" ? 0.9 : 0.5,
        use_living_streets: 0.2,
        alley_factor: 0.9,
        maneuver_penalty: 9,
        top_speed: mode === "bike" ? 25 : 55,
      };
    case "gully":
      // Deep residential shortcut: alleys/living streets/service lanes are made
      // very cheap so it threads the internal gullies (e.g. a lane before a big
      // signal) instead of riding up to the junction.
      return {
        ...base,
        use_highways: 0.0,
        use_tolls: 0.0,
        use_tracks: 1.0,
        use_trails: mode === "bike" ? 1.0 : 0.4,
        use_living_streets: 1.0,
        alley_factor: 0.1, // alleys/gullies become very cheap — the point of this profile
        service_penalty: 0,
        service_factor: 0.2, // internal service lanes / layout roads are welcome
        maneuver_penalty: 0.5,
        private_access_penalty: mode === "bike" ? 50 : 80,
        destination_only_penalty: mode === "bike" ? 30 : 40,
        top_speed: mode === "bike" ? 18 : 35,
      };
  }
}

/** Rough free-flow adjusted duration for Bengaluru traffic by time-of-day (fallback when no TomTom key). */
export function timeOfDayFactor(d = new Date()) {
  const h = d.getHours() + d.getMinutes() / 60;
  const day = d.getDay();
  if (day === 0) return 1.05;
  if (h >= 8.5 && h <= 11) return 1.55;
  if (h >= 17 && h <= 20.5) return 1.7;
  if (h >= 11 && h < 17) return 1.25;
  if (h >= 20.5 && h < 23) return 1.1;
  return 0.95;
}

interface RawTrip {
  trip: {
    legs: { shape: string; maneuvers: Maneuver[] }[];
    summary: { length: number; time: number };
  };
  alternates?: { trip: RawTrip["trip"] }[];
}

async function callValhalla(from: LngLat, to: LngLat, kind: RouteKind, alternates: number, mode: VehicleMode): Promise<RawTrip> {
  const body = {
    locations: [
      { lat: from[1], lon: from[0], type: "break", radius: 40 },
      { lat: to[1], lon: to[0], type: "break", radius: 40 },
    ],
    costing: "motorcycle",
    costing_options: { motorcycle: costingOptions(kind, mode) },
    alternates,
    units: "kilometers",
    language: "en-US",
    directions_type: "instructions",
    shape_format: "polyline6",
    id: kind,
  };
  const res = await fetch(VALHALLA, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Valhalla ${res.status}: ${txt.slice(0, 120)}`);
  }
  return res.json();
}

function tripToRoute(trip: RawTrip["trip"], kind: RouteKind, suffix = ""): Route {
  const coords: LngLat[] = [];
  const maneuvers: Maneuver[] = [];
  let offset = 0;
  for (const leg of trip.legs) {
    const pts = decodePolyline6(leg.shape);
    const startIdx = coords.length;
    coords.push(...(startIdx ? pts.slice(1) : pts));
    for (const m of leg.maneuvers) {
      maneuvers.push({
        ...m,
        begin_shape_index: m.begin_shape_index + offset,
        end_shape_index: m.end_shape_index + offset,
      });
    }
    offset = coords.length - 1;
  }
  const cum = cumulative(coords);
  const distance = cum[cum.length - 1];
  const duration = trip.summary.time;
  const profile = PROFILES.find((p) => p.kind === kind)!;
  return {
    id: `${kind}${suffix}`,
    kind,
    profile,
    coords,
    cum,
    distance,
    duration,
    trafficDuration: duration,
    maneuvers,
    congestion: 0,
    segments: [{ coords, ratio: 1 }],
  };
}

function signature(r: Route) {
  return `${Math.round(r.distance / 50)}-${Math.round(r.duration / 20)}`;
}

/**
 * Compute the 5 alternatives. Each profile is requested with its own costing;
 * duplicates are de-duplicated using Valhalla alternates when available.
 * The `mode` selects motorcycle vs. bicycle costing.
 */
export async function computeFiveRoutes(from: LngLat, to: LngLat, mode: VehicleMode = "motorcycle"): Promise<Route[]> {
  const results = await Promise.allSettled(
    PROFILES.map((p) => callValhalla(from, to, p.kind, p.kind === "lowtraffic" || p.kind === "gully" ? 2 : 1, mode))
  );
  const routes: Route[] = [];
  const seen = new Map<string, string>(); // path signature → label of the profile that first produced it
  results.forEach((r, i) => {
    if (r.status !== "fulfilled") return;
    const kind = PROFILES[i].kind;
    const candidates = [r.value.trip, ...(r.value.alternates ?? []).map((a) => a.trip)].map((t, j) =>
      tripToRoute(t, kind, j ? `-alt${j}` : "")
    );
    // Prefer a candidate not already shown.
    const pick = candidates.find((c) => !seen.has(signature(c))) ?? candidates[0];
    if (!pick) return;
    const sameAs = seen.get(signature(pick));
    if (!sameAs) seen.set(signature(pick), PROFILES[i].label);
    routes.push({ ...pick, id: kind, sameAs });
  });
  if (routes.length === 0) {
    const err = results.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
    throw new Error(err?.reason?.message ?? "No route found");
  }
  return routes;
}

/** Single reroute (used during navigation / predictive gully rerouting). */
export async function computeSingleRoute(from: LngLat, to: LngLat, kind: RouteKind, mode: VehicleMode = "motorcycle"): Promise<Route> {
  const raw = await callValhalla(from, to, kind, 0, mode);
  return tripToRoute(raw.trip, kind);
}
