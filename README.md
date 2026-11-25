# GullyGo

Static Bengaluru two-wheeler navigation PWA. No app server is needed. Routing, geocoding and map imagery require an internet connection; live traffic additionally requires a TomTom key entered in the app.

## Publish to GitHub Pages (step by step)

1. Create a repository under `shashikumarvp` and upload **all project files** — including `.github/workflows/deploy.yml`, `public/`, `src/` — with the default branch set to **`main`**.
2. In **Settings → Actions → General workflow permissions**, select **Read and write permissions** (the deploy needs to write). If the Actions tab says it's disabled, enable it.
3. Push to `main` (or run **Actions → "Deploy to GitHub Pages" → Run workflow**) and **wait for the green check** to finish.
4. In **Settings → Pages → Build and deployment**, pick **one** of these two (both work now):
   - **Easiest:** Source **Deploy from a branch** → Branch **`gh-pages`** → Folder **`/ (root)`**. The workflow publishes the built site to that branch for you.
   - Or: Source **GitHub Actions**.
5. Open `https://shashikumarvp.github.io/<repo>/` (with the trailing slash) and **hard-reload** (Shift + Cmd + R).

The app is a single-file build with relative `./` PWA assets and hash routing, so no Vite `base` or repo-name edits are needed. Test locally with `npm install && npm run build && npm run preview`.

## If the GitHub Pages site is blank

A blank (or "GullyGo didn't start") page means Pages is serving the **source** instead of the built app, or the deploy hasn't finished yet. In order:

1. **Actions tab:** the "Deploy to GitHub Pages" run must be **green**. If it's red, open it and read the error. If it never ran, push to `main` or trigger it manually.
2. **Settings → Pages:** set Source to **Deploy from a branch → `gh-pages` → `/ (root)`**, or to **GitHub Actions**. Do **not** use the `main` branch — that serves the raw source, which is blank.
3. **Hard-reload** (Shift + Cmd + R) so a cached page doesn't linger.

The page now shows a diagnostic card with these exact steps instead of a blank screen.

## Build time

The build inlines the entire app — MapLibre, its worker, Leaflet and the leaflet-rotate plugin — into one `index.html` so it can be dropped on any GitHub Pages subpath with zero asset-path or CORS issues. `npm run build` finishes in a few seconds locally; the GitHub Actions run (install + build + upload) is typically under a minute. If a build seems stuck, it is the dependency install, not the bundle.

## If an installed iPhone app shows an old screen

Wait for the deployment workflow to finish. Open the site's URL in Safari while online; once the new service worker activates, **Update now** appears when you are not navigating. If the old version remains, close the PWA, remove its Home Screen icon, clear the website data for the Pages site in iPhone Settings, reload the new URL in Safari, and add it to the Home Screen again. Do not clear data during an active ride.

The app uses OpenFreeMap's keyless dark vector street map with a keyless OpenStreetMap raster fallback. If WebGL cannot run, it uses a rotatable Leaflet street map instead. Both navigation renderers stay course-up: the rider's moving GPS heading points toward the top of the screen. If tiles are blocked, turn-by-turn guidance and Exit remain available. A persistent failure on both providers indicates a network, VPN, or content-blocker problem.
