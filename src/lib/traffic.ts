import { pointAlong, type LngLat } from "./geo";
import type { Route } from "./valhalla";
import { timeOfDayFactor } from "./valhalla";

export const TOMTOM_KEY_STORAGE = "gullygo.tomtomKey";

// Pre-loaded live-traffic key (owner-provided, integrated permanently).
// A value saved in localStorage overrides it; clearing the field restores this one.
const DEFAULT_TOMTOM_KEY = "cOA6RvpUaP3QMDKvai8XK5jKXJQriurh";

export function getTomTomKey(): string {
  try {
    const saved = localStorage.getItem(TOMTOM_KEY_STORAGE);
    return saved !== null ? saved : DEFAULT_TOMTOM_KEY;
  } catch {
    return DEFAULT_TOMTOM_KEY;
  }
}
export function setTomTomKey(k: string) {
  try {
    localStorage.setItem(TOMTOM_KEY_STORAGE, k.trim());
  } catch {}
}

export interface FlowSample {
  point: LngLat;
  currentSpeed: number; // km/h
  freeFlowSpeed: number; // km/h
  ratio: number; // current / freeflow (1 = free flow)
  live: boolean;
}

const cache = new Map<string, { t: number; s: FlowSample }>();
const CACHE_TTL = 90_000;

function cacheKey(p: LngLat) {
  return `${p[1].toFixed(3)},${p[0].toFixed(3)}`; // ~100 m grid
}

/** Pseudo-random but stable per-location estimate when no live data is available. */
function heuristicSample(p: LngLat): FlowSample {
  const k = Math.abs(Math.sin(p[0] * 1234.5 + p[1] * 987.6));
  const tod = timeOfDayFactor();
  // Mix time-of-day load with a stable spatial jitter so routes get varied but deterministic colouring.
  const ratio = Math.max(0.25, Math.min(1, 1 / tod + (k - 0.5) * 0.35));
  const free = 40;
  return { point: p, currentSpeed: free * ratio, freeFlowSpeed: free, ratio, live: false };
}

/** Query TomTom Flow Segment Data for one point. */
export async function fetchFlow(p: LngLat, key: string): Promise<FlowSample> {
  const ck = cacheKey(p);
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.t < CACHE_TTL) return { ...hit.s, point: p };
  if (!key) {
    const s = heuristicSample(p);
    cache.set(ck, { t: Date.now(), s });
    return s;
  }
  try {
    const url = `https://api.tomtom.com/traffic/services/4/flowSegmentData/relative0/10/json?point=${p[1]},${p[0]}&unit=KMPH&key=${encodeURIComponent(
      key
    )}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`TomTom ${res.status}`);
    const json = await res.json();
    const d = json.flowSegmentData;
    const free = Math.max(1, d.freeFlowSpeed ?? 40);
    const cur = d.currentSpeed ?? free;
    const s: FlowSample = { point: p, currentSpeed: cur, freeFlowSpeed: free, ratio: Math.min(1.2, cur / free), live: true };
    cache.set(ck, { t: Date.now(), s });
    return s;
  } catch {
    const s = heuristicSample(p);
    cache.set(ck, { t: Date.now(), s });
    return s;
  }
}

/**
 * Flow ratios (TomTom or estimated) describe general car traffic. A two-wheeler filters through
 * queues, so it loses less speed than the cars around it. This is a modelling assumption:
 * the rider recovers half of the speed that car traffic has lost.
 * Map colours always use the raw ratio; only ETAs use this rider-adjusted factor.
 */
export const TWO_WHEELER_FILTERING = 0.5;
export function riderSpeedFactor(ratio: number): number {
  const r = Math.max(0.2, Math.min(1.1, ratio));
  return r >= 1 ? r : r + (1 - r) * TWO_WHEELER_FILTERING;
}

export function ratioColor(ratio: number): string {
  if (ratio >= 0.75) return "#22c55e"; // green – free flow
  if (ratio >= 0.45) return "#f97316"; // orange – moderate slowdown
  return "#ef4444"; // red – heavy congestion
}

/**
 * Sample traffic along a route (every ~stepM metres, capped) and
 * produce coloured segments + traffic-adjusted ETA + congestion score.
 */
export async function enrichRouteWithTraffic(route: Route, key: string, maxSamples = 14): Promise<Route> {
  const total = route.distance;
  const n = Math.max(2, Math.min(maxSamples, Math.ceil(total / 700)));
  const step = total / n;
  const targets: { d: number; p: LngLat; idx: number }[] = [];
  for (let i = 0; i < n; i++) {
    const d = step * (i + 0.5);
    const { point, index } = pointAlong(route.coords, route.cum, d);
    targets.push({ d, p: point, idx: index });
  }
  const samples = await Promise.all(targets.map((t) => fetchFlow(t.p, key)));

  // Build coloured segments: each sample covers [i*step, (i+1)*step].
  const segments: Route["segments"] = [];
  let slowLen = 0;
  let adjusted = 0;
  const speedBase = route.distance / Math.max(1, route.duration); // m/s base
  for (let i = 0; i < n; i++) {
    const from = i * step;
    const to = (i + 1) * step;
    const a = pointAlong(route.coords, route.cum, from);
    const b = pointAlong(route.coords, route.cum, to);
    const coords: LngLat[] = [a.point, ...route.coords.slice(a.index + 1, b.index + 1), b.point];
    const ratio = samples[i].ratio;
    segments.push({ coords, ratio, live: samples[i].live });
    if (ratio < 0.45) slowLen += step;
    // Without a successful TomTom reading, retain Valhalla's motorcycle ETA.
    // The time-of-day colour estimate is not reliable enough to add to travel time.
    adjusted += step / (speedBase * (samples[i].live ? riderSpeedFactor(ratio) : 1));
  }
  return {
    ...route,
    segments,
    congestion: slowLen / total,
    trafficDuration: adjusted,
    trafficLive: samples.some((s) => s.live),
  };
}

/** Look-ahead window check: returns worst ratio and samples within [fromM, toM] along the route. */
export async function lookAhead(route: Route, fromM: number, toM: number, key: string): Promise<{ worst: number; avg: number; live: boolean }> {
  const span = Math.max(0, Math.min(route.distance, toM) - fromM);
  const n = Math.max(1, Math.min(6, Math.ceil(span / 400)));
  const pts: LngLat[] = [];
  for (let i = 0; i < n; i++) pts.push(pointAlong(route.coords, route.cum, fromM + (span * (i + 0.5)) / n).point);
  const s = await Promise.all(pts.map((p) => fetchFlow(p, key)));
  const worst = Math.min(...s.map((x) => x.ratio));
  const avg = s.reduce((a, x) => a + x.ratio, 0) / s.length;
  return { worst, avg, live: s.some((x) => x.live) };
}
