import { describe, expect, it } from "vitest";
import { passesPoiBiasAlignment } from "./pipeline";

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
