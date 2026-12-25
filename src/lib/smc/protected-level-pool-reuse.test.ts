import { describe, expect, it } from "vitest";
import { wasPoolAlreadySwept } from "./institutional-structure";

describe("fallback protected-level pool reuse", () => {
  it("rejects a LOW pool already swept by a later wick before the candidate", () => {
    expect(wasPoolAlreadySwept("LOW", 100, 99.9, 101, 0.1)).toBe(true);
    expect(wasPoolAlreadySwept("LOW", 100, 99.91, 101, 0.1)).toBe(false);
  });

  it("rejects a HIGH pool already swept by a later wick before the candidate", () => {
    expect(wasPoolAlreadySwept("HIGH", 100, 99, 100.1, 0.1)).toBe(true);
    expect(wasPoolAlreadySwept("HIGH", 100, 99, 100.09, 0.1)).toBe(false);
  });

  it("does not treat invalid numeric inputs or negative tolerance as a sweep", () => {
    expect(wasPoolAlreadySwept("LOW", 100, Number.NaN, 101, 0.1)).toBe(false);
    expect(wasPoolAlreadySwept("HIGH", 100, 99, Number.POSITIVE_INFINITY, 0.1)).toBe(false);
    expect(wasPoolAlreadySwept("LOW", 100, 99, 101, -0.1)).toBe(false);
  });
});
