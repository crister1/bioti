/**
 * Prevent overlapping async executions of the same lifecycle monitor.
 * A skipped tick is safe: the active run will process the persisted state.
 */
export function createAsyncRunGuard() {
  let running = false;
  return async function run<T>(task: () => Promise<T>): Promise<T | undefined> {
    if (running) return undefined;
    running = true;
    try {
      return await task();
    } finally {
      running = false;
    }
  };
}
