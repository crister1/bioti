import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { deriveAdaptiveInstitutionalBufferPercent, isWickSweepAndReclaim, deriveChecklistLifecycle, firstInstitutionalStageRejection, deriveInstitutionalExecutionRisk, deriveProtectedStopLoss, deriveProtectedStopLossResult, deriveProximalExecutionEntry, detectPostTapLtfConfirmation, findDisplacementFvgIndex, findFirstConfirmedBreakIndex, selectExternalLiquidityPivot, selectLtfExecutionOb } from "./institutional-state-machine";

const candle = (ts: number, close: number, high = close + 1, low = close - 1): Candle => ({
  ts, open: close, high, low, close, volume: 100,
});

function suffixExtremes(candles: Candle[]) {
  const min = new Array<number>(candles.length + 1).fill(Infinity);
  const max = new Array<number>(candles.length + 1).fill(-Infinity);
  for (let i = candles.length - 1; i >= 0; i--) {
    min[i] = Math.min(candles[i].close, min[i + 1]);
    max[i] = Math.max(candles[i].close, max[i + 1]);
  }
  return { min, max };
}


describe("explicit protected-level wick sweep and reclaim", () => {
  it("accepts a LONG sweep only when the wick pierces the prior low and closes back above it", () => {
    expect(isWickSweepAndReclaim(candle(1, 101, 103, 98), 100, "LONG")).toBe(true);
    expect(isWickSweepAndReclaim(candle(1, 99, 103, 98), 100, "LONG")).toBe(false);
    expect(isWickSweepAndReclaim(candle(1, 101, 103, 100), 100, "LONG")).toBe(false);
  });

  it("accepts a SHORT sweep only when the wick pierces the prior high and closes back below it", () => {
    expect(isWickSweepAndReclaim(candle(1, 99, 102, 97), 100, "SHORT")).toBe(true);
    expect(isWickSweepAndReclaim(candle(1, 101, 102, 97), 100, "SHORT")).toBe(false);
    expect(isWickSweepAndReclaim(candle(1, 99, 100, 97), 100, "SHORT")).toBe(false);
  });

  it("rejects invalid prices", () => {
    expect(isWickSweepAndReclaim(candle(1, 101, 103, 98), Number.NaN, "LONG")).toBe(false);
  });
});

describe("ordered checklist lifecycle projection", () => {
  it("keeps the canonical protected sweep separate from the later IDM sweep", () => {
    const lifecycle = deriveChecklistLifecycle(false, { idmSwept: true, obTapped: true, ltfConfirmed: true });
    expect(lifecycle.canonicalSweep).toBe(false);
    expect(lifecycle.idmSweep).toBe(true);
    expect(lifecycle.primaryObTapped).toBe(true);
    expect(lifecycle.ltfConfirmed).toBe(true);
  });

  it("does not allow an OB tap or LTF confirmation to pass before the IDM sweep", () => {
    const lifecycle = deriveChecklistLifecycle(true, { idmSwept: false, obTapped: true, ltfConfirmed: true });
    expect(lifecycle.canonicalSweep).toBe(true);
    expect(lifecycle.idmSweep).toBe(false);
    expect(lifecycle.primaryObTapped).toBe(false);
    expect(lifecycle.ltfConfirmed).toBe(false);
  });

  it("requires the primary OB tap before the LTF confirmation stage can pass", () => {
    const lifecycle = deriveChecklistLifecycle(true, { idmSwept: true, obTapped: false, ltfConfirmed: true });
    expect(lifecycle.primaryObTapped).toBe(false);
    expect(lifecycle.ltfConfirmed).toBe(false);
  });
});

describe("institutional displacement chronology", () => {
  it("waits for protected-pivot confirmation, then anchors BOS to the first qualifying close", () => {
    const candles = [candle(0, 100), candle(1, 106), candle(2, 108), candle(3, 109), candle(4, 110)];
    const suffix = suffixExtremes(candles);
    // The close at index 1 is before the protected pivot's two right bars have closed.
    expect(findFirstConfirmedBreakIndex(candles, 0, 105, 95, "LONG", suffix.min, suffix.max)).toBe(3);
  });

  it("rejects a first BOS whose protected origin is later invalidated", () => {
    const candles = [candle(0, 100), candle(1, 101), candle(2, 102), candle(3, 106), candle(4, 94), candle(5, 108)];
    const suffix = suffixExtremes(candles);
    expect(findFirstConfirmedBreakIndex(candles, 0, 105, 95, "LONG", suffix.min, suffix.max)).toBe(-1);
  });

  it("uses the bearish mirror for first confirmed BOS", () => {
    const candles = [candle(0, 100), candle(1, 99), candle(2, 98), candle(3, 94), candle(4, 92)];
    const suffix = suffixExtremes(candles);
    expect(findFirstConfirmedBreakIndex(candles, 0, 95, 105, "SHORT", suffix.min, suffix.max)).toBe(3);
  });
});

describe("three-candle displacement FVG", () => {
  it("recognizes a bullish FVG completed on the BOS candle", () => {
    const candles = [
      candle(0, 10, 10.5, 9.5),
      candle(1, 10.2, 10.8, 10),
      candle(2, 11, 11.5, 10.7),
      candle(3, 12, 12.5, 11),
    ];
    expect(findDisplacementFvgIndex(candles, 3, "LONG")).toBe(3);
  });

  it("recognizes a bullish FVG completed within the two-candle displacement continuation", () => {
    const candles = [
      candle(0, 9.8, 10, 9.5),
      candle(1, 10.2, 10.5, 10),
      candle(2, 10.4, 10.8, 10.1),
      candle(3, 10.6, 10.9, 10.2),
      candle(4, 11.2, 11.5, 11),
    ];
    expect(findDisplacementFvgIndex(candles, 3, "LONG")).toBe(4);
  });

  it("does not accept an FVG formed well after the displacement window", () => {
    const candles = [
      candle(0, 10, 10.5, 9.5),
      candle(1, 10.2, 10.8, 10),
      candle(2, 10.4, 10.9, 10.1),
      candle(3, 10.5, 10.9, 10.2),
      candle(4, 10.6, 11, 10.3),
      candle(5, 10.7, 11.1, 10.4),
      candle(6, 12, 12.5, 11.5),
    ];
    expect(findDisplacementFvgIndex(candles, 3, "LONG")).toBe(-1);
  });

  it("recognizes the bearish mirror", () => {
    const candles = [
      candle(0, 10, 10.5, 9.5),
      candle(1, 9.8, 10, 9.2),
      candle(2, 9.5, 9.9, 9),
      candle(3, 8.5, 8.9, 8),
    ];
    expect(findDisplacementFvgIndex(candles, 3, "SHORT")).toBe(3);
  });
});


describe("external dealing-range liquidity", () => {
  it("selects the farthest confirmed high beyond a bullish protected low, not the newest high", () => {
    const pivots = [
      { index: 8, price: 120, side: "HIGH" as const },
      { index: 12, price: 115, side: "HIGH" as const },
      { index: 15, price: 118, side: "HIGH" as const },
    ];
    expect(selectExternalLiquidityPivot(pivots, [Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, 0, 0, 0, 0, 0, 0, 0], [Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, 110, 110, 110, 110, 110, 110, 110], 5, 100, "LONG")?.price).toBe(120);
  });

  it("selects the farthest confirmed low beyond a bearish protected high, not the newest low", () => {
    const pivots = [
      { index: 8, price: 80, side: "LOW" as const },
      { index: 12, price: 85, side: "LOW" as const },
      { index: 15, price: 82, side: "LOW" as const },
    ];
    expect(selectExternalLiquidityPivot(pivots, [Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, 90, 90, 90, 90, 90, 90, 90], [Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, 130, 130, 130, 130, 130, 130, 130], 5, 100, "SHORT")?.price).toBe(80);
  });

  it("does not use opposing pivots that formed before the protected swing", () => {
    const pivots = [{ index: 4, price: 120, side: "HIGH" as const }];
    expect(selectExternalLiquidityPivot(pivots, [Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, 0, 0, 0, 0, 0, 0, 0], [Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, 110, 110, 110, 110, 110, 110, 110], 5, 100, "LONG")).toBeUndefined();
  });
});

describe("HTF protected-level stop-loss geometry", () => {
  it("places a LONG stop beyond Protected Low independent of LTF/OB geometry", () => {
    expect(deriveProtectedStopLoss("LONG", 100, 98, 1)).toBe(97);
    expect(deriveProtectedStopLoss("LONG", 100, 98, 0.5)).toBe(97.5);
  });
  it("places a SHORT stop beyond Protected High independent of LTF/OB geometry", () => {
    expect(deriveProtectedStopLoss("SHORT", 100, 102, 1)).toBe(103);
    expect(deriveProtectedStopLoss("SHORT", 100, 102, 0.5)).toBe(102.5);
  });
  it("rejects a protected-level stop that is not beyond entry", () => {
    expect(deriveProtectedStopLoss("LONG", 98, 99, 1)).toBeNull();
    expect(deriveProtectedStopLoss("SHORT", 105, 101, 1)).toBeNull();
  });
});


describe("stage-aware institutional execution risk", () => {
  it("does not report stop or sub-1R failures before an execution OB exists", () => {
    expect(deriveInstitutionalExecutionRisk("LONG", null, 98, 120, 1))
      .toEqual({ stopLoss: null, rr: 0, stopFailure: null });
  });

  it("does not calculate R:R when the HTF protected level is unavailable", () => {
    expect(deriveInstitutionalExecutionRisk("LONG", 105, null, 120, 1))
      .toEqual({ stopLoss: null, rr: 0, stopFailure: null });
  });

  it("still rejects genuinely invalid execution-stop geometry", () => {
    expect(deriveInstitutionalExecutionRisk("LONG", 98, 99, 120, 1))
      .toMatchObject({ stopLoss: null, rr: 0, stopFailure: "STOP_NOT_BEYOND_ENTRY" });
  });

  it("evaluates the unchanged 1R threshold only after a valid stop exists", () => {
    expect(deriveInstitutionalExecutionRisk("LONG", 105, 98, 106, 1))
      .toEqual({ stopLoss: 97, rr: 0.125, stopFailure: null });
  });
});

describe("LTF execution stop failure classification", () => {
  it("distinguishes a missing HTF protected-level anchor", () => {
    expect(deriveProtectedStopLossResult("LONG", 100, Number.NaN, 1))
      .toMatchObject({ stopLoss: null, failure: "MISSING_OR_NONFINITE_STOP_INPUT" });
  });

  it("distinguishes an invalid buffer", () => {
    expect(deriveProtectedStopLossResult("LONG", 100, 98, Number.NaN))
      .toMatchObject({ stopLoss: null, failure: "INVALID_STOP_BUFFER" });
  });

  it("distinguishes a buffered stop that is not beyond entry", () => {
    expect(deriveProtectedStopLossResult("LONG", 98, 99, 1))
      .toMatchObject({ stopLoss: null, failure: "STOP_NOT_BEYOND_ENTRY" });
  });

  it("returns the valid HTF protected-level stop", () => {
    expect(deriveProtectedStopLossResult("LONG", 100, 98, 1))
      .toEqual({ stopLoss: 97, failure: null });
    expect(deriveProtectedStopLoss("LONG", 100, 98, 1)).toBe(97);
  });
});

describe("adaptive price-based institutional SL buffer", () => {
  it("uses 0.20% when recent and baseline volatility are equal", () => {
    const candles = Array.from({ length: 30 }, (_, i) => ({
      ts: i, open: 100, high: 101, low: 99, close: 100, volume: 100,
    }));
    expect(deriveAdaptiveInstitutionalBufferPercent(candles)).toBeCloseTo(0.002, 8);
  });

  it("widens the buffer as recent closed-candle volatility rises", () => {
    const candles = Array.from({ length: 40 }, (_, i) => ({
      ts: i, open: 100, high: i < 26 ? 101 : 104, low: i < 26 ? 99 : 96,
      close: 100, volume: 100,
    }));
    expect(deriveAdaptiveInstitutionalBufferPercent(candles)).toBeCloseTo(0.005, 8);
  });

  it("narrows the buffer as recent closed-candle volatility falls", () => {
    const candles = Array.from({ length: 40 }, (_, i) => ({
      ts: i, open: 100, high: i < 26 ? 104 : 100.25, low: i < 26 ? 96 : 99.75,
      close: 100, volume: 100,
    }));
    expect(deriveAdaptiveInstitutionalBufferPercent(candles)).toBeCloseTo(0.001, 8);
  });

  it("falls back to the 0.20% baseline when candle data is unavailable", () => {
    expect(deriveAdaptiveInstitutionalBufferPercent([])).toBe(0.002);
  });
});


describe("complete IDM-led CHoCH chronology", () => {
  function reversalCandles(strictBreak: boolean): Candle[] {
    const candles = Array.from({ length: 17 }, (_, i) => ({
      ts: i, open: 12, high: 13, low: 11, close: 12, volume: 100,
    }));
    // Prior confirmed low/high, followed by a lower-low and lower-high.
    candles[2] = { ...candles[2], low: 10 };
    candles[4] = { ...candles[4], high: 16 };
    candles[7] = { ...candles[7], low: 8 };
    candles[11] = { ...candles[11], high: 14 };
    // The break is after LH confirmation; frequency uses the wick, strict the close.
    candles[14] = { ...candles[14], low: 7, close: strictBreak ? 7 : 12, open: 12 };
    // OB tap follows the sweep; reclaim follows the tap.
    candles[16] = { ...candles[16], open: 13, close: 15, high: 16 };
    return candles;
  }

  it("accepts LL → LH → wick break → OB tap → reclaim in frequency mode", () => {
    expect(detectPostTapLtfConfirmation(reversalCandles(false), 15, "LONG", false, 14)).toBe("CHOCH");
  });

  it("does not reuse a counter-directional break that happened before the IDM sweep", () => {
    const candles = reversalCandles(false);
    // The structural LL break occurs before the IDM sweep. The sweep candle
    // itself does not break the LL, so it cannot be reused as post-sweep CHoCH.
    candles[13] = { ...candles[13], low: 7 };
    candles[14] = { ...candles[14], low: 9 };
    expect(detectPostTapLtfConfirmation(candles, 15, "LONG", false, 14)).toBeNull();
  });

  it("requires a body-close break below LL in strict mode", () => {
    expect(detectPostTapLtfConfirmation(reversalCandles(false), 15, "LONG", true, 14)).toBeNull();
    expect(detectPostTapLtfConfirmation(reversalCandles(true), 15, "LONG", true, 14)).toBe("CHOCH");
  });
});


describe("proximal LTF execution OB entry", () => {
  it("uses the bullish OB high as the LONG proximal boundary", () => {
    expect(deriveProximalExecutionEntry("LONG", 105, 100)).toBe(105);
  });

  it("uses the bearish OB low as the SHORT proximal boundary", () => {
    expect(deriveProximalExecutionEntry("SHORT", 105, 100)).toBe(100);
  });

  it("rejects invalid or inverted execution OB bounds", () => {
    expect(deriveProximalExecutionEntry("LONG", 100, 100)).toBeNull();
    expect(deriveProximalExecutionEntry("SHORT", 99, 100)).toBeNull();
  });
});

describe("mandatory-FVG LTF execution OB selection", () => {
  it("rejects an execution candidate when there is no post-tap displacement/FVG structure", () => {
    const candles = Array.from({ length: 8 }, (_, i) => ({
      ts: i, open: 100, high: 101, low: 99, close: 100, volume: 100,
    }));
    expect(selectLtfExecutionOb(candles, 2, 7, "LONG")).toBeNull();
    expect(selectLtfExecutionOb(candles, 2, 7, "SHORT")).toBeNull();
  });
});

describe("causally anchored LTF execution OB", () => {
  const bullishDisplacement = (): Candle[] => {
    const candles = Array.from({ length: 12 }, (_, i) => ({
      ts: i + 1, open: 90, high: 98, low: 85, close: 92, volume: 100,
    }));
    candles[5] = { ts: 6, open: 94, high: 97, low: 90, close: 93, volume: 100 };
    candles[6] = { ts: 7, open: 93, high: 98, low: 89, close: 94, volume: 100 };
    candles[7] = { ts: 8, open: 96, high: 100, low: 92, close: 98, volume: 100 };
    candles[8] = { ts: 9, open: 97, high: 99, low: 94, close: 98, volume: 100 };
    candles[9] = { ts: 10, open: 98, high: 99.4, low: 95, close: 96, volume: 100 };
    candles[10] = { ts: 11, open: 100, high: 105, low: 101, close: 104, volume: 150 };
    candles[11] = { ts: 12, open: 104, high: 106, low: 102, close: 105, volume: 120 };
    return candles;
  };

  it("selects the post-tap opposing candle that directly causes CHoCH and leaves its FVG", () => {
    const selected = selectLtfExecutionOb(bullishDisplacement(), 6, 10, "LONG");
    expect(selected).not.toBeNull();
    expect(selected?.obTs).toBe(10);
    expect(selected?.obHigh).toBe(99.4);
    expect(selected?.obLow).toBe(95);
    expect(selected?.fvgTs).toBe(12);
    expect(selected?.fvgHigh).toBe(102);
    expect(selected?.fvgLow).toBe(99.4);
  });

  it("mirrors the same causal selection for SHORT", () => {
    const mirrored = bullishDisplacement().map((c) => ({
      ...c,
      open: 200 - c.open,
      high: 200 - c.low,
      low: 200 - c.high,
      close: 200 - c.close,
    }));
    const selected = selectLtfExecutionOb(mirrored, 6, 10, "SHORT");
    expect(selected).not.toBeNull();
    expect(selected?.obTs).toBe(10);
  });

  it("rejects an earlier OB even when its later structure and FVG otherwise qualify", () => {
    expect(selectLtfExecutionOb(bullishDisplacement(), 9, 10, "LONG")).toBeNull();
  });

  it("keeps an execution OB eligible when a post-FVG wick touch can fill its proximal limit", () => {
    const candles = bullishDisplacement();
    candles.push({ ts: 13, open: 100, high: 101, low: 98, close: 100, volume: 100 });
    const selected = selectLtfExecutionOb(candles, 6, 10, "LONG");
    expect(selected).not.toBeNull();
    expect(selected?.obHigh).toBe(99.4);
  });

  it("rejects an execution OB invalidated by a later body close beyond its distal boundary", () => {
    const candles = bullishDisplacement();
    candles.push({ ts: 13, open: 94, high: 96, low: 92, close: 94, volume: 100 });
    expect(selectLtfExecutionOb(candles, 6, 10, "LONG")).toBeNull();
  });
});


describe("first unmet institutional stage diagnostics", () => {
  const passed = {
    idmCandidateFound: true,
    idmSweepFound: true,
    primaryObTapFound: true,
    chochEvaluated: true,
    chochConfirmed: true,
    executionObFound: true,
  };

  it("reports a missing IDM candidate separately from an unswept IDM", () => {
    expect(firstInstitutionalStageRejection({ ...passed, idmCandidateFound: false }))
      .toBe("No qualifying IDM candidate was found after the Primary OB formed.");
    expect(firstInstitutionalStageRejection({ ...passed, idmSweepFound: false }))
      .toBe("The confirmed IDM has not been swept.");
  });

  it("does not report an OB tap or CHoCH failure before the IDM sweep", () => {
    expect(firstInstitutionalStageRejection({ ...passed, idmSweepFound: false, primaryObTapFound: false, chochEvaluated: false, chochConfirmed: false }))
      .toBe("The confirmed IDM has not been swept.");
  });

  it("does not report a CHoCH failure when the Primary OB tap was never reached", () => {
    expect(firstInstitutionalStageRejection({ ...passed, primaryObTapFound: false, chochEvaluated: false, chochConfirmed: false }))
      .toBe("The Primary OB has not been tapped after the IDM sweep.");
  });

  it("reports CHoCH only after its detector actually ran", () => {
    expect(firstInstitutionalStageRejection({ ...passed, chochEvaluated: false, chochConfirmed: false }))
      .toBe("Post-tap CHoCH evaluation was not reached despite a recorded Primary OB tap.");
    expect(firstInstitutionalStageRejection({ ...passed, chochConfirmed: false }))
      .toBe("No confirmed post-tap LTF CHoCH.");
  });

  it("reports execution-OB failure only after CHoCH confirmation", () => {
    expect(firstInstitutionalStageRejection({ ...passed, executionObFound: false }))
      .toBe("No fresh post-tap LTF Execution OB with CHoCH-linked displacement and mandatory FVG.");
    expect(firstInstitutionalStageRejection(passed)).toBeNull();
  });
});
