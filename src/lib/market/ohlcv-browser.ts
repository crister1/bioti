import type { Candle } from "@/lib/smc/types";
import { getOhlcv } from "./ohlcv.functions";
import { fetchDerivCandles } from "./deriv";

type ClientOhlcvRequest = {
  symbol: string;
  timeframe: "M1" | "M5" | "M15" | "M30" | "1H" | "4H" | "1D";
  limit: number;
  assetType?: string;
  pythSymbol?: string;
};

/** Deriv is fetched directly from the browser; other providers keep the existing server-function path. */
export async function getOhlcvClient({ data }: { data: ClientOhlcvRequest }): Promise<{ source: string; candles: Candle[] }> {
  if (data.assetType === "synthetic") {
    const candles = await fetchDerivCandles(data.symbol, data.timeframe, data.limit);
    return { source: candles.length ? "deriv" : "none", candles };
  }
  return getOhlcv({ data });
}
