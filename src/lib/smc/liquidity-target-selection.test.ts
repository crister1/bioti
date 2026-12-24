import { describe, expect, it, vi } from "vitest";
import type { AnalysisResult, Candle, LiquidityPool } from "./types";
import { MATRIX_B } from "./matrix";
import { runBacktest } from "./backtest";
import { processSMCStream, detectKillzone, pullbackOriginTarget, opposingInternalFvgTarget, selectDirectionalTp2, externalDealingRangeTp2 } from "./pipeline";

vi.mock("./pipeline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pipeline")>();
  return { ...actual, processSMCStream: vi.fn() };
});

const candle = (ts: number): Candle => ({
  ts, open: 100, high: 101, low: 99, close: 100, volume: 100,
});

function analysis(overrides: Partial<AnalysisResult> = {}): AnalysisResult {
  return {
    symbol: "TEST/USD",
    matrix: MATRIX_B,
    mode: "strict",
    direction: "LONG",
    currentPrice: 100,
    atr14: 1,
    entryAggressive: 100,
    entryConservative: 100,
    stopLoss: 90,
    inducement: { price: 99, state: "pending" },
    tp1: 102,
    tp2: 130,
    bsl: 120,
    ssl: 80,
    bslDistancePct: 20,
    sslDistancePct: 20,
    unsweptPools: 0,
    killzone: { name: "OFF", active: false },
    htfBias: "LONG",
    biasReason: "test",
    biasTimeframe: "1H",
    counterTrendAllowed: false,
    counterTrendReason: "",
    fibLevel: 0.4,
    fibZone: "DISCOUNT",
    checklist: [{ key: "htf_bias", label: "HTF", passed: true, detail: "pass" }],
    confluence: { modules: [{ key: "CORE_SMC", label: "Core SMC Engine (Anchor)", max: 35, passed: true, points: 35, detail: "Core SMC passed" }], total: 80, threshold: 35, triggered: true },
    rr: { profile: "B_STRUCTURAL", entry: 100, stopLoss: 90, tp1: 102, tp2: 130, rr: 3 },
    winRateProjection: 70,
    criticalFilterFailed: false,
    failureReasons: [],
    tradeStatus: "Execution Triggered",
    choch: { valid: true, direction: "LONG", ts: 29, validationType: "BODY_CHOCH_STRICT", message: "confirmed" },
    poi: { ob: { high: 101, low: 99, mid: 100, direction: "LONG", ts: 0 }, status: "VALID_PROTECTED", label: "Protected Low" },
    poiTrack: "DECISIONAL",
    setupModel: "NONE",
    setupState: "TRACKING",
    ltfTrigger: "CHOCH",
    ...overrides,
  };
}

describe("UTC institutional killzones", () => {
  it("allows only London 07:00–10:00 and New York 12:00–15:00 UTC", () => {
    const at = (hour: number, minute = 0) => Date.UTC(2026, 0, 1, hour, minute);
    expect(detectKillzone(at(7)).active).toBe(true);
    expect(detectKillzone(at(9, 59)).active).toBe(true);
    expect(detectKillzone(at(10)).active).toBe(false);
    expect(detectKillzone(at(12)).active).toBe(true);
    expect(detectKillzone(at(14, 59)).active).toBe(true);
    expect(detectKillzone(at(15)).active).toBe(false);
  });
});

describe("liquidity-based take-profit selection", () => {
  it("sets LONG TP2 to the confirmed HH that preceded the bullish OB tap", () => {
    const candles: Candle[] = Array.from({ length: 12 }, (_, i) => ({
      ts: i, open: 100, high: 106, low: 99, close: 101, volume: 100,
    }));
    candles[0] = { ...candles[0], high: 102, low: 98 };
    candles[1] = { ...candles[1], high: 103, low: 95 };
    candles[2] = { ...candles[2], high: 108, low: 100 };
    candles[3] = { ...candles[3], high: 110, low: 104 };
    candles[4] = { ...candles[4], high: 106, low: 102 };
    candles[5] = { ...candles[5], high: 105, low: 101 };
    candles[6] = { ...candles[6], high: 120, low: 110 };
    candles[7] = { ...candles[7], high: 114, low: 107 };
    candles[8] = { ...candles[8], high: 112, low: 105 };
    candles[9] = { ...candles[9], high: 108, low: 101 };
    candles[10] = { ...candles[10], high: 102, low: 97 };
    candles[11] = { ...candles[11], high: 104, low: 99 };
    expect(pullbackOriginTarget(candles, {
      high: 98, low: 95, mid: 96.5, direction: "LONG", ts: 1,
    }, "LONG")).toEqual({ price: 120, ts: 6 });
  });

  it("sets SHORT TP2 to the confirmed LL that preceded the bearish OB tap", () => {
    const candles: Candle[] = Array.from({ length: 12 }, (_, i) => ({
      ts: i, open: 100, high: 101, low: 94, close: 99, volume: 100,
    }));
    candles[0] = { ...candles[0], high: 105, low: 98 };
    candles[1] = { ...candles[1], high: 105, low: 102 };
    candles[2] = { ...candles[2], high: 100, low: 92 };
    candles[3] = { ...candles[3], high: 96, low: 95 };
    candles[4] = { ...candles[4], high: 94, low: 94 };
    candles[5] = { ...candles[5], high: 92, low: 93 };
    candles[6] = { ...candles[6], high: 90, low: 80 };
    candles[7] = { ...candles[7], high: 93, low: 86 };
    candles[8] = { ...candles[8], high: 95, low: 88 };
    candles[9] = { ...candles[9], high: 99, low: 92 };
    candles[10] = { ...candles[10], high: 103, low: 98 };
    candles[11] = { ...candles[11], high: 101, low: 96 };
    expect(pullbackOriginTarget(candles, {
      high: 105, low: 102, mid: 103.5, direction: "SHORT", ts: 1,
    }, "SHORT")).toEqual({ price: 80, ts: 6 });
  });

  it("uses the nearest opposing internal FVG boundary for TP1", () => {
    const longCandles: Candle[] = [
      { ...candle(0), low: 110, high: 112 },
      { ...candle(1), low: 108, high: 111 },
      { ...candle(2), low: 107, high: 109 }, // bearish FVG: near edge 109
      { ...candle(3), low: 106, high: 108 },
      { ...candle(4), low: 105, high: 106 }, // bearish FVG: nearer edge 106
    ];
    expect(opposingInternalFvgTarget(longCandles, 100, 120, "LONG")).toBe(106);

    const shortCandles: Candle[] = [
      { ...candle(0), low: 88, high: 90 },
      { ...candle(1), low: 89, high: 92 },
      { ...candle(2), low: 91, high: 93 }, // bullish FVG: near edge 90
      { ...candle(3), low: 92, high: 94 },
      { ...candle(4), low: 94, high: 95 }, // bullish FVG: nearer edge 93
    ];
    expect(opposingInternalFvgTarget(shortCandles, 100, 80, "SHORT")).toBe(93);
  });

  it("does not accept an opposing FVG outside the entry-to-TP2 interval", () => {
    const candles: Candle[] = [
      { ...candle(0), low: 125, high: 128 },
      { ...candle(1), low: 120, high: 124 },
      { ...candle(2), low: 115, high: 119 },
    ];
    expect(opposingInternalFvgTarget(candles, 100, 110, "LONG")).toBeNull();
  });

  it("selects the nearest unswept opposing pool before farther pools", () => {
    const pools: LiquidityPool[] = [
      { price: 112, side: "BSL", swept: false, ts: 2 },
      { price: 108, side: "BSL", swept: false, ts: 1 },
      { price: 105, side: "BSL", swept: true, ts: 3 },
      { price: 95, side: "SSL", swept: false, ts: 4 },
    ];
    expect(selectDirectionalTp2(pools, [], 100, "LONG"))
      .toEqual({ price: 108, source: "UNSWEPT_LIQUIDITY", liquidityTs: 1 });
  });

  it("uses the external high for LONG TP2 and external low for SHORT TP2", () => {
    const range = { high: 49_588, low: 44_400 };
    expect(externalDealingRangeTp2(range, 46_930, "LONG")).toBe(49_588);
    expect(externalDealingRangeTp2(range, 46_930, "SHORT")).toBe(44_400);
  });

  it("rejects an external boundary that is not beyond the entry", () => {
    const range = { high: 46_000, low: 47_000 };
    expect(externalDealingRangeTp2(range, 46_500, "LONG")).toBeNull();
    expect(externalDealingRangeTp2(range, 46_500, "SHORT")).toBeNull();
  });

  it("keeps TP2 at the external dealing-range boundary ahead of nearer internal pools", () => {
    const pools: LiquidityPool[] = [
      { price: 47_200, side: "BSL", swept: false, ts: 1 },
      { price: 48_100, side: "BSL", swept: false, ts: 2 },
      { price: 49_900, side: "BSL", swept: false, ts: 3 },
    ];
    expect(selectDirectionalTp2(
      pools,
      [
        { price: 49_588, source: "DEALING_RANGE" },
        { price: 50_200, source: "STRUCTURAL_SWING" },
      ],
      46_930,
      "LONG",
    )).toEqual({ price: 49_588, source: "DEALING_RANGE" });
  });

  it("mirrors target-side selection for SHORT and ignores swept or wrong-side pools", () => {
    const pools: LiquidityPool[] = [
      { price: 92, side: "SSL", swept: false, ts: 1 },
      { price: 88, side: "SSL", swept: false, ts: 2 },
      { price: 95, side: "SSL", swept: true, ts: 3 },
      { price: 108, side: "BSL", swept: false, ts: 4 },
    ];
    expect(selectDirectionalTp2(pools, [], 100, "SHORT"))
      .toEqual({ price: 92, source: "UNSWEPT_LIQUIDITY", liquidityTs: 1 });
  });

  it("uses the nearest directional structural level only when no opposing pool exists", () => {
    const pools: LiquidityPool[] = [
      { price: 108, side: "BSL", swept: true, ts: 1 },
      { price: 95, side: "SSL", swept: false, ts: 2 },
    ];
    expect(selectDirectionalTp2(pools, [
      { price: 115, source: "STRUCTURAL_SWING" },
    ], 100, "LONG")).toEqual({ price: 115, source: "STRUCTURAL_SWING" });
  });

  it("returns no target rather than accepting invalid prices", () => {
    expect(selectDirectionalTp2([], [
      { price: Number.NaN, source: "DEALING_RANGE" },
      { price: -1, source: "STRUCTURAL_SWING" },
    ], 100, "LONG")).toBeNull();
    expect(selectDirectionalTp2([], [{ price: 110, source: "DEALING_RANGE" }], 0, "LONG")).toBeNull();
  });

  it("validates M5 fast-tier reward against TP1, not an unreachable TP2 runner", () => {
    vi.mocked(processSMCStream).mockReturnValue(analysis({
      tp1: 102, // 0.2R; not sufficient after friction
      tp2: 130, // 3R; would pass if the backtester incorrectly checked TP2
    }));
    const candles = Array.from({ length: 40 }, (_, i) => candle(i));
    const result = runBacktest({
      symbol: "TEST/USD",
      matrix: MATRIX_B,
      mode: "strict",
      candles,
      window: 30,
    });
    expect(result.rejectedTargetReward).toBeGreaterThan(0);
    expect(result.setupDiagnostics[0]?.grossTargetR).toBeCloseTo(0.2, 6);
    expect(result.setupDiagnostics[0]?.status).toBe("REJECTED_TARGET_REWARD");
  });
});
