import { useState } from "react";
import { fmtDist, fmtDur, fmtEta } from "../lib/geo";
import type { Route, RouteKind } from "../lib/valhalla";
import ManeuverIcon from "./ManeuverIcon";

export interface NavState {
  nextIdx: number;
  nextType: number;
  nextInstruction: string;
  nextRoad: string;
  distToTurn: number;
  remainingDist: number;
  remainingTime: number;
  speedKmh: number;
  following: boolean;
  rerouting: boolean;
  notice: string | null;
  /** Estimated extra minutes caused by congestion in the next 3 minutes, if any. */
  trafficAhead: number | null;
  gpsOk: boolean;
  demo: boolean;
}

interface Props {
  s: NavState;
  route: Route | null;
  routes: Route[];
  paused: boolean;
  heading: number;
  onExit: () => void;
  onRecenter: () => void;
  onDemo: () => void;
  onPickRoute: (kind: RouteKind) => void;
  onPause: () => void;
  onZoom: (delta: number) => void;
  voiceOn: boolean;
  onToggleVoice: () => void;
}

const ORDER: RouteKind[] = ["fastest", "shortest", "gully", "balanced", "lowtraffic"];
const SHORT: Record<RouteKind, string> = {
  fastest: "Fastest", shortest: "Shortest", gully: "Gully", balanced: "Balanced", lowtraffic: "Low Traffic",
};

function routeSymbol(kind: RouteKind) {
  switch (kind) {
    case "fastest": return "M13 2 5 13h6l-1 9 9-12h-6l1-8Z";
    case "shortest": return "M5 21 9 3m10 18L15 3M12 21V3";
    case "gully": return "M3 5c4 0 4 4 8 4s4-4 10-4M3 19c4 0 4-4 8-4s4 4 10 4M12 9v6";
    case "balanced": return "M12 3v18M5 8h14M6 8l-3 6h6l-3-6Zm12 0-3 6h6l-3-6Z";
    case "lowtraffic": return "M20 4C9 4 4 9 4 16a4 4 0 0 0 4 4c7 0 12-5 12-16ZM5 19c3-5 7-7 12-9";
  }
}

export default function NavOverlay(p: Props) {
  const [stepsOpen, setStepsOpen] = useState(false);
  const { s, route } = p;
  const maneuvers = route?.maneuvers ?? [];
  const title = s.nextInstruction.replace(/\.$/, "").replace(/ onto .*/i, "").replace(/ on to .*/i, "") || "Follow the route";
  const nextRoad = s.nextRoad || "Continue on the route";
  const orderedRoutes = ORDER.map((kind) => p.routes.find((r) => r.kind === kind)).filter((r): r is Route => !!r);

  return (
    <>
      <div className="pointer-events-none fixed inset-x-0 top-0 z-40 flex flex-col items-center px-3 text-white" style={{ paddingTop: "env(safe-area-inset-top)" }}>
        <div className="pointer-events-auto flex w-full max-w-[620px] items-center justify-between bg-[#071323]/95 px-3 py-2.5 backdrop-blur-xl sm:rounded-b-xl">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#0d6cf7] text-lg font-black italic text-white">G</span>
            <span><strong className="block text-base leading-none tracking-tight">Gully<span className="text-[#4da7ff]">Go</span></strong><small className="block pt-1 text-[9px] uppercase tracking-[.16em] text-slate-400">Bengaluru navigation</small></span>
          </div>
          <span className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
            <span className={`h-2 w-2 rounded-full ${s.gpsOk ? "bg-emerald-400" : "bg-amber-400"}`} />
            {s.demo ? "Demo ride" : s.gpsOk ? "Live GPS" : "GPS pending"}
          </span>
        </div>

        <div data-testid="nav-banner" className="pointer-events-auto mt-2 w-full max-w-[620px] overflow-hidden rounded-[22px] border border-[#438dff] bg-[#061b45]/95 shadow-[0_8px_32px_rgba(0,45,144,.5),inset_0_0_22px_rgba(28,107,255,.25)] backdrop-blur-xl">
          <div className="flex min-h-[96px] items-stretch gap-3 p-2.5 sm:min-h-[120px] sm:gap-4 sm:p-3.5">
            <div className="flex w-[82px] shrink-0 items-center justify-center rounded-[17px] border border-cyan-300/70 bg-gradient-to-br from-[#007fff] to-[#063dc6] text-white shadow-[inset_0_2px_12px_rgba(255,255,255,.25),0_0_16px_rgba(29,125,255,.45)] sm:w-[106px]">
              <ManeuverIcon type={s.nextType} size={58} strokeWidth={2.8} />
            </div>
            <button onClick={() => setStepsOpen((v) => !v)} aria-label="Show upcoming turns" aria-expanded={stepsOpen} className="min-w-0 flex-1 py-1 text-left">
              <strong className="block truncate text-[22px] leading-tight font-extrabold sm:text-[29px]">{title}</strong>
              <span className="block text-[27px] leading-none font-extrabold tabular-nums text-white sm:text-[34px]">{s.distToTurn < 20 ? "now" : `in ${fmtDist(s.distToTurn)}`}</span>
              <span className="mt-1.5 block truncate border-t border-white/20 pt-1.5 text-[12px] font-semibold text-slate-200 sm:text-sm">{nextRoad}</span>
            </button>
            <div className="flex shrink-0 flex-col items-end justify-between border-l border-white/15 pl-2 sm:pl-3">
              <button onClick={p.onToggleVoice} title={p.voiceOn ? "Mute voice" : "Enable voice"} aria-label={p.voiceOn ? "Mute voice" : "Enable voice"} className={`rounded-lg bg-white/10 p-2 ${p.voiceOn ? "text-white" : "text-slate-400"}`}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z" />{p.voiceOn ? <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" /> : <path d="m22 9-6 6M16 9l6 6" />}</svg>
              </button>
              <span className="text-[10px] text-blue-200">{stepsOpen ? "Close" : "Steps"}</span>
            </div>
          </div>
          {stepsOpen && (
            <ol className="max-h-[35vh] overflow-y-auto border-t border-white/15 bg-[#08172e]">
              {maneuvers.slice(s.nextIdx).map((m, i) => <li key={`${m.begin_shape_index}-${i}`} className="flex items-center gap-3 border-b border-white/5 px-4 py-2.5 text-sm"><span className="text-blue-400"><ManeuverIcon type={m.type} size={22} /></span><span className="min-w-0 flex-1">{m.instruction}</span><span className="shrink-0 text-xs text-slate-400">{i ? fmtDist(m.length * 1000) : fmtDist(s.distToTurn)}</span></li>)}
            </ol>
          )}
        </div>
        {(s.notice || s.rerouting || !s.gpsOk || p.paused) && <div className="pointer-events-auto mt-2 flex items-center gap-2 rounded-full bg-[#081629]/95 px-3 py-1.5 text-xs text-white shadow-lg">
          <span>{p.paused ? "Navigation paused" : s.rerouting ? "Finding a clearer route..." : s.notice || "Waiting for GPS"}</span>
          {!s.gpsOk && !s.demo && <button data-testid="demo-ride" onClick={p.onDemo} className="font-bold text-blue-300">Run demo ride</button>}
        </div>}
        {/* Live 3-minute look-ahead: congestion detected on the route ahead */}
        {s.trafficAhead !== null && (
          <div data-testid="traffic-ahead" className="pointer-events-auto mt-2 flex items-center gap-2 rounded-full border border-red-400/40 bg-gradient-to-r from-[#7f1d1d] to-[#991b1b] px-3.5 py-1.5 text-xs font-bold text-white shadow-[0_4px_18px_rgba(239,68,68,0.45)]">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 17h14l-1.5-5.5a2 2 0 0 0-1.9-1.5H8.4a2 2 0 0 0-1.9 1.5L5 17Z" /><path d="M6.5 11 8 6.5h8L17.5 11" /><circle cx="8" cy="17.5" r="1.6" fill="currentColor" /><circle cx="16" cy="17.5" r="1.6" fill="currentColor" /><path d="M10 21h4" /></svg>
            Traffic ahead
            <span className="tabular-nums text-red-200">+{s.trafficAhead} min</span>
            <span className="font-medium text-red-100/80">· watching for a gully detour</span>
          </div>
        )}
      </div>

      <div className="pointer-events-auto fixed right-3 z-40 flex flex-col gap-1.5" style={{ bottom: "calc(env(safe-area-inset-bottom) + 225px)" }}>
        <div className="flex h-10 w-10 items-center justify-center rounded-full border border-white/30 bg-[#071323]/90 shadow-lg" title="Course-up: north rotates as you ride">
          <span className="flex flex-col items-center text-[10px] font-bold leading-none text-white" style={{ transform: `rotate(${-p.heading}deg)` }}><span className="text-[16px] leading-none text-rose-500">▲</span>N</span>
        </div>
        <div className="overflow-hidden rounded-xl border border-white/20 bg-[#071323]/90 text-white shadow-lg backdrop-blur-lg">
          <button onClick={() => p.onZoom(1)} aria-label="Zoom in" className="flex h-10 w-10 items-center justify-center border-b border-white/15 text-2xl">+</button>
          <button onClick={() => p.onZoom(-1)} aria-label="Zoom out" className="flex h-10 w-10 items-center justify-center text-2xl">−</button>
        </div>
        <button onClick={p.onRecenter} aria-label="Recenter map" className={`flex h-10 w-10 items-center justify-center rounded-xl border border-white/20 bg-[#071323]/90 shadow-lg backdrop-blur-lg ${s.following ? "text-sky-300" : "text-white"}`}><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="6" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /></svg></button>
      </div>

      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-2.5 text-white" style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 9px)" }}>
        <div className="pointer-events-auto w-full max-w-[620px] space-y-1.5">
          <div className="flex gap-1 overflow-x-auto rounded-[19px] border border-white/20 bg-[#061321]/95 p-1.5 shadow-2xl backdrop-blur-xl" style={{ scrollbarWidth: "none" }} aria-label="Route alternatives">
            {orderedRoutes.map((r) => <button key={r.kind} data-testid={`nav-route-${r.kind}`} onClick={() => p.onPickRoute(r.kind)} className={`min-w-[68px] flex-1 rounded-[14px] border px-1.5 py-2 text-left transition-colors sm:min-w-0 ${route?.kind === r.kind ? "border-sky-300 bg-gradient-to-b from-[#1265e9] to-[#043a9a] shadow-[inset_0_1px_8px_rgba(255,255,255,.16)]" : "border-white/10 bg-[#122035]/90 hover:bg-[#1a3453]"}`}>
              <span className={`block ${route?.kind === r.kind ? "text-white" : "text-sky-300"}`}><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={routeSymbol(r.kind)} /></svg></span>
              <span className="mt-1 block whitespace-nowrap text-[10px] font-bold">{SHORT[r.kind]}</span>
              <span className="block whitespace-nowrap text-[10px] text-slate-200">{fmtDist(route?.kind === r.kind ? s.remainingDist : r.distance)}</span>
              <span className="block whitespace-nowrap text-[11px] font-bold">{fmtDur(route?.kind === r.kind ? s.remainingTime : r.trafficDuration)}</span>
            </button>)}
          </div>
          <div data-testid="nav-telemetry" className="flex items-center rounded-[18px] border border-white/20 bg-[#071323]/95 px-2 py-2.5 text-center shadow-xl backdrop-blur-xl">
            <div className="min-w-0 flex-1 border-r border-white/20"><span className="block text-[10px] uppercase tracking-wider text-slate-400">ETA</span><strong className="block whitespace-nowrap text-base tabular-nums sm:text-xl">{fmtEta(s.remainingTime)}</strong></div>
            <div className="min-w-0 flex-1 border-r border-white/20"><span className="block text-[10px] uppercase tracking-wider text-slate-400">Remaining</span><strong className="block whitespace-nowrap text-base tabular-nums sm:text-xl">{fmtDist(s.remainingDist)}</strong></div>
            <div className="min-w-0 flex-1"><span className="block text-[10px] uppercase tracking-wider text-slate-400">Speed</span><strong className="block whitespace-nowrap text-base tabular-nums sm:text-xl">{Math.round(s.speedKmh)} <small className="text-[10px] font-medium">km/h</small></strong></div>
          </div>
          <div className="flex gap-2">
            <button data-testid="nav-exit" onClick={p.onExit} className="w-[76px] rounded-2xl border border-white/20 bg-[#16263a]/95 py-2.5 text-sm font-bold">End</button>
            <button onClick={p.onPause} className="flex flex-1 items-center justify-center gap-2 rounded-2xl border border-sky-300/70 bg-[#0868ee] py-2.5 text-sm font-extrabold shadow-[0_0_16px_rgba(0,105,255,.3)]"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">{p.paused ? <path d="m7 3 14 9-14 9V3Z" /> : <path d="M5 3h5v18H5zm9 0h5v18h-5z" />}</svg>{p.paused ? "Resume" : "Pause Navigation"}</button>
            <button onClick={p.onToggleVoice} aria-label={p.voiceOn ? "Mute voice" : "Enable voice"} className="w-[72px] rounded-2xl border border-white/20 bg-[#16263a]/95 py-2.5 text-xs font-bold">{p.voiceOn ? "Voice on" : "Muted"}</button>
          </div>
        </div>
      </div>
    </>
  );
}