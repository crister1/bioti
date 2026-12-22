import { describe, expect, it, vi } from "vitest";
import type { Candle } from "./types";

const processSMCStreamMock = vi.hoisted(() => vi.fn());

vi.mock("./pipeline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pipeline")>();
  return { ...actual, processSMCStream: processSMCStreamMock };
});

import { MATRIX_A, MATRIX_C } from "./matrix";
import { runBacktest } from "./backtest";
import { DealingRangeUnavailableError } from "./institutional-dealing-range";

describe("runBacktest setup diagnostics", () => {
  it("records ATR for a qualified setup without a temporal-dead-zone error", () => {
    const now = Date.now();
    const candles: Candle[] = Array.from({ length: 210 }, (_, index) => ({
      ts: now - (210 - index) * 5 * 60_000,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      volume: 1,
    }));

    processSMCStreamMock.mockReturnValue({
      direction: "LONG",
      entryConservative: 100,
      stopLoss: 98,
      tp1: 102,
      tp2: 104,
      atr14: 1,
      stopAtr14: 1,
      stopAtrTimeframe: "M5",
      spread: 0,
      confluence: { total: 80, threshold: 35, triggered: true, modules: [{ key: "CORE_SMC", label: "Core SMC Engine (Anchor)", max: 35, passed: true, points: 35, detail: "Core SMC passed" }] },
      checklist: [{ key: "htf_bias", label: "HTF bias", passed: true, detail: "aligned" }],
      poi: {
        status: "VALID_PROTECTED",
        label: "Protected Low",
        ob: { high: 101, low: 99, mid: 100, direction: "LONG", ts: 0 },
      },
      ltfTrigger: "SCOB",
      scob: { phase: "PRE_ENTRY", candle1Ts: candles[199].ts },
      choch: { valid: false, validationType: "NONE", message: "not used" },
      liquiditySweep: { swept: true, message: "fixture" },
      htfBias: "LONG",
      mtfBias: "LONG",
      biasTimeframe: "M30",
      biasReason: "fixture",
      counterTrendAllowed: false,
      counterTrendReason: "",
      poiTrack: "DECISIONAL",
      poiOrigin: "HTF",
      setupModel: "SETUP_1_INDUCED_OB",
      setupState: "TRACKING",
      setupLabel: "fixture",
      stopAtrTimeframe: "M5",
    });

    const result = runBacktest({
      symbol: "BTCUSDT",
      matrix: MATRIX_A,
      mode: "strict",
      candles,
      holdWindow: 5,
      fillWindow: 1,
      minNetTargetR: 0.9,
    });

    expect(result.setupDiagnostics).toHaveLength(1);
    expect(result.setupDiagnostics?.[0].atrAtSignal).toBe(1);
  });

  it("skips only candles with unavailable observed dealing ranges and continues the backtest", () => {
    processSMCStreamMock.mockClear();
    const now = Date.now();
    const candles: Candle[] = Array.from({ length: 210 }, (_, index) => ({
      ts: now - (210 - index) * 5 * 60_000,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      volume: 1,
    }));
    processSMCStreamMock.mockImplementation(() => {
      throw new DealingRangeUnavailableError();
    });

    const result = runBacktest({
      symbol: "BTCUSDT",
      matrix: MATRIX_A,
      mode: "strict",
      candles,
      window: 200,
    });

    expect(processSMCStreamMock).toHaveBeenCalledTimes(5);
    expect(result.signalsScored).toBe(0);
    expect(result.skippedDealingRangeCandles).toBe(5);
    expect(result.totalTrades).toBe(0);
  });

  it("ignores the deprecated holding window and tracks the runner through to TP2", () => {
    processSMCStreamMock.mockReset();
    const now = Date.now();
    const candles: Candle[] = Array.from({ length: 210 }, (_, index) => ({
      ts: now - (210 - index) * 5 * 60_000,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      volume: 1,
    }));
    // The trade fills on candle 200. TP2 is printed at 202 and must resolve it,
    // even though the deprecated holdWindow option is set to two candles.
    candles[202] = { ...candles[202], high: 105, close: 104 };

    processSMCStreamMock.mockReturnValue({
      direction: "LONG",
      entryConservative: 100,
      stopLoss: 98,
      tp1: 102,
      tp2: 104,
      atr14: 1,
      stopAtr14: 1,
      stopAtrTimeframe: "M5",
      spread: 0,
      confluence: { total: 80, threshold: 35, triggered: true, modules: [{ key: "CORE_SMC", label: "Core SMC Engine (Anchor)", max: 35, passed: true, points: 35, detail: "Core SMC passed" }] },
      checklist: [{ key: "htf_bias", label: "HTF bias", passed: true, detail: "aligned" }],
      poi: {
        status: "VALID_PROTECTED",
        label: "Protected Low",
        ob: { high: 101, low: 99, mid: 100, direction: "LONG", ts: 0 },
      },
      ltfTrigger: "SCOB",
      scob: { phase: "PRE_ENTRY", candle1Ts: candles[199].ts },
      choch: { valid: false, validationType: "NONE", message: "not used" },
      liquiditySweep: { swept: true, message: "fixture" },
      htfBias: "LONG",
      mtfBias: "LONG",
      biasTimeframe: "M30",
      biasReason: "fixture",
      counterTrendAllowed: false,
      counterTrendReason: "",
      poiTrack: "DECISIONAL",
      poiOrigin: "HTF",
      setupModel: "SETUP_1_INDUCED_OB",
      setupState: "TRACKING",
      setupLabel: "fixture",
      stopAtrTimeframe: "M5",
    });

    const result = runBacktest({
      symbol: "BTCUSDT",
      matrix: MATRIX_C,
      mode: "strict",
      candles,
      holdWindow: 2,
      fillWindow: 1,
      minNetTargetR: 0.9,
    });

    expect(result.totalTrades).toBe(1);
    expect(result.trades[0].exitReason).toBe("TP2");
    expect(result.trades[0].exit).toBe(104);
    expect(result.trades[0].barsHeld).toBe(2);
    expect(result.tp2Hits).toBe(1);
    expect(result.timedOutTrades).toBe(0);
  });


  it("classifies a breakeven stop after TP1 partial separately from a TP1 close", () => {
    processSMCStreamMock.mockReset();
    const now = Date.now();
    const candles: Candle[] = Array.from({ length: 210 }, (_, index) => ({
      ts: now - (210 - index) * 5 * 60_000,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      volume: 1,
    }));
    // Fill on 200, scale out at TP1 on 201, then stop the remainder at entry on 202.
    candles[201] = { ...candles[201], high: 103, low: 100, close: 102 };
    candles[202] = { ...candles[202], high: 101, low: 100, close: 100 };

    processSMCStreamMock.mockReturnValue({
      direction: "LONG",
      entryConservative: 100,
      stopLoss: 98,
      tp1: 102,
      tp2: 104,
      atr14: 1,
      stopAtr14: 1,
      stopAtrTimeframe: "M5",
      spread: 0,
      confluence: { total: 80, threshold: 35, triggered: true, modules: [{ key: "CORE_SMC", label: "Core SMC Engine (Anchor)", max: 35, passed: true, points: 35, detail: "Core SMC passed" }] },
      checklist: [{ key: "htf_bias", label: "HTF bias", passed: true, detail: "aligned" }],
      poi: {
        status: "VALID_PROTECTED",
        label: "Protected Low",
        ob: { high: 101, low: 99, mid: 100, direction: "LONG", ts: 0 },
      },
      ltfTrigger: "SCOB",
      scob: { phase: "PRE_ENTRY", candle1Ts: candles[199].ts },
      choch: { valid: false, validationType: "NONE", message: "not used" },
      liquiditySweep: { swept: true, message: "fixture" },
      htfBias: "LONG",
      mtfBias: "LONG",
      biasTimeframe: "M30",
      biasReason: "fixture",
      counterTrendAllowed: false,
      counterTrendReason: "",
      poiTrack: "DECISIONAL",
      poiOrigin: "HTF",
      setupModel: "SETUP_1_INDUCED_OB",
      setupState: "TRACKING",
      setupLabel: "fixture",
      stopAtrTimeframe: "M5",
    });

    const result = runBacktest({
      symbol: "BTCUSDT",
      matrix: MATRIX_C,
      mode: "strict",
      candles,
      holdWindow: 5,
      fillWindow: 1,
      minNetTargetR: 1,
    });

    expect(result.totalTrades).toBe(1);
    expect(result.trades[0].exitReason).toBe("BE_AFTER_TP1");
    expect(result.trades[0].tp1Touched).toBe(true);
    expect(result.trades[0].hitTP1).toBe(false);
    expect(result.tp1Hits).toBe(0);
    expect(result.tp1Touches).toBe(1);
    expect(result.trades[0].r).toBeGreaterThan(0);
    expect(result.trades[0].outcome).toBe("WIN");
  });

});
