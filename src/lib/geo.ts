export type LngLat = [number, number];

const R = 6371000;
const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

export function haversine(a: LngLat, b: LngLat): number {
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const la1 = toRad(a[1]);
  const la2 = toRad(b[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function bearing(a: LngLat, b: LngLat): number {
  const la1 = toRad(a[1]);
  const la2 = toRad(b[1]);
  const dLon = toRad(b[0] - a[0]);
  const y = Math.sin(dLon) * Math.cos(la2);
  const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

export function lerpAngle(a: number, b: number, t: number) {
  let d = ((b - a + 540) % 360) - 180;
  return (a + d * t + 360) % 360;
}

export function lerpLngLat(a: LngLat, b: LngLat, t: number): LngLat {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
}

/** Decode Valhalla polyline (precision 6). */
export function decodePolyline6(str: string): LngLat[] {
  let index = 0,
    lat = 0,
    lng = 0;
  const coords: LngLat[] = [];
  while (index < str.length) {
    let b,
      shift = 0,
      result = 0;
    do {
      b = str.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0;
    result = 0;
    do {
      b = str.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    coords.push([lng / 1e6, lat / 1e6]);
  }
  return coords;
}

/** Cumulative distances (m) along a line. */
export function cumulative(line: LngLat[]): number[] {
  const out = [0];
  for (let i = 1; i < line.length; i++) out.push(out[i - 1] + haversine(line[i - 1], line[i]));
  return out;
}

export interface Snap {
  point: LngLat;
  segIndex: number; // index i such that point lies on [line[i], line[i+1]]
  t: number; // fraction along segment
  distance: number; // perpendicular distance in metres
  along: number; // metres from line start
}

/** Snap a point to a polyline (equirectangular local projection, fine for city scale). */
export function snapToLine(p: LngLat, line: LngLat[], cum: number[], hintIndex = 0, window = 400): Snap {
  const cosLat = Math.cos(toRad(p[1]));
  const px = p[0] * cosLat,
    py = p[1];
  let best: Snap | null = null;
  const start = Math.max(0, hintIndex - 30);
  const end = Math.min(line.length - 1, hintIndex + window);
  const scan = (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const ax = line[i][0] * cosLat,
        ay = line[i][1];
      const bx = line[i + 1][0] * cosLat,
        by = line[i + 1][1];
      const dx = bx - ax,
        dy = by - ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const sx = ax + t * dx,
        sy = ay + t * dy;
      const pt: LngLat = [sx / cosLat, sy];
      const d = haversine(p, pt);
      if (!best || d < best.distance) {
        best = { point: pt, segIndex: i, t, distance: d, along: cum[i] + t * (cum[i + 1] - cum[i]) };
      }
    }
  };
  scan(start, end);
  if (!best || (best as Snap).distance > 80) scan(0, line.length - 1);
  return best as unknown as Snap;
}

/** Point at a given distance along the line. */
export function pointAlong(line: LngLat[], cum: number[], dist: number): { point: LngLat; index: number } {
  if (dist <= 0) return { point: line[0], index: 0 };
  const total = cum[cum.length - 1];
  if (dist >= total) return { point: line[line.length - 1], index: line.length - 2 };
  let lo = 0,
    hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= dist) lo = mid;
    else hi = mid;
  }
  const segLen = cum[hi] - cum[lo] || 1;
  const t = (dist - cum[lo]) / segLen;
  return { point: lerpLngLat(line[lo], line[hi], t), index: lo };
}

export function fmtDist(m: number) {
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

export function fmtDur(s: number) {
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function fmtEta(s: number) {
  const d = new Date(Date.now() + s * 1000);
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export const BLR_CENTER: LngLat = [77.5946, 12.9716];
export const BLR_BBOX = "77.30,12.70,77.90,13.25"; // minLon,minLat,maxLon,maxLat
