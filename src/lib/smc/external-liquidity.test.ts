import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { validateExternalProtectedLevels } from "./external-liquidity";

function makeExternalSweepFixture(sweep: boolean, reclaim = true, invalidateAfterBos = false): Candle[] {
  const candles: Candle[] = Array.from({ length: 30 }, (_, i) => ({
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
  candles[16] = { ...candles[16], open: 94, low: sweep ? 88 : 92, close: reclaim ? 95 : 89 };
  candles[19] = { ...candles[19], high: reclaim ? 112 : 105, close: reclaim ? 111 : 89 };
  for (let i = 20; i < candles.length; i++) {
    candles[i] = { ...candles[i], high: 113, close: 112 };
  }
  if (!reclaim) {
    // Keep every later close above the swept low but below the reclaimed EQL.
    // This verifies that a future unrelated rally cannot retroactively count as
    // the required reclaim after the protected origin has failed to reclaim it.
    for (let i = 17; i < candles.length; i++) {
      candles[i] = { ...candles[i], open: 90, high: 105, low: 88.5, close: 89 };
    }
  }
  if (invalidateAfterBos) {
    candles[25] = { ...candles[25], low: 86, close: 87 };
    // Keep subsequent candles below the swept pool so the invalidation bar cannot
    // be misclassified as a fresh, independently reclaimed protected low.
    for (let i = 26; i < candles.length; i++) {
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


  it("keeps a valid protected origin when the pool reclaim takes more than three HTF candles", () => {
    const candles = makeExternalSweepFixture(true);
    for (const i of [17, 18, 19, 20]) {
      candles[i] = { ...candles[i], open: 89, close: 89, high: 100, low: 88.5 };
    }
    candles[21] = { ...candles[21], open: 90, close: 91, high: 101, low: 89 };
    candles[22] = { ...candles[22], open: 91, close: 92, high: 103, low: 90 };
    candles[23] = { ...candles[23], open: 100, close: 112, high: 113, low: 99 };
    const result = validateExternalProtectedLevels(candles);
    expect(result.protectedLow?.index).toBe(16);
  });

  it("requires a close back inside the swept pool before the protected origin is invalidated", () => {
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

  it("uses valid confirmed structure without imposing a fixed 30-candle minimum", () => {
    const result = validateExternalProtectedLevels(makeExternalSweepFixture(true).slice(0, 29));
    expect(result.protectedLow?.tag).toBe("PROTECTED_LOW");
  });
});
