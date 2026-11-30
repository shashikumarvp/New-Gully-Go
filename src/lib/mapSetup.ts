import * as maplibregl from "maplibre-gl";
// MapLibre GL v6 ships its worker as a separate ES module that it normally
// resolves next to the main bundle via `import.meta.url`. This app is built
// into a single index.html (so it can be dropped on any GitHub Pages subpath),
// which means that sibling file does not exist. We inline the worker source
// and hand MapLibre a Blob URL instead — no extra file, no path assumptions.
import workerSource from "maplibre-gl/dist/maplibre-gl-worker.mjs?raw";

let installed = false;

export function installInlineWorker() {
  if (installed) return;
  installed = true;
  try {
    const blob = new Blob([workerSource], { type: "text/javascript" });
    maplibregl.setWorkerUrl(URL.createObjectURL(blob));
  } catch (err) {
    console.warn("[GullyGo] could not install inline map worker", err);
  }
}
