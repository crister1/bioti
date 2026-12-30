import type { BacktestOptions } from "./backtest";

type Request = { id: number; options: BacktestOptions };
const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage: (message: unknown) => void;
};

workerScope.onmessage = (event: MessageEvent<Request>) => {
  const { id, options } = event.data;
  // Defer loading the backtest dependency graph until the worker has finished
  // bootstrapping. This avoids eager module-evaluation TDZ failures in bundled
  // worker chunks while keeping all CPU-heavy work off the UI thread.
  void (async () => {
    try {
      const { runBacktest } = await import("./backtest");
      const result = runBacktest(options);
      workerScope.postMessage({ id, result });
    } catch (error) {
      workerScope.postMessage({
        id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  })();
};
