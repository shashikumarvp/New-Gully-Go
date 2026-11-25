import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "@tomickigrzegorz/leaflet-rotate";
import { BLR_CENTER, type LngLat } from "../lib/geo";
import { bikePuckMarkup } from "../lib/puck";
import { ratioColor } from "../lib/traffic";
import type { Route } from "../lib/valhalla";

interface Props {
  routes: Route[];
  active: Route | null;
  start: LngLat | null;
  dest: LngLat | null;
  gps: LngLat | null;
  bike: { coord: LngLat; heading: number } | null;
  navigating: boolean;
  following: boolean;
  onPick: (id: string) => void;
  onPan: () => void;
}

const latLng = (c: LngLat): L.LatLngExpression => [c[1], c[0]];

function pin(color: string, letter: string) {
  return L.divIcon({
    className: "",
    html: `<div class="pin" style="--pin:${color}"><div class="pin-head">${letter}</div><div class="pin-tail"></div></div>`,
    iconSize: [30, 42],
    iconAnchor: [15, 42],
  });
}

export default function LeafletFallback(p: Props) {
  const elRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const linesRef = useRef<L.LayerGroup | null>(null);
  const markersRef = useRef<L.LayerGroup | null>(null);
  const bikeRef = useRef<L.Marker | null>(null);
  const [tileStatus, setTileStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const callbacks = useRef({ onPan: p.onPan, onPick: p.onPick });
  callbacks.current = { onPan: p.onPan, onPick: p.onPick };

  useEffect(() => {
    if (!elRef.current) return;
    const map = L.map(elRef.current, {
      zoomControl: false, attributionControl: true, preferCanvas: false,
      rotate: true, rotateControl: false, dragRotate: false, touchRotate: false, shiftKeyRotate: false,
    })
      .setView(latLng(BLR_CENTER), 12);
    mapRef.current = map;
    linesRef.current = L.layerGroup().addTo(map);
    markersRef.current = L.layerGroup().addTo(map);
    map.on("dragstart", () => callbacks.current.onPan());
    const onZoom = (event: Event) => map.setZoom(map.getZoom() + (event as CustomEvent<number>).detail);
    window.addEventListener("gullygo:zoom", onZoom);

    let disposed = false;
    let provider = 0;
    let failures = 0;
    let watchdog = 0;
    let layer: L.TileLayer | null = null;
    // OSM raster is keyless even at navigation zoom. The prior CARTO raster
    // endpoint returned "API KEY REQUIRED" watermarks at zoom 17.
    const urls = ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"];
    const load = () => {
      if (disposed) return;
      if (layer) map.removeLayer(layer);
      if (provider >= urls.length) {
        setTileStatus("unavailable");
        return;
      }
      failures = 0;
      setTileStatus("loading");
      layer = L.tileLayer(urls[provider], {
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap contributors",
      });
      layer.on("tileload", () => {
        window.clearTimeout(watchdog);
        setTileStatus("ready");
        failures = 0;
      });
      layer.on("tileerror", () => {
        if (++failures >= 4) {
          window.clearTimeout(watchdog);
          provider++;
          load();
        }
      });
      layer.addTo(map);
      watchdog = window.setTimeout(() => {
        provider++;
        load();
      }, 9000);
    };
    load();
    window.setTimeout(() => map.invalidateSize(), 50);
    return () => {
      disposed = true;
      window.clearTimeout(watchdog);
      window.removeEventListener("gullygo:zoom", onZoom);
      map.remove();
      mapRef.current = null;
    };
  }, [p.navigating]);

  useEffect(() => {
    const map = mapRef.current;
    const group = linesRef.current;
    if (!map || !group) return;
    group.clearLayers();
    for (const route of p.routes) {
      if (route.id === p.active?.id) continue;
      L.polyline(route.coords.map(latLng), { color: route.profile.color, weight: 5, opacity: 0.8 })
        .on("click", () => callbacks.current.onPick(route.id))
        .addTo(group);
    }
    if (p.active) {
      L.polyline(p.active.coords.map(latLng), { color: p.navigating ? "#20a6ff" : p.active.profile.color, weight: p.navigating ? 18 : 11, opacity: 0.95 }).addTo(group);
      for (const segment of p.active.segments) {
        L.polyline(segment.coords.map(latLng), { color: p.navigating ? "#1172ff" : ratioColor(segment.ratio), weight: p.navigating ? 11 : 7 }).addTo(group);
      }
    }
    if (!p.navigating && p.routes.length) {
      const bounds = L.latLngBounds(p.routes.flatMap((r) => r.coords.map(latLng)));
      const mobile = window.innerWidth < 768;
      map.fitBounds(bounds, {
        paddingTopLeft: mobile ? [30, 40] : [420, 70],
        paddingBottomRight: mobile ? [50, Math.min(window.innerHeight * 0.6, 420)] : [70, 70],
        maxZoom: 16,
        animate: false,
      });
    }
  }, [p.routes, p.active, p.navigating]);

  useEffect(() => {
    const group = markersRef.current;
    if (!group) return;
    group.clearLayers();
    if (p.gps) L.marker(latLng(p.gps), { icon: L.divIcon({ className: "", html: '<div class="gps-dot"><span class="gps-pulse"></span><span class="gps-core"></span></div>', iconSize: [22, 22], iconAnchor: [11, 11] }) }).addTo(group);
    if (p.start) L.marker(latLng(p.start), { icon: pin("#38bdf8", "A") }).addTo(group);
    if (p.dest) L.marker(latLng(p.dest), { icon: pin("#f43f5e", "B") }).addTo(group);
  }, [p.gps, p.start, p.dest, p.navigating]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !p.navigating || !p.bike) {
      bikeRef.current?.remove();
      bikeRef.current = null;
      return;
    }
    const icon = L.divIcon({
      className: "",
      html: bikePuckMarkup(64),
      iconSize: [64, 64],
      iconAnchor: [32, 32],
    });
    if (!bikeRef.current) bikeRef.current = L.marker(latLng(p.bike.coord), { icon, interactive: false, zIndexOffset: 1000 }).addTo(map);
    else bikeRef.current.setLatLng(latLng(p.bike.coord)).setIcon(icon);
    // Heading-up is independent of follow/pan: the route ahead stays at the top.
    map.setHeading(p.bike.heading);
    if (p.following) map.setView(latLng(p.bike.coord), 17, { animate: false });
  }, [p.bike, p.navigating, p.following]);

  return (
    <div className={`absolute inset-0 z-[1] ${p.navigating ? "nav-fallback-map bg-[#0b192d]" : "bg-[#f6f3ed]"}`}>
      <div ref={elRef} className="absolute inset-0" aria-label="Basic street map" />
      {tileStatus !== "ready" && (
        <div className="pointer-events-none absolute inset-0 z-[500] flex items-center justify-center">
          <div className="pointer-events-auto max-w-[280px] rounded-xl bg-[#0b1220] px-5 py-3 text-center text-xs text-white shadow-xl">
            {tileStatus === "loading" ? "Loading basic street map..." : "Map tiles are blocked. Directions remain available."}
          </div>
        </div>
      )}
    </div>
  );
}