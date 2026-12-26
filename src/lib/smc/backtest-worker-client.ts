import type { BacktestOptions, BacktestResult } from "./backtest";

/** A worker that never responds must not leave a scan pending forever. */
export const BACKTEST_WORKER_TIMEOUT_MS = 90_000;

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
    let timeout: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      worker.terminate();
      if (timeout) clearTimeout(timeout);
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
    timeout = setTimeout(
      () => finish(() => reject(new Error(`Backtest worker timed out after ${BACKTEST_WORKER_TIMEOUT_MS}ms`))),
      BACKTEST_WORKER_TIMEOUT_MS,
    );
    worker.postMessage({ id, options });
  });
}
