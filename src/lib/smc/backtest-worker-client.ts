import type { BacktestOptions, BacktestResult } from "./backtest";

/**
 * Execute the CPU-heavy historical sweep off the UI thread.
 * A dedicated worker per run keeps cancellation and cleanup deterministic.
 */
export function runBacktestInWorker(
  options: BacktestOptions,
  signal?: AbortSignal,
): Promise<BacktestResult> {
  if (typeof Worker === "undefined") {
    return Promise.reject(new Error("Web Workers are unavailable in this environment."));
  }
  if (signal?.aborted) return Promise.reject(new Error("Backtest cancelled."));

  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./backtest.worker.ts", import.meta.url), { type: "module" });
    const id = Date.now();
    let settled = false;

    const cleanup = () => {
      worker.terminate();
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };
    const onAbort = () => finish(() => reject(new Error("Backtest cancelled.")));

    worker.onmessage = (event: MessageEvent<{ id: number; result?: BacktestResult; error?: string }>) => {
      if (event.data.id !== id) return;
      finish(() => {
        if (event.data.error) reject(new Error(event.data.error));
        else if (event.data.result) resolve(event.data.result);
        else reject(new Error("Backtest worker returned an empty result."));
      });
    };
    worker.onerror = (event) => finish(() => reject(new Error(event.message || "Backtest worker failed.")));
    signal?.addEventListener("abort", onAbort, { once: true });
    worker.postMessage({ id, options });
  });
}
