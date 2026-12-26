import { runBacktest, type BacktestOptions } from "./backtest";

type Request = { id: number; options: BacktestOptions };
const workerScope = self as DedicatedWorkerGlobalScope;

workerScope.onmessage = (event: MessageEvent<Request>) => {
  const { id, options } = event.data;
  try {
    const result = runBacktest(options);
    workerScope.postMessage({ id, result });
  } catch (error) {
    workerScope.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
