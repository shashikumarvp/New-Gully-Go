import { useEffect, useRef, useState } from "react";
import SearchInput from "./SearchInput";
import ManeuverIcon from "./ManeuverIcon";
import type { Place } from "../lib/photon";
import type { Route, VehicleMode } from "../lib/valhalla";
import { fmtDist, fmtDur, fmtEta } from "../lib/geo";
import { getTomTomKey, setTomTomKey } from "../lib/traffic";
import { getVoiceInfo, speakTest } from "../lib/voice";

interface Props {
  startText: string;
  destText: string;
  setStartText: (v: string) => void;
  setDestText: (v: string) => void;
  onSelectStart: (p: Place) => void;
  onSelectDest: (p: Place) => void;
  onClearStart: () => void;
  onClearDest: () => void;
  onUseGpsStart: () => void;
  locatingStart: boolean;
  hasDestination: boolean;
  vehicle: VehicleMode;
  onVehicleChange: (v: VehicleMode) => void;
  onSwap: () => void;
  routes: Route[];
  activeId: string | null;
  onPick: (id: string) => void;
  loading: boolean;
  error: string | null;
  onStartNav: () => void;
  onSimulate: () => void;
  trafficLive: boolean;
  onKeyChanged: () => void;
  mapTheme: "night" | "day";
  onToggleTheme: () => void;
}

/** Same thresholds as the map overlay, so a route drawn orange is never labelled "clear". */
function CongestionTag({ r }: { r: Route }) {
  const avg = r.segments.reduce((a, s) => a + s.ratio, 0) / Math.max(1, r.segments.length);
  if (r.congestion > 0.25 || avg < 0.45) return <span className="rounded bg-rose-500/20 px-1.5 text-[10px] font-medium text-rose-300">heavy</span>;
  if (avg < 0.75) return <span className="rounded bg-orange-500/20 px-1.5 text-[10px] font-medium text-orange-300">slow</span>;
  return <span className="rounded bg-emerald-500/20 px-1.5 text-[10px] font-medium text-emerald-300">clear</span>;
}

export default function ControlPanel(p: Props) {
  // On phones start collapsed so the map is immediately visible; on desktop the
  // floating panel is compact enough to open. Once a route exists, auto-expand
  // so the options and Start Navigation are one tap away.
  const [expanded, setExpanded] = useState(() => typeof window !== "undefined" && window.innerWidth >= 768);
  const [showKey, setShowKey] = useState(false);
  const [showSteps, setShowSteps] = useState(false);
  const [key, setKey] = useState(getTomTomKey());

  const active = p.routes.find((r) => r.id === p.activeId);
  // Profile names describe the routing strategy; after traffic adjustment a different one can be quickest right now.
  const quickestId = p.routes.length ? p.routes.reduce((a, b) => (b.trafficDuration < a.trafficDuration ? b : a)).id : null;

  // The moment routes arrive (from a collapsed phone sheet) expand it so the
  // 5 options and Start Navigation are visible without another tap.
  const hadRoutes = useRef(false);
  useEffect(() => {
    if (p.routes.length > 0 && !hadRoutes.current) setExpanded(true);
    hadRoutes.current = p.routes.length > 0;
  }, [p.routes.length]);

  return (
    <div
      id="plan-panel"
      className={`pointer-events-auto fixed z-30 flex flex-col overflow-hidden text-white transition-[max-height] duration-300 ease-out
        left-0 right-0 bottom-0 rounded-t-3xl border-t border-white/10 bg-[#0b1220]/95 backdrop-blur-2xl shadow-[0_-10px_40px_rgba(0,0,0,.5)]
        md:left-4 md:right-auto md:top-4 md:bottom-auto md:w-[380px] md:rounded-2xl md:border md:shadow-2xl
        ${expanded ? "max-h-[80vh]" : "max-h-[68px]"} md:max-h-[calc(100vh-2rem)]`}
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      {/* Drag handle (mobile bottom sheet) */}
      <button className="flex w-full shrink-0 flex-col items-center pt-2 pb-1.5 md:hidden" onClick={() => setExpanded((e) => !e)} aria-label="Toggle panel">
        <span className="h-1.5 w-12 rounded-full bg-white/25" />
        {!expanded && (
          <span className="mt-2 pb-2 text-xs text-slate-300">
            {active ? `${active.profile.label} · ${fmtDist(active.distance)} · ${fmtDur(active.trafficDuration)}` : "Tap to plan a ride"}
          </span>
        )}
      </button>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 md:pt-4">
        {/* Header */}
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-lime-400 font-black text-black">G</span>
            <div>
              <div className="text-sm font-bold leading-tight tracking-tight">GullyGo</div>
              <div className="text-[10px] uppercase tracking-widest text-slate-400">Bengaluru · Two-wheeler</div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                p.trafficLive ? "bg-emerald-500/20 text-emerald-300" : "bg-amber-500/20 text-amber-300"
              }`}
              title={p.trafficLive ? "TomTom live traffic" : "No TomTom key — time-of-day estimate"}
            >
              {p.trafficLive ? "LIVE TRAFFIC" : "BASE ETA"}
            </span>
            <button
              onClick={() => setShowKey((s) => !s)}
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 text-slate-300 hover:bg-white/10"
              title="Traffic settings"
              aria-label="Traffic settings"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.8 1.2V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 7 19.4a1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0-1.2-2.8H1a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 2.6 9a1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H7a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
              </svg>
            </button>
            <button
              onClick={p.onToggleTheme}
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 text-slate-300 hover:bg-white/10"
              title={p.mapTheme === "night" ? "Switch to day map" : "Switch to night map"}
              aria-label={p.mapTheme === "night" ? "Switch to day map" : "Switch to night map"}
            >
              {p.mapTheme === "night" ? (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
              ) : (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" /></svg>
              )}
            </button>
          </div>
        </div>

        {/* Vehicle mode */}
        <div className="mb-3 grid grid-cols-2 gap-1.5" role="tablist" aria-label="Vehicle mode">
          <button
            role="tab"
            aria-selected={p.vehicle === "motorcycle"}
            onClick={() => p.onVehicleChange("motorcycle")}
            className={`flex items-center justify-center gap-1.5 rounded-xl border px-2 py-2 text-xs font-semibold transition ${
              p.vehicle === "motorcycle" ? "border-lime-400/60 bg-lime-400/15 text-lime-300" : "border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/[0.07]"
            }`}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="5" cy="17" r="3" />
              <circle cx="19" cy="17" r="3" />
              <path d="M5 17 8 9h4l3 8M8 9 7 7h3" />
              <path d="m13 9 4-3h2" />
            </svg>
            Motorcycle
          </button>
          <button
            role="tab"
            aria-selected={p.vehicle === "bike"}
            onClick={() => p.onVehicleChange("bike")}
            className={`flex items-center justify-center gap-1.5 rounded-xl border px-2 py-2 text-xs font-semibold transition ${
              p.vehicle === "bike" ? "border-lime-400/60 bg-lime-400/15 text-lime-300" : "border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/[0.07]"
            }`}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="5.5" cy="17.5" r="3" />
              <circle cx="18.5" cy="17.5" r="3" />
              <path d="M5.5 17.5 9 10h4l3.5 7.5M9 10 7.5 7H5.5m8.5 10.5L13 7h3l1.5 4" />
            </svg>
            Bicycle
          </button>
        </div>

        {showKey && (
          <div className="mb-3 rounded-xl border border-white/10 bg-white/5 p-3">
            <div className="mb-1 text-[11px] font-semibold text-slate-300">TomTom Traffic API key</div>
            <div className="flex gap-2">
              <input
                value={key}
                onChange={(e) => setKey(e.target.value)}
              placeholder="Live key pre-loaded — paste a different key to override"
              className="min-w-0 flex-1 rounded-lg bg-black/30 px-2 py-1.5 text-xs outline-none"
            />
            <button
              onClick={() => {
                setTomTomKey(key);
                p.onKeyChanged();
                setShowKey(false);
              }}
              className="rounded-lg bg-lime-400 px-3 text-xs font-bold text-black"
            >
              Save
            </button>
          </div>
          <p className="mt-1.5 text-[10px] leading-snug text-slate-500">
            A live TomTom key is pre-loaded, so traffic colours, ETAs and the 3-minute gully look-ahead use real congestion data. Stored only on this device; paste a different key to override.
          </p>
          </div>
        )}

        {/* Voice test — hear the exact voice the turn calls will use. */}
        <div className="mb-3 flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2">
          <span className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M11 5 6 9H2v6h4l5 4V5z" />
              <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
            </svg>
            Voice guidance
            <span className="max-w-[130px] truncate font-normal text-slate-500">{getVoiceInfo()}</span>
          </span>
          <button
            onClick={() => speakTest()}
            className="shrink-0 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-bold text-white hover:bg-white/20"
          >
            ▶ Test voice
          </button>
        </div>

        {/* Inputs */}
        <div className="space-y-2.5">
          <SearchInput
            label="Start"
            value={p.startText}
            placeholder="Start — e.g. Majestic, Indiranagar"
            dotClass="bg-sky-400 ring-4 ring-sky-400/20"
            onChange={p.setStartText}
            onSelect={p.onSelectStart}
            onClear={p.onClearStart}
            onUseGps={p.onUseGpsStart}
          />
          <div className="-my-1 flex justify-end">
            <button onClick={p.onSwap} className="rounded-lg border border-white/10 px-2 py-0.5 text-xs text-slate-300 hover:bg-white/10" title="Swap start and destination">
              ⇅ swap
            </button>
          </div>
          <SearchInput
            label="Destination"
            value={p.destText}
            placeholder="Destination — layout, stage, landmark"
            dotClass="bg-rose-500 ring-4 ring-rose-500/20"
            onChange={p.setDestText}
            onSelect={p.onSelectDest}
            onClear={p.onClearDest}
          />
        </div>

        {p.hasDestination && !p.startText.trim() && (
          <div className="mt-3 flex items-center justify-between gap-3 border-t border-white/10 pt-3">
            <span className="text-xs text-slate-300">Choose a start to see routes</span>
            <button
              type="button"
              onClick={p.onUseGpsStart}
              disabled={p.locatingStart}
              className="shrink-0 rounded-lg bg-sky-400 px-3 py-2 text-xs font-bold text-slate-950 disabled:opacity-60"
            >
              {p.locatingStart ? "Getting location..." : "Use my location"}
            </button>
          </div>
        )}

        {/* Status */}
        {p.loading && (
          <div className="mt-3 flex items-center gap-2 text-xs text-slate-300">
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-600 border-t-lime-400" />
            Computing 5 two-wheeler routes and sampling traffic…
          </div>
        )}
        {p.error && <div className="mt-3 rounded-lg bg-rose-500/15 px-3 py-2 text-xs text-rose-300">{p.error}</div>}

        {/* Routes — horizontal strip on iPhone, list on desktop */}
        {p.routes.length > 0 && (
          <>
            <div className="-mx-4 mt-3 flex snap-x gap-2 overflow-x-auto px-4 pb-1 md:hidden" style={{ scrollbarWidth: "none" }}>
              {p.routes.map((r) => {
                const isActive = r.id === p.activeId;
                return (
                  <button
                    key={r.id}
                    onClick={() => p.onPick(r.id)}
                    className={`min-w-[132px] shrink-0 snap-start rounded-xl border px-3 py-2 text-left transition ${
                      isActive ? "border-white/40 bg-white/10" : "border-white/5 bg-white/[0.03]"
                    }`}
                  >
                    <span className="flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ background: r.profile.color }} />
                      <span className="text-[12px] font-semibold">{r.profile.label}</span>
                    </span>
                    <span className={`mt-1 block text-lg font-extrabold leading-none tabular-nums ${r.id === quickestId ? "text-lime-300" : ""}`}>{fmtDur(r.trafficDuration)}</span>
                    <span className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-400 tabular-nums">
                      {fmtDist(r.distance)} {r.sameAs ? <span className="truncate text-slate-500">= {r.sameAs}</span> : <CongestionTag r={r} />}
                    </span>
                    {r.trafficDelay ? (
                      <span className="mt-1 block text-[10px] font-semibold text-red-300">+{Math.max(1, Math.round(r.trafficDelay / 60))} min in traffic (TomTom)</span>
                    ) : r.trafficLive ? (
                      <span className="mt-1 block text-[10px] font-semibold text-emerald-300">TomTom live · no delay</span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div className="mt-3 hidden space-y-1.5 md:block">
              {p.routes.map((r) => {
                const isActive = r.id === p.activeId;
                return (
                  <button
                    key={r.id}
                    data-testid="route-card"
                    onClick={() => p.onPick(r.id)}
                    className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2 text-left transition ${
                      isActive ? "border-white/30 bg-white/10" : "border-white/5 bg-white/[0.03] hover:bg-white/[0.07]"
                    }`}
                  >
                    <span className="h-8 w-1.5 rounded-full" style={{ background: r.profile.color }} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="whitespace-nowrap text-sm font-semibold">{r.profile.label}</span>
                        <CongestionTag r={r} />
                      </span>
                      <span className="block truncate text-[11px] text-slate-400">
                        {r.id === quickestId && <span className="font-medium text-lime-300">Quickest right now · </span>}
                        {r.sameAs ? `Same path as ${r.sameAs} for this trip` : r.profile.blurb}
                      </span>
                      {r.trafficDelay ? (
                        <span className="mt-0.5 block text-[10px] font-semibold text-red-300">+{Math.max(1, Math.round(r.trafficDelay / 60))} min in traffic (TomTom live)</span>
                      ) : r.trafficLive ? (
                        <span className="mt-0.5 block text-[10px] font-semibold text-emerald-300">TomTom live · no delay</span>
                      ) : null}
                    </span>
                    <span className="text-right">
                      <span className={`block text-sm font-bold tabular-nums ${r.id === quickestId ? "text-lime-300" : ""}`}>{fmtDur(r.trafficDuration)}</span>
                      <span className="block text-[11px] text-slate-400 tabular-nums">
                        {fmtDist(r.distance)} · {fmtEta(r.trafficDuration)}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}

        {/* Actions */}
        {active && (
          <>
            <div className="mt-3 flex gap-2">
              <button
                data-testid="start-nav"
                onClick={p.onStartNav}
                className="flex-1 rounded-xl bg-lime-400 py-3 text-sm font-extrabold text-black shadow-lg shadow-lime-400/20 active:scale-[0.98]"
              >
                ▶ Start Navigation
              </button>
              <button
                data-testid="plan-demo"
                onClick={p.onSimulate}
                className="rounded-xl border border-white/15 px-3.5 py-3 text-xs font-semibold text-slate-200 hover:bg-white/10"
                title="Preview the ride along this route without GPS"
              >
                Demo ride
              </button>
            </div>

            {/* Turn-by-turn directions for the selected route */}
            <button
              data-testid="toggle-steps"
              onClick={() => setShowSteps((s) => !s)}
              className="mt-2.5 flex w-full items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/[0.07]"
              aria-expanded={showSteps}
            >
              <span>
                Turn-by-turn directions <span className="font-normal text-slate-400">· {active.maneuvers.length} steps</span>
              </span>
              <span className={`text-slate-400 transition-transform ${showSteps ? "rotate-180" : ""}`}>▾</span>
            </button>
            {showSteps && (
              <ol className="mt-1.5 divide-y divide-white/5 rounded-xl border border-white/10 bg-black/20">
                {active.maneuvers.map((m, i) => (
                  <li key={i} className="flex items-center gap-3 px-3 py-2">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/10 text-lime-300">
                      <ManeuverIcon type={m.type} size={18} />
                    </span>
                    <span className="min-w-0 flex-1 text-[12.5px] leading-snug text-slate-100">{m.instruction}</span>
                    {m.length > 0 && <span className="shrink-0 text-[11px] tabular-nums text-slate-400">{fmtDist(m.length * 1000)}</span>}
                  </li>
                ))}
              </ol>
            )}
          </>
        )}

        {/* Legend */}
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
          <span className="flex items-center gap-1.5">
            <i className="inline-block h-1.5 w-4 rounded bg-emerald-500" /> free flow
          </span>
          <span className="flex items-center gap-1.5">
            <i className="inline-block h-1.5 w-4 rounded bg-orange-500" /> slow
          </span>
          <span className="flex items-center gap-1.5">
            <i className="inline-block h-1.5 w-4 rounded bg-rose-500" /> heavy
          </span>
          {!p.trafficLive && p.routes.length > 0 && <span className="text-amber-300/80">ETA from Valhalla motorcycle routing. Map colours are time-of-day estimates; add a TomTom key for live data.</span>}
        </div>
      </div>
    </div>
  );
}
