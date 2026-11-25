/* GullyGo service worker
 * - App shell: network-first, cache fallback (offline launch from Home Screen)
 * - Map tiles / glyphs / sprites: cache-first (immutable), bounded
 * - Map style + TileJSON: network-first (they point at versioned tile URLs, so must stay fresh)
 * - Routing / geocoding / traffic APIs: never intercepted
 */
// Bumping the version forces the service worker to drop any previously cached
// (possibly stale/broken) app shell and tiles on the next load.
const SHELL_CACHE = "gullygo-shell-v5";
const TILE_CACHE = "gullygo-tiles-v5";
const SHELL = ["./", "./index.html", "./manifest.json", "./icons/icon-512.png"];
const MAX_TILES = 800;

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE && k !== TILE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function isMapHost(url) {
  return /(^|\.)openfreemap\.org$/.test(url.hostname) || url.hostname === "tile.openstreetmap.org";
}
function isImmutableMapAsset(url) {
  return /\.(pbf|mvt|png|jpg|jpeg|webp)$/i.test(url.pathname) || /\/(fonts|sprites)\//.test(url.pathname);
}

async function networkFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    const hit = await cache.match(req);
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res && res.ok) {
    cache
      .put(req, res.clone())
      .then(() => trim(cache))
      .catch(() => {});
  }
  return res;
}

async function trim(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await cache.delete(keys[i]);
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  if (isMapHost(url)) {
    e.respondWith(isImmutableMapAsset(url) ? cacheFirst(req, TILE_CACHE) : networkFirst(req, TILE_CACHE));
    return;
  }

  if (url.origin === self.location.origin) {
    e.respondWith(
      networkFirst(req, SHELL_CACHE).catch(async () => {
        const shell = await caches.match("./index.html");
        return shell || Response.error();
      })
    );
  }
  // Everything else (Valhalla, Photon, TomTom) goes straight to the network.
});
