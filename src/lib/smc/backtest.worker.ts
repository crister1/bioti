import { runBacktest, type BacktestOptions } from "./backtest";

type WorkerRequest = { options: BacktestOptions };
type WorkerResponse = { result?: ReturnType<typeof runBacktest>; error?: string };

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse) => void;
};

workerScope.onmessage = (event) => {
  try {
    const result = runBacktest(event.data.options);
    workerScope.postMessage({ result });
  } catch (error) {
    workerScope.postMessage({
      error: error instanceof Error ? error.stack || error.message : String(error),
    });
  }
};
