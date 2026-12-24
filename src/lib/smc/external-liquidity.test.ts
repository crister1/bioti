import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { validateExternalProtectedLevels } from "./external-liquidity";

function makeExternalSweepFixture(
  sweep: boolean,
  reclaim = true,
  invalidateAfterBos = false,
  distantPool = false,
): Candle[] {
  const raidIndex = distantPool ? 46 : 16;
  const candles: Candle[] = Array.from({ length: distantPool ? 60 : 30 }, (_, i) => ({
    ts: i * 1_800_000,
    open: 100,
    high: 105,
    low: 95,
    close: 100,
    volume: 1,
  }));
  // Two confirmed, near-equal HTF swing lows form an EQL pool.
  candles[4] = { ...candles[4], low: 90 };
  candles[10] = { ...candles[10], low: 90.01 };
  // Confirmed opposing swing high, later broken by a body close.
  candles[13] = { ...candles[13], high: 110 };
  // Candidate protected low: either raids the established EQL or merely forms a low.
  candles[raidIndex] = { ...candles[raidIndex], open: 94, low: sweep ? 88 : 92, close: reclaim ? 95 : 89 };
  candles[raidIndex + 3] = { ...candles[raidIndex + 3], high: reclaim ? 112 : 105, close: reclaim ? 111 : 89 };
  for (let i = raidIndex + 4; i < candles.length; i++) {
    candles[i] = { ...candles[i], high: 113, close: 112 };
  }
  if (!reclaim) {
    for (const i of [1, 2, 3, 4]) {
      candles[raidIndex + i] = { ...candles[raidIndex + i], low: 88.5, close: 89 };
    }
    candles[raidIndex + 5] = { ...candles[raidIndex + 5], high: 112, close: 111 };
  }
  if (invalidateAfterBos) {
    candles[raidIndex + 9] = { ...candles[raidIndex + 9], low: 86, close: 87 };
    // Keep subsequent candles below the swept pool so the invalidation bar cannot
    // be misclassified as a fresh, independently reclaimed protected low.
    for (let i = raidIndex + 10; i < candles.length; i++) {
      candles[i] = { ...candles[i], open: 90, high: 91, low: 88, close: 89 };
    }
  }
  return candles;
}

describe("Setup 2 external HTF liquidity validation", () => {
  it("accepts a confirmed HTF low that sweeps an established equal-low pool and then breaks structure", () => {
    const result = validateExternalProtectedLevels(makeExternalSweepFixture(true));
    expect(result.protectedLow?.tag).toBe("PROTECTED_LOW");
    expect(result.protectedLow?.index).toBe(16);
    expect(result.protectedLow?.price).toBe(88);
  });

  it("accepts a confirmed HTF high that sweeps an established equal-high pool and then breaks structure", () => {
    const mirrored = makeExternalSweepFixture(true).map(c => ({
      ...c,
      open: 200 - c.open,
      high: 200 - c.low,
      low: 200 - c.high,
      close: 200 - c.close,
    }));
    const result = validateExternalProtectedLevels(mirrored);
    expect(result.protectedHigh?.tag).toBe("PROTECTED_HIGH");
    expect(result.protectedHigh?.index).toBe(16);
    expect(result.protectedHigh?.price).toBe(112);
  });

  it("requires a close back inside the swept pool within three HTF candles", () => {
    const result = validateExternalProtectedLevels(makeExternalSweepFixture(true, false));
    expect(result.protectedLow).toBeUndefined();
  });

  it("rejects a protected level that is later closed through", () => {
    const result = validateExternalProtectedLevels(makeExternalSweepFixture(true, true, true));
    expect(result.protectedLow).toBeUndefined();
  });

  it("does not promote a BOS origin when no external swing or equal-low pool was swept", () => {
    const result = validateExternalProtectedLevels(makeExternalSweepFixture(false));
    expect(result.protectedLow).toBeUndefined();
  });

  it("does not promote a sweep before a post-reclaim body-close BOS exists", () => {
    const result = validateExternalProtectedLevels(makeExternalSweepFixture(true).slice(0, 19));
    expect(result.protectedLow).toBeUndefined();
    expect(result.protectedHigh).toBeUndefined();
  });

  it("finds an external pool older than the former 20-candle window", () => {
    const result = validateExternalProtectedLevels(makeExternalSweepFixture(true, true, false, true));
    expect(result.protectedLow?.tag).toBe("PROTECTED_LOW");
    expect(result.protectedLow?.index).toBe(46);
    expect(result.protectedLow?.price).toBe(88);
  });
});
