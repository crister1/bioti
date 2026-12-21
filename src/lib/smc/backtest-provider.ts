export interface BacktestProviderStream {
  timeframe: string;
  source: string;
  candleCount: number;
  requestedCount: number;
}

export interface ProviderConsistencyResult {
  valid: boolean;
  provider: string | null;
  diagnostics: string[];
}

/**
 * A multi-timeframe backtest must use one underlying provider for every
 * market-symbol stream. Equal timestamps do not make different venue candles
 * interchangeable. This validates provenance without changing candle data.
 */
export function validateBacktestProviderStreams(
  streams: BacktestProviderStream[],
): ProviderConsistencyResult {
  const diagnostics = streams.map(
    (stream) => `${stream.timeframe} ${stream.source}: ${stream.candleCount}/${stream.requestedCount}`,
  );
  const providers = [...new Set(streams.map((stream) => stream.source))];
  const valid = streams.length > 0 &&
    providers.length === 1 &&
    providers[0] !== "none" &&
    streams.every((stream) => stream.candleCount >= 2);
  return {
    valid,
    provider: valid ? providers[0] : null,
    diagnostics,
  };
}
