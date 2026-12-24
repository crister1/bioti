import { describe, expect, it } from "vitest";
import { passesMtfAlignment } from "./mtf-alignment";

describe("optional MTF alignment", () => {
  it("does not block a confirmed direction when MTF disagrees by default", () => {
    expect(passesMtfAlignment("LONG", "SHORT", true)).toBe(true);
  });

  it("blocks disagreement only when the optional filter is enabled", () => {
    expect(passesMtfAlignment("LONG", "SHORT", true, true)).toBe(false);
    expect(passesMtfAlignment("LONG", "LONG", true, true)).toBe(true);
  });

  it("never permits a trade without confirmed directional structure", () => {
    expect(passesMtfAlignment("LONG", "LONG", false)).toBe(false);
  });
});
