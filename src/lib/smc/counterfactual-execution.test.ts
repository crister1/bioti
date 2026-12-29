import { describe, expect, it } from "vitest";
import type { BacktestNoFillReport } from "./backtest";
import type { Candle } from "./types";
import { compareCounterfactualExecution, summarizeCounterfactual } from "./counterfactual-execution";

const bar = (ts: number, open: number, high: number, low: number, close = open): Candle =>
  ({ ts, open, high, low, close, volume: 10 });

const report = (overrides: Partial<BacktestNoFillReport> = {}): BacktestNoFillReport => ({
  status: "NO_FILL", ts: 1, direction: "LONG", entry: 100, sl: 90, tp1: 115, tp: 145,
  confluenceScore: 100, confluenceModules: [], setupModel: "SETUP_1_INDUCED_OB",
  poiType: "DECISIONAL", htfPdQualified: true, entryFibPercent: 20, entryPdZone: "DISCOUNT",
  entryPdQualified: true, htfProtectedLevel: 90, htfExternalBoundary: 145, htfEquilibrium: 117.5,
  htfPdResult: "NO FILL", poiHigh: 102, poiLow: 98, ltfConfirmation: "CHOCH",
  closestMissPrice: 103, closestMissDistance: 3, closestMissTs: 2,
  closestMissDistancePct: 3, closestMissDistanceR: 0.3, closestMissApproach: "EXPECTED_SIDE",
  noFillReason: "TP2_BEFORE_ENTRY", ...overrides,
});

const lowCosts = { spreadBps: 0, slippageBps: 0, feeRate: 0, minimumR: 1 };

describe("counterfactual execution research", () => {
  it("keeps adaptive execution from filling on the candle that revealed the closest approach", () => {
    const result = compareCounterfactualExecution(report(), [
      bar(1, 104, 105, 103), bar(2, 104, 106, 103),
    ], false, lowCosts);
    expect(result.models.ADAPTIVE_LIMIT.outcome).toBe("NO_FILL");
    expect(result.models.ADAPTIVE_LIMIT.entryTs).toBe(2);
  });

  it("replays a repriced limit only on later candles and applies the 1R minimum gate", () => {
    const result = compareCounterfactualExecution(report(), [
      bar(1, 104, 105, 103), bar(2, 104, 106, 103), bar(3, 104, 146, 102),
    ], false, lowCosts);
    expect(result.models.ADAPTIVE_LIMIT.outcome).toBe("TP2");
    expect(result.models.ADAPTIVE_LIMIT.entryTs).toBe(3);
    expect(result.models.ADAPTIVE_LIMIT.netR).toBeGreaterThan(0);
  });


  it("accepts an executable entry that meets 1:1 R:R even when it is below 3:1", () => {
    const result = compareCounterfactualExecution(report(), [
      bar(1, 104, 105, 103), bar(2, 117.5, 118, 117), bar(3, 118, 146, 117),
    ], false, { spreadBps: 0, slippageBps: 0, feeRate: 0, minimumR: 1 });
    expect(result.models.NEXT_CANDLE_MARKET.outcome).toBe("TP2");
    expect(result.models.NEXT_CANDLE_MARKET.entry).toBe(117.5);
  });
\n  it("uses the next candle open for market entry, not its later low or high", () => {
    const result = compareCounterfactualExecution(report(), [
      bar(1, 104, 105, 103), bar(2, 102, 106, 101), bar(3, 110, 146, 109),
    ], false, lowCosts);
    expect(result.models.NEXT_CANDLE_MARKET.entry).toBe(102);
    expect(result.models.NEXT_CANDLE_MARKET.entryTs).toBe(2);
  });

  it("uses conservative stop-first resolution when one post-entry candle spans SL and TP2", () => {
    const result = compareCounterfactualExecution(report(), [
      bar(1, 104, 105, 103), bar(2, 102, 106, 101), bar(3, 100, 146, 89),
    ], false, lowCosts);
    expect(result.models.NEXT_CANDLE_MARKET.outcome).toBe("SL");
  });

  it("does not apply the fast-timeframe TP1 exit rule to slow timeframes", () => {
    const candles = [bar(1, 104, 105, 103), bar(2, 102, 106, 101), bar(3, 110, 120, 109), bar(4, 120, 146, 119)];
    const slow = compareCounterfactualExecution(report(), candles, false, lowCosts);
    const fast = compareCounterfactualExecution(report(), candles, true, lowCosts);
    expect(slow.models.NEXT_CANDLE_MARKET.outcome).toBe("TP2");
    expect(fast.models.NEXT_CANDLE_MARKET.outcome).toBe("TP1");
  });

  it("summarizes filled outcomes and net-R metrics independently by execution model", () => {
    const results = [compareCounterfactualExecution(report(), [
      bar(1, 104, 105, 103), bar(2, 102, 106, 101), bar(3, 110, 146, 109),
    ], false, lowCosts)];
    const summary = summarizeCounterfactual(results) as Record<string, { setups: number; filled: number }>;
    expect(summary.NEXT_CANDLE_MARKET.setups).toBe(1);
    expect(summary.NEXT_CANDLE_MARKET.filled).toBe(1);
    expect(summary.ORIGINAL_LIMIT.filled).toBe(0);
  });
});
