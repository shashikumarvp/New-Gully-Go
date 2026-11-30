import { useState } from "react";
import { fmtDist, fmtEta } from "../lib/geo";
import type { Route } from "../lib/valhalla";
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
  paused: boolean;
  heading: number;
  onExit: () => void;
  onRecenter: () => void;
  onDemo: () => void;
  onPause: () => void;
  onZoom: (delta: number) => void;
  voiceOn: boolean;
  onToggleVoice: () => void;
  mapTheme: "night" | "day";
  onToggleTheme: () => void;
}

export default function NavOverlay(p: Props) {
  const [stepsOpen, setStepsOpen] = useState(false);
  const { s, route } = p;
  const maneuvers = route?.maneuvers ?? [];
  const title = s.nextInstruction.replace(/\.$/, "").replace(/ onto .*/i, "").replace(/ on to .*/i, "") || "Follow the route";
  const nextRoad = s.nextRoad || "Continue on the route";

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
        <button onClick={p.onToggleTheme} aria-label={p.mapTheme === "night" ? "Switch to day map" : "Switch to night map"} title={p.mapTheme === "night" ? "Day map" : "Night map"} className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/20 bg-[#071323]/90 text-amber-200 shadow-lg backdrop-blur-lg">
          {p.mapTheme === "night" ? <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg> : <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" /></svg>}
        </button>
      </div>

      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-2.5 text-white" style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 9px)" }}>
        <div className="pointer-events-auto w-full max-w-[620px] space-y-1.5">
          {/* Full-screen turn-by-turn: the 5-route drawer is hidden here. Route
              changes happen automatically (predictive gully rerouting / off-route). */}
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