import { describe, expect, it } from "vitest";
import { setupLifecycleKey } from "./backtest";

const base = {
  direction: "LONG" as const,
  setup2: false,
  poiTs: 1_795_608_000_000,
  poiHigh: 58915.46,
  poiLow: 57326.21,
  sweepTs: 1_795_780_800_000,
  sweepTimeframe: "4H",
  sweepLevel: 59950,
};

describe("Setup 1 single POI/sweep lifecycle", () => {
  it("returns the same identity for repeated SCOB/CHoCH confirmations from the same POI and sweep", () => {
    const firstConfirmation = setupLifecycleKey(base);
    const laterConfirmation = setupLifecycleKey({ ...base });
    expect(laterConfirmation).toBe(firstConfirmation);
  });

  it("allows a genuinely new sweep to create a new setup lifecycle", () => {
    expect(setupLifecycleKey({ ...base, sweepTs: base.sweepTs! + 14_400_000 }))
      .not.toBe(setupLifecycleKey(base));
  });

  it("allows a genuinely new POI to create a new setup lifecycle", () => {
    expect(setupLifecycleKey({ ...base, poiTs: base.poiTs + 14_400_000 }))
      .not.toBe(setupLifecycleKey(base));
  });

  it("keeps Setup 2 identity bound to its protected-level and raid instance", () => {
    const setup2 = setupLifecycleKey({
      ...base, setup2: true, setup2ProtectedLevelTs: 100, setup2RaidTs: 200,
    });
    expect(setupLifecycleKey({
      ...base, setup2: true, setup2ProtectedLevelTs: 100, setup2RaidTs: 200,
      poiTs: 999, sweepTs: 888,
    })).toBe(setup2);
    expect(setupLifecycleKey({
      ...base, setup2: true, setup2ProtectedLevelTs: 100, setup2RaidTs: 201,
    })).not.toBe(setup2);
  });
});
