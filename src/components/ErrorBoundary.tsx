import { Component, type ReactNode } from "react";

interface State {
  hasError: boolean;
  message?: string;
}

/**
 * Last line of defence: any unexpected render error is caught here and shown as a
 * friendly, recoverable screen (with a reload) instead of a blank page. Errors are
 * also logged to the console so they can be diagnosed.
 */
export default class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(err: unknown): State {
    const message = err instanceof Error ? err.message : String(err);
    return { hasError: true, message };
  }

  componentDidCatch(err: unknown) {
    // eslint-disable-next-line no-console
    console.error("[GullyGo] Uncaught error:", err);
  }

  reload = () => window.location.reload();

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div
        className="fixed inset-0 z-[100] flex items-center justify-center bg-[#0b1220] p-6"
        style={{ fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif" }}
      >
        <div className="w-full max-w-sm rounded-2xl border border-white/15 bg-white/5 p-6 text-center text-white shadow-2xl">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-500/20 text-2xl">
            ⚠️
          </div>
          <h1 className="mb-1 text-lg font-bold">Something went wrong</h1>
          <p className="mb-4 text-sm text-slate-400">
            The map hit an unexpected error. Reloading usually fixes it — your ride isn't lost.
          </p>
          <button
            onClick={this.reload}
            className="w-full rounded-xl bg-lime-400 py-3 text-sm font-bold text-black active:scale-[0.98]"
          >
            Reload GullyGo
          </button>
          {this.state.message && (
            <p className="mt-4 max-h-16 overflow-auto break-words rounded-lg bg-black/30 p-2 text-left text-[11px] text-slate-500">
              {this.state.message}
            </p>
          )}
        </div>
      </div>
    );
  }
}
