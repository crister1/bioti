import { describe, expect, it } from "vitest";
import { assessObLifecycle, detectBreakersAndIFVG, detectInstitutionalOBs, isFvgMitigated } from "./institutional-zones";
import { bestZone, detectSMCZones } from "./zones";
import { detectFVGs, detectMitigationBlocks, detectOrderBlocks, detectStructuralPOICandidates } from "./pois";
import type { Candle } from "./types";

const candle = (ts: number, high: number, low: number, close: number): Candle => ({
  ts, open: close, high, low, close, volume: 1,
});

describe("institutional OB displacement FVG lifecycle", () => {
  it("treats a later touch into a bullish FVG as mitigation", () => {
    const candles = [
      ohlc(1, 100, 106, 99, 104),
      ohlc(2, 107, 110, 106, 108),
    ];
    expect(isFvgMitigated(candles, 1, 107, 106)).toBe(true);
  });

  it("treats a later touch into a bearish FVG as mitigation", () => {
    const candles = [
      ohlc(1, 100, 101, 94, 96),
      ohlc(2, 93, 94.5, 90, 92),
    ];
    expect(isFvgMitigated(candles, 1, 96, 94)).toBe(true);
  });

  it("does not mark an untouched bullish FVG as mitigated", () => {
    const candles = [ohlc(1, 108, 110, 107, 109)];
    expect(isFvgMitigated(candles, 0, 106, 105)).toBe(false);
  });
});

describe("institutional POI lifecycle", () => {
  it("counts a continuous multi-candle visit as one mitigation episode", () => {
    const result = assessObLifecycle([
      candle(1, 12, 8, 10),
      candle(2, 11, 9, 10),
      candle(3, 11, 9, 10),
      candle(4, 13, 12, 12.5),
    ], 0, "LONG", 11, 9);
    expect(result.tapCount).toBe(1);
    expect(result.isMitigated).toBe(true);
    expect(result.isSpent).toBe(false);
    expect(result.isInvalidated).toBe(false);
  });

  it("keeps a POI active after multiple distinct taps", () => {
    const result = assessObLifecycle([
      candle(1, 13, 12, 12.5),
      candle(2, 11, 9, 10),
      candle(3, 13, 12, 12.5),
      candle(4, 11, 9, 10),
    ], 0, "LONG", 11, 9);
    expect(result.tapCount).toBe(2);
    expect(result.isSpent).toBe(false);
  });

  it("does not invalidate a bullish POI on a close inside the full zone", () => {
    const result = assessObLifecycle([
      candle(1, 10, 8, 9),
      candle(2, 10, 8, 9.4),
      candle(3, 10, 8, 9.25),
    ], 0, "LONG", 11, 9);
    expect(result.isInvalidated).toBe(false);
    expect(result.isSpent).toBe(false);
  });

  it("invalidates a bullish POI only on a close below its full zone", () => {
    const result = assessObLifecycle([
      candle(1, 10, 8, 9),
      candle(2, 10, 8, 7.99),
    ], 0, "LONG", 11, 9);
    expect(result.isInvalidated).toBe(true);
    expect(result.isSpent).toBe(true);
  });

  it("invalidates a bearish POI only on a close above its full zone", () => {
    const result = assessObLifecycle([
      candle(1, 12, 10, 11),
      candle(2, 12.1, 10, 12.01),
    ], 0, "SHORT", 12, 10);
    expect(result.isInvalidated).toBe(true);
  });
});

const ohlc = (ts: number, open: number, high: number, low: number, close: number): Candle => ({
  ts, open, high, low, close, volume: 1,
});

describe("institutional OB directional anatomy and validity", () => {
  const bullishSequence = (obOpen = 104, obClose = 100, postBosClose = 113): Candle[] => [
    ohlc(1, 100, 102, 98, 100),
    ohlc(2, 100, 104, 97, 101),
    ohlc(3, 99, 103, 95, 100),
    ohlc(4, 103, 110, 98, 105),
    ohlc(5, 101, 105, 99, 102),
    ohlc(6, 102, 104, 98, 101),
    ohlc(7, obOpen, 105, 94, obClose),
    ohlc(8, 100, 113, 99, 112),
    ohlc(9, 112, 114, 106, 112),
    ohlc(10, 112, 115, 108, postBosClose),
  ];

  const bearishSequence = (obOpen = 96, obClose = 100, postBosClose = 87): Candle[] => [
    ohlc(1, 100, 102, 98, 100),
    ohlc(2, 100, 104, 97, 101),
    ohlc(3, 101, 105, 97, 100),
    ohlc(4, 97, 102, 90, 95),
    ohlc(5, 99, 101, 95, 98),
    ohlc(6, 98, 102, 96, 99),
    ohlc(7, obOpen, 106, 95, obClose),
    ohlc(8, 90, 94, 86, 88),
    ohlc(9, 88, 94, 86, 88),
    ohlc(10, 88, Math.max(89, postBosClose + 0.5), 85, postBosClose),
  ];

  it("accepts a bullish OB only when its origin candle is bearish", () => {
    const result = detectInstitutionalOBs(bullishSequence(), "LONG");
    expect(result).toHaveLength(1);
    expect(result[0].direction).toBe("LONG");
    expect(result[0].candle.close).toBeLessThan(result[0].candle.open);
    expect(result[0].isValid).toBe(true);
  });

  it("accepts a bullish OB when one closed candle breaks structure without a second holding close", () => {
    const candles = bullishSequence();
    candles[7] = ohlc(8, 100, 113, 99, 109);
    candles[8] = ohlc(9, 112, 114, 106, 109);
    candles[9] = ohlc(10, 112, 115, 108, 113);
    const result = detectInstitutionalOBs(candles, "LONG");
    expect(result).toHaveLength(1);
    expect(result[0].bosCandleIndex).toBe(9);
  });

  it("rejects a bullish OB when C2 is another bearish candle", () => {
    const candles = bullishSequence();
    // C2 is bearish but remains inside the full OB range, isolating origin selection
    // from boundary invalidation.
    candles[7] = ohlc(8, 112, 113, 99, 111);
    expect(detectInstitutionalOBs(candles, "LONG")).toHaveLength(0);
  });

  it("rejects bullish OB candidates whose origin candle is bullish or a doji", () => {
    expect(detectInstitutionalOBs(bullishSequence(101, 103), "LONG")).toHaveLength(0);
    expect(detectInstitutionalOBs(bullishSequence(102, 102), "LONG")).toHaveLength(0);
  });

  it("accepts a bearish OB only when its origin candle is bullish", () => {
    const result = detectInstitutionalOBs(bearishSequence(), "SHORT");
    expect(result).toHaveLength(1);
    expect(result[0].direction).toBe("SHORT");
    expect(result[0].candle.close).toBeGreaterThan(result[0].candle.open);
    expect(result[0].isValid).toBe(true);
  });

  it("rejects a bearish OB when C2 is another bullish candle", () => {
    const candles = bearishSequence();
    // C2 is bullish but remains inside the full OB range, isolating origin selection
    // from boundary invalidation.
    candles[7] = ohlc(8, 90, 94, 86, 93);
    expect(detectInstitutionalOBs(candles, "SHORT")).toHaveLength(0);
  });

  it("rejects bearish OB candidates whose origin candle is bearish or a doji", () => {
    expect(detectInstitutionalOBs(bearishSequence(103, 101), "SHORT")).toHaveLength(0);
    expect(detectInstitutionalOBs(bearishSequence(102, 102), "SHORT")).toHaveLength(0);
  });

  it("keeps a bullish OB valid when its displacement FVG is later traded into", () => {
    const candles = bullishSequence();
    candles.push(ohlc(11, 107, 108, 105.5, 107));
    expect(detectInstitutionalOBs(candles, "LONG")).toHaveLength(1);
  });

  it("keeps a bearish OB valid when its displacement FVG is later traded into", () => {
    const candles = bearishSequence();
    // Avoid touching the FVG in the baseline continuation; this new candle returns into it.
    candles[9] = ohlc(10, 88, 93, 85, 88);
    candles.push(ohlc(11, 94, 94.5, 92, 93));
    expect(detectInstitutionalOBs(candles, "SHORT")).toHaveLength(1);
  });

  it("rejects a bullish OB invalidated before its later BOS confirmation", () => {
    const candles = bullishSequence();
    // C2 is still bullish, but closes below the full bullish OB boundary.
    candles[7] = ohlc(8, 92, 113, 91, 93);
    // A later candle still closes beyond the confirmed swing high, but cannot revive the OB.
    candles[8] = ohlc(9, 112, 114, 106, 112);
    expect(detectInstitutionalOBs(candles, "LONG")).toHaveLength(0);
  });

  it("rejects a bearish OB invalidated before its later BOS confirmation", () => {
    const candles = bearishSequence();
    // C2 is still bearish, but closes above the full bearish OB boundary.
    candles[7] = ohlc(8, 108, 110, 86, 107);
    // A later candle still closes below the confirmed swing low, but cannot revive the OB.
    candles[8] = ohlc(9, 88, 94, 86, 88);
    expect(detectInstitutionalOBs(candles, "SHORT")).toHaveLength(0);
  });
});



describe("institutional OB freshness and confirmation chronology", () => {
  const bullishSequence = (): Candle[] => [
    ohlc(1, 100, 102, 98, 100),
    ohlc(2, 100, 104, 97, 101),
    ohlc(3, 99, 103, 95, 100),
    ohlc(4, 103, 110, 98, 105),
    ohlc(5, 101, 105, 99, 102),
    ohlc(6, 102, 104, 98, 101),
    ohlc(7, 104, 105, 94, 100),
    ohlc(8, 100, 113, 99, 112),
    ohlc(9, 112, 114, 106, 112),
    ohlc(10, 112, 115, 108, 113),
  ];

  const bearishSequence = (): Candle[] => [
    ohlc(1, 100, 102, 98, 100),
    ohlc(2, 100, 104, 97, 101),
    ohlc(3, 101, 105, 97, 100),
    ohlc(4, 97, 102, 90, 95),
    ohlc(5, 99, 101, 95, 98),
    ohlc(6, 98, 102, 96, 99),
    ohlc(7, 96, 106, 95, 100),
    ohlc(8, 90, 94, 86, 88),
    ohlc(9, 88, 94, 86, 88),
    ohlc(10, 88, 89, 85, 87),
  ];

  it("does not reuse a sell-side pivot swept before the bullish OB origin", () => {
    const candles = bullishSequence();
    candles[5] = ohlc(6, 102, 104, 93, 101);
    expect(detectInstitutionalOBs(candles, "LONG")).toHaveLength(0);
  });

  it("does not reuse a buy-side pivot swept before the bearish OB origin", () => {
    const candles = bearishSequence();
    candles[5] = ohlc(6, 98, 107, 96, 99);
    expect(detectInstitutionalOBs(candles, "SHORT")).toHaveLength(0);
  });

  it("rejects a bullish OB when its candidate origin already body-broke the BOS swing", () => {
    const candles = bullishSequence();
    candles[6] = ohlc(7, 112, 114, 94, 111);
    candles[7] = ohlc(8, 112, 115, 112, 114);
    candles[8] = ohlc(9, 117, 118, 115, 117);
    candles[9] = ohlc(10, 117, 119, 116, 118);
    expect(detectInstitutionalOBs(candles, "LONG")).toHaveLength(0);
  });

  it("rejects a bearish OB when its candidate origin already body-broke the BOS swing", () => {
    const candles = bearishSequence();
    candles[6] = ohlc(7, 88, 106, 86, 89);
    candles[7] = ohlc(8, 89, 90, 85, 87);
    candles[8] = ohlc(9, 84, 85, 82, 83);
    candles[9] = ohlc(10, 83, 84, 81, 82);
    expect(detectInstitutionalOBs(candles, "SHORT")).toHaveLength(0);
  });

  it("counts a touch of the bullish FVG upper boundary as mitigation", () => {
    const candles = [ohlc(1, 107, 110, 107, 109)];
    expect(isFvgMitigated(candles, 0, 107, 105)).toBe(true);
  });

  it("counts a touch of the bearish FVG lower boundary as mitigation", () => {
    const candles = [ohlc(1, 103, 105, 101, 104)];
    expect(isFvgMitigated(candles, 0, 108, 105)).toBe(true);
  });
});


describe("SMC zone full-boundary lifecycle", () => {
  const zoneFixture = (lastClose: number): Candle[] => [
    ohlc(0, 9.0, 9.5, 8.5, 9.0),
    ohlc(1, 9.2, 9.8, 8.7, 9.5),
    ohlc(2, 9.5, 10.0, 8.1, 9.4),
    ohlc(3, 9.3, 9.7, 8.6, 9.1),
    ohlc(4, 9.1, 9.8, 8.2, 8.5),
    ohlc(5, 10.0, 10.8, 9.9, 10.5),
    ohlc(6, 10.5, 10.9, 10.1, 10.8),
    ohlc(7, 9.0, 10.2, Math.min(8.7, lastClose - 0.01), lastClose),
    ohlc(8, 10.1, 10.15, 10.05, 10.1),
    ohlc(9, 10.1, 10.15, 10.05, 10.1),
  ];

  it("keeps a tapped zone valid while closes remain inside its full wick-to-wick range", () => {
    const tapped = detectSMCZones(zoneFixture(9)).zones.find((zone) => zone.direction === "LONG");
    expect(tapped?.tapped).toBe(true);
    expect(tapped?.invalidated).toBe(false);
    expect(bestZone(zoneFixture(9), "LONG")?.tapped).toBe(true);

    const belowBodyMidpoint = detectSMCZones(zoneFixture(8.99)).zones.find((zone) => zone.direction === "LONG");
    expect(belowBodyMidpoint?.invalidated).toBe(false);

    const beyondFullBoundary = detectSMCZones(zoneFixture(8.09)).zones.find((zone) => zone.direction === "LONG");
    expect(beyondFullBoundary?.invalidated).toBe(true);
    expect(bestZone(zoneFixture(8.09), "LONG")).toBeNull();
  });
});


describe("independent structural OB candidates", () => {
  it("exposes every valid matching zone without collapsing to bestZone", () => {
    const candles = [
      ohlc(0, 9.0, 9.5, 8.5, 9.0),
      ohlc(1, 9.2, 9.8, 8.7, 9.5),
      ohlc(2, 9.5, 10.0, 8.1, 9.4),
      ohlc(3, 9.3, 9.7, 8.6, 9.1),
      ohlc(4, 9.1, 9.8, 8.2, 8.5),
      ohlc(5, 10.0, 10.8, 9.9, 10.5),
      ohlc(6, 10.5, 10.9, 10.1, 10.8),
      ohlc(7, 9.0, 10.2, 8.99, 9.0),
      ohlc(8, 10.1, 10.15, 10.05, 10.1),
      ohlc(9, 10.1, 10.15, 10.05, 10.1),
    ];
    const candidates = detectOrderBlocks(candles, "LONG");
    expect(candidates.length).toBeGreaterThanOrEqual(1);
    expect(candidates.every((candidate) => candidate.direction === "LONG" && !candidate.invalidated)).toBe(true);
    expect(candidates[0]).toHaveProperty("high");
    expect(candidates[0]).toHaveProperty("low");
  });

  it("returns no candidates for the opposite direction when none qualify", () => {
    const candles = [
      ohlc(0, 9.0, 9.5, 8.5, 9.0),
      ohlc(1, 9.2, 9.8, 8.7, 9.5),
      ohlc(2, 9.5, 10.0, 8.1, 9.4),
      ohlc(3, 9.3, 9.7, 8.6, 9.1),
      ohlc(4, 9.1, 9.8, 8.2, 8.5),
      ohlc(5, 10.0, 10.8, 9.9, 10.5),
      ohlc(6, 10.5, 10.9, 10.1, 10.8),
      ohlc(7, 9.0, 10.2, 8.99, 9.0),
      ohlc(8, 10.1, 10.15, 10.05, 10.1),
      ohlc(9, 10.1, 10.15, 10.05, 10.1),
    ];
    expect(detectOrderBlocks(candles, "SHORT")).toHaveLength(0);
  });
});

describe("independent Mitigation Block detection", () => {
  const originAndFirstTap = (): Candle[] => [
    ohlc(0, 9.0, 9.5, 8.5, 9.0),
    ohlc(1, 9.2, 9.8, 8.7, 9.5),
    ohlc(2, 9.5, 10.0, 8.1, 9.4),
    ohlc(3, 9.3, 9.7, 8.6, 9.1),
    ohlc(4, 9.1, 9.8, 8.2, 8.5),
    ohlc(5, 10.0, 10.8, 9.9, 10.5),
    ohlc(6, 10.5, 10.9, 10.1, 10.8),
    ohlc(7, 9.0, 10.2, 8.7, 9.0),
    ohlc(8, 10.1, 10.15, 10.05, 10.1),
    ohlc(9, 10.1, 10.15, 10.05, 10.1),
  ];

  it("does not form a Mitigation Block for an origin that has only its first mitigation", () => {
    const blocks = detectMitigationBlocks(originAndFirstTap(), "LONG");
    expect(blocks.some((block) => block.firstMitigatedAtTs === 7)).toBe(false);
  });

  it("forms a separate candidate only after the target OB is left and later retested", () => {
    const candles = originAndFirstTap();
    candles.push(ohlc(10, 9.0, 10.2, 8.7, 9.0));
    const block = detectMitigationBlocks(candles, "LONG")
      .find((candidate) => candidate.firstMitigatedAtTs === 7);
    expect(block).toMatchObject({
      direction: "LONG",
      high: 10.0,
      low: 8.1,
      firstMitigatedAtTs: 7,
      retestedAtTs: 10,
    });
    expect(block?.origin).toBeDefined();
  });

  it("excludes an origin OB invalidated by a source-timeframe close", () => {
    const candles = originAndFirstTap();
    candles.push(ohlc(10, 8.2, 8.3, 7.9, 8.0));
    candles.push(ohlc(11, 9.7, 9.75, 9.55, 9.6));
    expect(detectMitigationBlocks(candles, "LONG")).toHaveLength(0);
  });
});

describe("independent FVG detection and lifecycle", () => {
  it("detects bullish FVGs independently and counts a boundary touch without consuming them", () => {
    const candles = [
      ohlc(1, 99, 100, 98, 99),
      ohlc(2, 100, 104, 99, 103),
      ohlc(3, 103, 105, 102, 104),
      ohlc(4, 104, 106, 103, 105),
      ohlc(5, 103, 104, 102, 102.5),
    ];
    const gaps = detectFVGs(candles, "LONG");
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({
      high: 102,
      low: 100,
      tapped: true,
      invalidated: false,
      firstTapIndex: 4,
    });
  });

  it("invalidates a bullish FVG only after a source-timeframe close below its far boundary", () => {
    const candles = [
      ohlc(1, 99, 100, 98, 99),
      ohlc(2, 100, 104, 99, 103),
      ohlc(3, 103, 105, 102, 104),
      ohlc(4, 101, 102, 98, 99),
    ];
    const gap = detectFVGs(candles, "LONG")[0];
    expect(gap?.tapped).toBe(true);
    expect(gap?.invalidated).toBe(true);
    expect(gap?.invalidationIndex).toBe(3);
  });

  it("detects bearish FVGs and applies the mirrored full-boundary invalidation", () => {
    const candles = [
      ohlc(1, 104, 105, 103, 104),
      ohlc(2, 104, 105, 100, 101),
      ohlc(3, 101, 102, 99, 100),
      ohlc(4, 102, 104, 101, 103.5),
    ];
    const gap = detectFVGs(candles, "SHORT")[0];
    expect(gap).toMatchObject({
      high: 103,
      low: 102,
      tapped: true,
      invalidated: true,
      invalidationIndex: 3,
    });
  });

  it("keeps multiple FVGs as separate records", () => {
    const candles = [
      ohlc(1, 99, 100, 98, 99),
      ohlc(2, 100, 104, 99, 103),
      ohlc(3, 103, 105, 102, 104),
      ohlc(4, 104, 106, 103, 105),
      ohlc(5, 105, 108, 104, 107),
      ohlc(6, 107, 109, 107, 108),
    ];
    expect(detectFVGs(candles, "LONG")).toHaveLength(2);
  });
});


describe("structural POI candidate collection", () => {
  it("keeps valid OB and FVG candidates as separate records without consuming tapped candidates", () => {
    const candles = [
      ohlc(1, 99, 100, 98, 99),
      ohlc(2, 100, 104, 99, 103),
      ohlc(3, 103, 105, 102, 104),
      ohlc(4, 104, 106, 103, 105),
      ohlc(5, 103, 104, 102, 102.5),
    ];
    const candidates = detectStructuralPOICandidates(candles, "LONG");
    const fvgs = candidates.filter((candidate) => candidate.kind === "FVG");
    expect(fvgs).toHaveLength(1);
    expect(fvgs[0].gap.tapped).toBe(true);
    expect(fvgs[0].gap.invalidated).toBe(false);
    expect(new Set(candidates.map((candidate) => candidate.id)).size).toBe(candidates.length);
  });

  it("does not return invalidated FVG candidates", () => {
    const candles = [
      ohlc(1, 99, 100, 98, 99),
      ohlc(2, 100, 104, 99, 103),
      ohlc(3, 103, 105, 102, 104),
      ohlc(4, 101, 102, 98, 99),
    ];
    expect(detectStructuralPOICandidates(candles, "LONG").filter((candidate) => candidate.kind === "FVG")).toHaveLength(0);
  });
});


describe("confirmed breaker role reversal", () => {
  const failedBearishOB = {
    id: "OB_BEAR_1",
    direction: "SHORT" as const,
    candle: ohlc(1, 10, 12, 9, 11),
    high: 12,
    low: 9,
    open: 10,
    close: 11,
    midpoint: 10.5,
    hasSweep: true,
    sweepPrice: 12,
    fvg: { top: 11, bottom: 10, midpoint: 10.5 },
    bosCandleIndex: 2,
    tapCount: 0,
    isMitigated: false,
    isSpent: true,
    isValid: false,
  };

  it("does not promote a failed OB without a close through its boundary", () => {
    const candles = [
      failedBearishOB.candle,
      ohlc(2, 11, 12, 10, 11),
      ohlc(3, 11, 11.5, 9.5, 10),
    ];
    expect(detectBreakersAndIFVG(candles, "LONG", [failedBearishOB]).breakers).toHaveLength(0);
  });

  it("does not promote a failed OB until a post-break retest rejects the zone", () => {
    const candles = [
      failedBearishOB.candle,
      ohlc(2, 12, 13, 11.5, 12.5),
      ohlc(3, 12.5, 14, 12.1, 13.5),
    ];
    expect(detectBreakersAndIFVG(candles, "LONG", [failedBearishOB]).breakers).toHaveLength(0);
  });

  it("confirms a bullish breaker only after close-through and opposite-side retest", () => {
    const candles = [
      failedBearishOB.candle,
      ohlc(2, 12, 13, 11.5, 12.5),
      ohlc(3, 12.5, 13, 11.8, 12.6),
    ];
    const result = detectBreakersAndIFVG(candles, "LONG", [failedBearishOB]);
    expect(result.breakers).toHaveLength(1);
    expect(result.breakers[0]).toMatchObject({
      direction: "LONG",
      high: 12,
      low: 9,
      flippedAtTs: 2,
    });
  });
});


describe("Breaker Block structural POI candidates", () => {
  it("includes only confirmed role-reversal breakers when failed OB evidence is supplied", () => {
    const failedBearishOB = {
      id: "OB_BEAR_CANDIDATE",
      direction: "SHORT" as const,
      candle: ohlc(1, 10, 12, 9, 11),
      high: 12,
      low: 9,
      open: 10,
      close: 11,
      midpoint: 10.5,
      hasSweep: true,
      sweepPrice: 12,
      fvg: { top: 11, bottom: 10, midpoint: 10.5 },
      bosCandleIndex: 1,
      tapCount: 0,
      isMitigated: false,
      isSpent: true,
      isValid: false,
    };
    const candles = [
      failedBearishOB.candle,
      ohlc(2, 12, 13, 11.5, 12.5),
      ohlc(3, 12.5, 13, 11.8, 12.6),
    ];
    const candidates = detectStructuralPOICandidates(candles, "LONG", [failedBearishOB]);
    const breakers = candidates.filter((candidate) => candidate.kind === "BREAKER_BLOCK");
    expect(breakers).toHaveLength(1);
    expect(breakers[0]).toMatchObject({
      kind: "BREAKER_BLOCK",
      direction: "LONG",
      high: 12,
      low: 9,
      ts: 2,
    });
  });

  it("does not invent a Breaker Block without failed-OB evidence", () => {
    const candles = [
      ohlc(1, 10, 12, 9, 11),
      ohlc(2, 12, 13, 11.5, 12.5),
      ohlc(3, 12.5, 13, 11.8, 12.6),
    ];
    expect(detectStructuralPOICandidates(candles, "LONG").some(
      (candidate) => candidate.kind === "BREAKER_BLOCK",
    )).toBe(false);
  });
});
