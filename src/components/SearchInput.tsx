import { useEffect, useRef, useState } from "react";
import { searchPlaces, type Place } from "../lib/photon";

interface Props {
  label: string;
  value: string;
  placeholder: string;
  dotClass: string;
  onChange: (v: string) => void;
  onSelect: (p: Place) => void;
  onClear: () => void;
  onUseGps?: () => void;
}

export default function SearchInput({ label, value, placeholder, dotClass, onChange, onSelect, onClear, onUseGps }: Props) {
  const [results, setResults] = useState<Place[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDoc = (e: MouseEvent | TouchEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("touchstart", onDoc);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("touchstart", onDoc);
    };
  }, []);

  const handleChange = (v: string) => {
    onChange(v);
    window.clearTimeout(timer.current);
    abortRef.current?.abort();
    if (v.trim().length < 2) {
      setResults([]);
      setOpen(false);
      return;
    }
    setLoading(true);
    timer.current = window.setTimeout(async () => {
      const ac = new AbortController();
      abortRef.current = ac;
      try {
        const r = await searchPlaces(v, ac.signal);
        if (!ac.signal.aborted) {
          setResults(r);
          setOpen(true);
        }
      } catch {
        /* ignore aborted */
      } finally {
        if (!ac.signal.aborted) setLoading(false);
      }
    }, 220);
  };

  return (
    <div ref={wrapRef} className="relative">
      <label className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">{label}</label>
      <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2.5 focus-within:border-lime-400/60 focus-within:bg-white/10 transition">
        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${dotClass}`} />
        <input
          value={value}
          onChange={(e) => handleChange(e.target.value)}
          onFocus={() => results.length && setOpen(true)}
          placeholder={placeholder}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-[15px] text-white placeholder:text-slate-500 outline-none"
        />
        {loading && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-500 border-t-lime-400" />}
        {value && !loading && (
          <button onClick={onClear} className="text-slate-400 hover:text-white" aria-label="Clear">
            ✕
          </button>
        )}
        {onUseGps && !value && (
          <button onClick={onUseGps} title="Use my location" className="text-sky-300 hover:text-white text-sm" aria-label="Use GPS">
            ◎
          </button>
        )}
      </div>
      {open && results.length > 0 && (
        <ul className="absolute z-50 mt-1 max-h-64 w-full overflow-auto rounded-xl border border-white/10 bg-[#0f1a2e]/95 shadow-2xl backdrop-blur-xl">
          {results.map((r) => (
            <li key={r.id}>
              <button
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onSelect(r);
                  setOpen(false);
                }}
                className="flex w-full items-start gap-3 px-3 py-2.5 text-left hover:bg-white/10"
              >
                <span className="mt-0.5 text-slate-500">📍</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-white">{r.name}</span>
                  <span className="block truncate text-xs text-slate-400">{r.detail}</span>
                </span>
                {r.kind && <span className="max-w-[84px] shrink-0 truncate text-[10px] capitalize text-slate-500">{r.kind}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
