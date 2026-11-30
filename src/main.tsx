import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import ErrorBoundary from "./components/ErrorBoundary";

// Tell the HTML boot watchdog (index.html) that the app is up, so it never
// shows the blank-page fallback once the app has successfully mounted.
(window as unknown as { __gullygo_booted?: boolean }).__gullygo_booted = true;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
