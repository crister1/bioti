import { describe, expect, it } from "vitest";
import { DERIV_GRANULARITY, DERIV_WS_URL, derivSymbolId } from "./deriv-catalog";
import { normalizeDerivCandle } from "./deriv";

describe("Deriv public WebSocket migration", () => {
  it("uses the current public endpoint without a legacy app_id query", () => {
    expect(DERIV_WS_URL).toBe("wss://api.derivws.com/trading/v1/options/ws/public");
    expect(DERIV_WS_URL).not.toContain("app_id=");
  });

  it("preserves supported synthetic symbol aliases and candle granularities", () => {
    expect(derivSymbolId("JUMP10")).toBe("JD10");
    expect(derivSymbolId("R_50")).toBe("R_50");
    expect(DERIV_GRANULARITY.M5).toBe(300);
    expect(DERIV_GRANULARITY["4H"]).toBe(14_400);
  });

  it("normalizes Deriv candle epochs to milliseconds without inventing volume", () => {
    expect(normalizeDerivCandle({ epoch: 1_700_000_000, open: "10", high: "12", low: "9", close: "11" })).toEqual({
      ts: 1_700_000_000_000,
      open: 10,
      high: 12,
      low: 9,
      close: 11,
      volume: 0,
      source: "deriv",
    });
  });
});
