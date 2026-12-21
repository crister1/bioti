import { describe, expect, it } from "vitest";
import { buildPoiConsumptionKey } from "./orchestrator";

describe("physical OB consumption identity", () => {
  const ob = {
    symbol: "BTCUSDT",
    direction: "LONG",
    poiOrigin: "HTF",
    poiTs: 1_800_000_000_000,
    poiHigh: 101250.5,
    poiLow: 100900.25,
  };

  it("identifies the same physical OB independently of matrix and mode", () => {
    // Matrix and mode are intentionally not inputs to this identity.
    const matrixA = buildPoiConsumptionKey(ob);
    const matrixD = buildPoiConsumptionKey({ ...ob });
    expect(matrixA).toBe(matrixD);
  });

  it("keeps different symbols, directions, origins and OB boundaries distinct", () => {
    const base = buildPoiConsumptionKey(ob);
    expect(buildPoiConsumptionKey({ ...ob, symbol: "ETHUSDT" })).not.toBe(base);
    expect(buildPoiConsumptionKey({ ...ob, direction: "SHORT" })).not.toBe(base);
    expect(buildPoiConsumptionKey({ ...ob, poiOrigin: "LTF" })).not.toBe(base);
    expect(buildPoiConsumptionKey({ ...ob, poiHigh: 101251 })).not.toBe(base);
    expect(buildPoiConsumptionKey({ ...ob, poiLow: 100900 })).not.toBe(base);
  });
});
