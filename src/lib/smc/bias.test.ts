import { describe, expect, it } from "vitest";
import { isMtfHtfAligned } from "./bias";

describe("MTF / HTF bias alignment", () => {
  it("allows bullish entries only when MTF confirms bullish HTF", () => {
    expect(isMtfHtfAligned("LONG", "LONG")).toBe(true);
    expect(isMtfHtfAligned("LONG", "SHORT")).toBe(false);
    expect(isMtfHtfAligned("LONG", "RANGING")).toBe(false);
  });

  it("allows bearish entries only when MTF confirms bearish HTF", () => {
    expect(isMtfHtfAligned("SHORT", "SHORT")).toBe(true);
    expect(isMtfHtfAligned("SHORT", "LONG")).toBe(false);
    expect(isMtfHtfAligned("SHORT", "RANGING")).toBe(false);
  });

  it("preserves the explicitly qualified counter-trend exception", () => {
    expect(isMtfHtfAligned("LONG", "SHORT", true)).toBe(true);
    expect(isMtfHtfAligned("SHORT", "LONG", true)).toBe(true);
  });

  it("does not create a directional mandate when HTF is ranging", () => {
    expect(isMtfHtfAligned("RANGING", "LONG")).toBe(true);
    expect(isMtfHtfAligned("RANGING", "SHORT")).toBe(true);
    expect(isMtfHtfAligned("RANGING", "RANGING")).toBe(false);
    expect(isMtfHtfAligned("RANGING", undefined)).toBe(false);
  });
});
