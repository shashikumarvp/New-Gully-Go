import { haversine, type LngLat } from "./geo";
import { getTomTomKey } from "./traffic";

/**
 * TomTom Routing API v1 (calculateRoute) — the key's live-traffic truth layer.
 * This free-tier key has Routing + Traffic enabled (Search/RouteGuidance are not),
 * so TomTom supplies authoritative live ETAs, traffic delay and the
 * avoid-motorways gully shortcut, while Valhalla supplies geometry + turn-by-turn.
 */

export interface TTRoute {
  distance: number; // m
  travelTime: number; // s (live traffic)
  noTrafficTime: number; // s
  trafficDelay: number; // s
  coords: LngLat[]; // [lng, lat][]
}

interface TTRawPoint {
  latitude: number;
  longitude: number;
  polyline?: string;
}
interface TTRawRoute {
  legs?: { points?: TTRawPoint[] }[];
  summary?: {
    lengthInMeters?: number;
    travelTimeInSeconds?: number;
    trafficDelayInSeconds?: number;
    noTrafficTravelTimeInSeconds?: number;
  };
}
interface TTRaw {
  routes?: TTRawRoute[];
}

const ROUTING = "https://api.tomtom.com/routing/1/calculateRoute";

/** Decode a leg's points (handles both explicit points and polyline-encoded segments). */
function decodePoints(points: TTRawPoint[]): LngLat[] {
  const out: LngLat[] = [];
  for (const p of points) {
    if (typeof p.longitude === "number" && typeof p.latitude === "number") {
      const c: LngLat = [p.longitude, p.latitude];
      if (out.length === 0 || haversine(out[out.length - 1], c) > 0.5) out.push(c);
    }
  }
  return out;
}

function toTTRoute(raw: TTRawRoute): TTRoute | null {
  const coords: LngLat[] = [];
  for (const leg of raw.legs ?? []) coords.push(...decodePoints(leg.points ?? []));
  if (coords.length < 2) return null;
  const s = raw.summary ?? {};
  // total distance from geometry if summary is missing
  let distance = s.lengthInMeters ?? 0;
  if (!distance) {
    for (let i = 1; i < coords.length; i++) distance += haversine(coords[i - 1], coords[i]);
  }
  return {
    distance,
    travelTime: s.travelTimeInSeconds ?? 0,
    noTrafficTime: s.noTrafficTravelTimeInSeconds ?? s.travelTimeInSeconds ?? 0,
    trafficDelay: s.trafficDelayInSeconds ?? 0,
    coords,
  };
}

export interface TTRouteOptions {
  routeType?: "fastest" | "shortest" | "fastest-traffic";
  avoid?: string;
  maxAlternatives?: number;
  mode?: "motorcycle" | "bike";
  timeoutMs?: number;
}

/** Fetch TomTom routes. Resolves to [] (never throws) so callers degrade gracefully. */
export async function fetchTomTomRoutes(from: LngLat, to: LngLat, opts: TTRouteOptions = {}): Promise<TTRoute[]> {
  const key = getTomTomKey();
  if (!key) return [];
  const { routeType = "fastest", avoid, maxAlternatives = 0, mode = "motorcycle", timeoutMs = 8000 } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const params = new URLSearchParams({
      travelMode: mode === "bike" ? "bicycle" : "motorcycle",
      traffic: "true",
      routeType,
      computeTravelTimeFor: "all",
    });
    if (avoid) params.set("avoid", avoid);
    if (maxAlternatives > 0) params.set("maxAlternatives", String(maxAlternatives));
    params.set("key", key);
    const url = `${ROUTING}/${from[1]},${from[0]}:${to[1]},${to[0]}/json?${params}`;
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return [];
    const json = (await res.json()) as TTRaw;
    return (json.routes ?? []).map(toTTRoute).filter((r): r is TTRoute => !!r);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fraction (0..1) of `a`'s sampled points that lie within `tolM` of `b`'s line.
 * Used for >85% geometry-overlap dedup and for matching TomTom ↔ Valhalla routes.
 */
export function routeMatch(a: LngLat[], b: LngLat[], tolM = 35): number {
  const sample = (line: LngLat[]) => {
    let total = 0;
    for (let i = 1; i < line.length; i++) total += haversine(line[i - 1], line[i]);
    const out: LngLat[] = [];
    if (total <= 0) return [line[0]];
    const step = Math.max(25, total / 120);
    let acc = 0;
    out.push(line[0]);
    for (let i = 1; i < line.length; i++) {
      acc += haversine(line[i - 1], line[i]);
      if (acc >= step) {
        out.push(line[i]);
        acc = 0;
      }
    }
    return out;
  };
  const bSamples = sample(b);
  const near = (p: LngLat) => bSamples.some((q) => haversine(p, q) <= tolM);
  const aFrac = sample(a).filter(near).length / Math.max(1, sample(a).length);
  const aSamples = sample(a);
  const nearB = (p: LngLat) => aSamples.some((q) => haversine(p, q) <= tolM);
  const bFrac = sample(b).filter(nearB).length / Math.max(1, sample(b).length);
  return (aFrac + bFrac) / 2;
}

/* ---------------- TomTom Fuzzy Search (Bengaluru/Karnataka, with fallback) ---------------- */

export interface TTPlace {
  name: string;
  detail: string;
  coord: LngLat;
}

// Remember whether Search is enabled for the current key so we don't pay a
// 403 round-trip on every keystroke when it isn't (this free key ships Traffic
// + Routing, not Search). Resets automatically if a saved key overrides it.
let ttSearchAvailable: boolean | null = null;
export function resetTTSearchAvailability() {
  ttSearchAvailable = null;
}

const KARNATAKA_BBOX = { minLat: 11.1, maxLat: 14.0, minLon: 74.5, maxLon: 78.3 };
const inKarnataka = ([lon, lat]: LngLat) => lat >= KARNATAKA_BBOX.minLat && lat <= KARNATAKA_BBOX.maxLat && lon >= KARNATAKA_BBOX.minLon && lon <= KARNATAKA_BBOX.maxLon;

/**
 * TomTom Fuzzy Search (v2). countrySet=IN, biased to Bengaluru (12.9716, 77.5946),
 * idxSet=PAD,Addr,POI,Geo. Resolves to [] on any failure (caller falls back to Photon).
 */
export async function fetchTomTomSearch(query: string, key: string, bias: LngLat, maxResults = 8, timeoutMs = 6000): Promise<TTPlace[]> {
  if (!key || ttSearchAvailable === false) return [];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const params = new URLSearchParams({
      searchText: query,
      countrySet: "IN",
      idxSet: "PAD,Addr,POI,Geo",
      position: `${bias[1]},${bias[0]}`,
      maxResults: String(maxResults),
      key,
    });
    const res = await fetch(`https://api.tomtom.com/search/2/js?${params}`, { signal: ctrl.signal });
    if (!res.ok) {
      ttSearchAvailable = false;
      return [];
    }
    const raw = await res.text();
    // JSONP: searchResults({...})
    const jsonText = raw.replace(/^[^(]*\(/, "").replace(/\)\s*;?\s*$/, "");
    const json = JSON.parse(jsonText) as {
      results?: {
        name?: string;
        address?: { streetName?: string; buildingNumber?: string; municipality?: string; state?: string };
        position?: { latitude?: number; longitude?: number };
      }[];
    };
    const places: TTPlace[] = (json.results ?? [])
      .filter((r) => r.position && typeof r.position.latitude === "number" && typeof r.position.longitude === "number")
      .map((r) => {
        const coord: LngLat = [r.position!.longitude!, r.position!.latitude!];
        return {
          name: r.name || "Unnamed place",
          detail: [r.address?.streetName, r.address?.buildingNumber, r.address?.municipality, r.address?.state].filter(Boolean).join(", "),
          coord,
        };
      })
      .filter((p) => inKarnataka(p.coord))
      .slice(0, maxResults);
    ttSearchAvailable = true;
    return places;
  } catch {
    ttSearchAvailable = false;
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** Index of the Valhalla route that best matches a TomTom route, or -1. */
export function matchTTToValhalla(tt: TTRoute, valhallaCoords: LngLat[][], threshold = 0.65): { index: number; score: number } {
  let best = -1;
  let bestScore = 0;
  valhallaCoords.forEach((vc, i) => {
    const s = routeMatch(tt.coords, vc);
    if (s > bestScore) {
      bestScore = s;
      best = i;
    }
  });
  return bestScore >= threshold ? { index: best, score: bestScore } : { index: -1, score: bestScore };
}
