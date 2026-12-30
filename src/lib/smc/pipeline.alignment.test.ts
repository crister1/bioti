import { describe, expect, it } from "vitest";
import { passesPoiBiasAlignment, processSMCStream } from "./pipeline";
import { MATRIX_A } from "./matrix";
import type { Candle } from "./types";

describe("Canonical dealing-range targets", () => {
  it("does not fabricate TP1 or TP2 when no validated protected-to-external range exists", () => {
    const makeCandles = (count: number, interval: number): Candle[] =>
      Array.from({ length: count }, (_, i) => ({
        ts: 1_700_000_000_000 + i * interval,
        open: 100,
        high: 101,
        low: 99,
        close: 100,
        volume: 100,
      }));
    const result = processSMCStream({
      symbol: "BTC/USDT",
      matrix: MATRIX_A,
      mode: "strict",
      ltfCandles: makeCandles(40, 5 * 60_000),
      mtfCandles: makeCandles(40, 15 * 60_000),
      htfCandles: makeCandles(40, 30 * 60_000),
      assetType: "crypto",
    });
    expect(Number.isFinite(result.tp1)).toBe(false);
    expect(Number.isFinite(result.tp2)).toBe(false);
    expect(result.checklist.find((rule) => rule.key === "premium_discount")?.passed).toBe(false);
    expect(result.confluence.triggered).toBe(false);
  });
});

describe("POI-specific HTF/MTF alignment", () => {
  it("requires MTF alignment for Decisional POIs", () => {
    expect(passesPoiBiasAlignment("DECISIONAL", "LONG", "LONG", "LONG")).toBe(true);
    expect(passesPoiBiasAlignment("DECISIONAL", "LONG", "SHORT", "LONG")).toBe(false);
    expect(passesPoiBiasAlignment("DECISIONAL", "LONG", "RANGING", "LONG")).toBe(false);
    expect(passesPoiBiasAlignment("DECISIONAL", "LONG", undefined, "LONG")).toBe(false);
  });

  it("allows Extreme POIs from HTF bias without MTF alignment", () => {
    expect(passesPoiBiasAlignment("EXTREME", "LONG", "LONG", "LONG")).toBe(true);
    expect(passesPoiBiasAlignment("EXTREME", "LONG", "SHORT", "LONG")).toBe(true);
    expect(passesPoiBiasAlignment("EXTREME", "LONG", "RANGING", "LONG")).toBe(true);
    expect(passesPoiBiasAlignment("EXTREME", "LONG", undefined, "LONG")).toBe(true);
  });

  it("never allows a POI against a directional HTF bias", () => {
    expect(passesPoiBiasAlignment("DECISIONAL", "LONG", "LONG", "SHORT")).toBe(false);
    expect(passesPoiBiasAlignment("EXTREME", "LONG", "SHORT", "SHORT")).toBe(false);
  });

  it("preserves the MTF-governed fallback when HTF is ranging", () => {
    expect(passesPoiBiasAlignment("DECISIONAL", "RANGING", "LONG", "LONG")).toBe(true);
    expect(passesPoiBiasAlignment("EXTREME", "RANGING", "LONG", "LONG")).toBe(true);
    expect(passesPoiBiasAlignment("EXTREME", "RANGING", "SHORT", "LONG")).toBe(false);
    expect(passesPoiBiasAlignment("EXTREME", "RANGING", undefined, "LONG")).toBe(false);
  });

  it("preserves the explicit counter-trend unlock", () => {
    expect(passesPoiBiasAlignment("DECISIONAL", "LONG", "SHORT", "SHORT", true)).toBe(true);
    expect(passesPoiBiasAlignment("EXTREME", "LONG", "SHORT", "SHORT", true)).toBe(true);
  });
});
