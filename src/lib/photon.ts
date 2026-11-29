import { BLR_BBOX, BLR_CENTER, haversine, type LngLat } from "./geo";
import { fetchTomTomSearch } from "./tomtom";
import { getTomTomKey } from "./traffic";

export interface Place {
  id: string;
  name: string;
  detail: string;
  coord: LngLat;
  kind: string;
}

const PHOTON = "https://photon.komoot.io/api/";

/**
 * Riders search for areas and landmarks ("Majestic", "BTM 2nd Stage", "Silk Board"), so results are
 * grouped into tiers: localities / layouts / stations first, then roads and public places, then
 * shops, buildings and land parcels. Photon's own relevance order is preserved inside each tier.
 */
function tier(key: string, value: string): number {
  if (key === "place" || key === "boundary" || key === "aeroway") return 0;
  if (key === "railway" && /^(station|halt)$/.test(value)) return 0;
  if (key === "public_transport" && value === "station") return 0;
  if (key === "amenity" && value === "bus_station") return 0;
  if (key === "highway") return /^(footway|steps|path|cycleway|pedestrian|construction|proposed|corridor)$/.test(value) ? 2 : 1;
  if (/^(amenity|tourism|leisure|railway|public_transport|office|historic|natural|healthcare)$/.test(key)) return 1;
  return 2;
}

/**
 * Autocomplete covering all of Bengaluru & Karnataka: TomTom Fuzzy Search first
 * (countrySet=IN, biased to 12.9716,77.5946, idxSet=PAD,Addr,POI,Geo), then the
 * keyless Photon/OSM fallback so coverage never depends on one provider.
 */
export async function searchPlaces(q: string, signal?: AbortSignal): Promise<Place[]> {
  const query = q.trim();
  if (query.length < 2) return [];

  const tt = await fetchTomTomSearch(query, getTomTomKey(), BLR_CENTER, 8).catch(() => []);
  if (tt.length > 0 && !signal?.aborted) {
    const seen = new Set<string>();
    const out: Place[] = [];
    for (const p of tt) {
      const key = `${p.name}|${p.detail}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id: `tt${p.coord[0]}-${p.coord[1]}`, name: p.name, detail: p.detail || "Karnataka", coord: p.coord, kind: "TomTom" });
    }
    return out.sort((a, b) => haversine(a.coord, BLR_CENTER) - haversine(b.coord, BLR_CENTER)).slice(0, 8);
  }
  return photonSearch(q, signal);
}

/**
 * Photon autocomplete, strictly biased to Bengaluru:
 *  - lat/lon bias (12.9716, 77.5946) with high location_bias_scale
 *  - bounding box clipped to the greater Bengaluru area
 */
async function photonSearch(q: string, signal?: AbortSignal): Promise<Place[]> {
  const query = q.trim();
  if (query.length < 2) return [];
  const params = new URLSearchParams({
    q: query,
    lat: String(BLR_CENTER[1]),
    lon: String(BLR_CENTER[0]),
    limit: "12",
    lang: "en",
    bbox: BLR_BBOX,
    location_bias_scale: "0.8",
    zoom: "14",
  });
  const res = await fetch(`${PHOTON}?${params}`, { signal });
  if (!res.ok) throw new Error(`Photon ${res.status}`);
  const json = await res.json();
  const out: (Place & { tier: number })[] = [];
  const seen = new Set<string>();
  for (const f of json.features ?? []) {
    const p = f.properties ?? {};
    const coord: LngLat = f.geometry.coordinates;
    const name: string = p.name || p.street || p.locality || p.district || "Unnamed";
    const parts = [p.street && p.street !== name ? p.street : null, p.locality, p.district, p.city, p.postcode]
      .filter(Boolean)
      .filter((v, i, a) => a.indexOf(v) === i && v !== name);
    const detail = parts.join(", ") || "Bengaluru";
    const key = `${name}|${detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = String(p.osm_value || p.type || "").replace(/_/g, " ");
    out.push({ id: `${p.osm_type}${p.osm_id}`, name, detail, coord, kind, tier: tier(String(p.osm_key || ""), String(p.osm_value || "")) });
  }
  // Stable sort: tier first, Photon's relevance (already Bengaluru-biased) within a tier.
  return out
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.tier - b.p.tier || a.i - b.i)
    .slice(0, 8)
    .map(({ p }) => p);
}

export async function reverseGeocode(coord: LngLat): Promise<string> {
  try {
    const params = new URLSearchParams({ lat: String(coord[1]), lon: String(coord[0]), lang: "en" });
    const res = await fetch(`https://photon.komoot.io/reverse?${params}`);
    const json = await res.json();
    const p = json.features?.[0]?.properties;
    if (!p) return `${coord[1].toFixed(5)}, ${coord[0].toFixed(5)}`;
    return [p.name, p.street, p.locality || p.district].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(", ");
  } catch {
    return `${coord[1].toFixed(5)}, ${coord[0].toFixed(5)}`;
  }
}
