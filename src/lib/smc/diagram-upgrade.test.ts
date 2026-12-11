// Bióti 16-diagram upgrade — behavioural tests for the new pure modules.
import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { OTE_SWEET, buildProtectedDealingRange, oteBand, readDepth, retracementDepth } from "./dealing-range";
import { findEqualLiquidity, planInstitutionalStop } from "./stop-placement";
import { detectFlipBlocks, detectIfvg } from "./flip-blocks";
import { evaluateLtfTraps } from "./ltf-confirmation";
import { evaluateObCriteria } from "./poi-validation";
import { detectSMCZones } from "./zones";

const mk = (ts: number, o: number, h: number, l: number, c: number, v = 100): Candle => ({ ts, open: o, high: h, low: l, close: c, volume: v });

describe("Diagram 15 — dealing range depth & OTE", () => {
  const r = { high: 200, low: 100 };
  it("measures depth from the external swing (LONG) and finds the 62–79% band", () => {
    expect(retracementDepth(130, r, "LONG")).toBeCloseTo(0.7, 10);
    expect(readDepth(130, r, "LONG")).toMatchObject({ correctHalf: true, inOte: true, beyondProtected: false });
    expect(readDepth(170, r, "LONG").correctHalf).toBe(false); // premium = wrong side for a long
    expect(readDepth(95, r, "LONG").beyondProtected).toBe(true);
    const b = oteBand(r, "LONG");
    expect(b.low).toBeCloseTo(121.4, 6);
    expect(b.high).toBeCloseTo(138.2, 6);
    expect(b.sweet).toBeCloseTo(200 - OTE_SWEET * 100, 6);
  });
  it("mirrors for SHORT and anchors on the protected swing when supplied", () => {
    expect(oteBand(r, "SHORT").low).toBeCloseTo(161.8, 6);
    const candles = Array.from({ length: 20 }, (_, i) => mk(i, 100 + i, 101 + i, 99 + i, 100 + i));
    const range = buildProtectedDealingRange(candles, "LONG", 99);
    expect(range).toMatchObject({ anchor: "PROTECTED_SWING", low: 99, high: 120, externalTarget: 120 });
    expect(buildProtectedDealingRange(candles, "LONG")?.anchor).toBe("EXTREME_FALLBACK");
  });
});

describe("Diagram 16 — institutional stop placement", () => {
  const c = Array.from({ length: 30 }, (_, i) => mk(i, 105, 106, 104.5, 105.5));
  c[10] = mk(10, 105, 106, 100, 105);
  c[20] = mk(20, 105, 106, 100.1, 105);
  it("detects unswept equal lows", () => {
    expect(findEqualLiquidity(c, "LONG", 0.3)).toEqual([{ level: 100, touches: 2, index: 20 }]);
  });
  it("extends a stop that sits right under equal lows, never tightening it", () => {
    const plan = planInstitutionalStop({ direction: "LONG", entry: 104, currentStop: 99.9, poi: { high: 104, low: 102 }, tp2: 120, candles: c, atr14: 1, buffer: 0.2, minRr: 1, sweepExtreme: 100.4 });
    expect(plan.widened).toBe(true);
    expect(plan.stop).toBeCloseTo(99.8, 10);
    const tight = planInstitutionalStop({ direction: "LONG", entry: 104, currentStop: 90, poi: { high: 104, low: 102 }, tp2: 120, candles: c, atr14: 1, buffer: 0.2, minRr: 1, sweepExtreme: 100.4 });
    expect(tight.stop).toBe(90);
  });
  it("moves a stop out of the POI body", () => {
    const plan = planInstitutionalStop({ direction: "LONG", entry: 104, currentStop: 98, poi: { high: 104, low: 102 }, tp2: 120, candles: c.slice(0, 5), atr14: 1, buffer: 0.2, minRr: 1, sweepExtreme: 103 });
    expect(plan.notes.join(" ")).toMatch(/inside the POI body/);
    expect(plan.stop).toBeLessThanOrEqual(98);
  });
});

describe("Diagram 8 — IFVG", () => {
  it("flips a bearish FVG after a displacement close through it (LONG)", () => {
    const base = Array.from({ length: 25 }, (_, i) => mk(i, 100, 101, 99, 100));
    const seq = [...base, mk(25, 100, 100.5, 99.5, 100), mk(26, 99.5, 99.6, 97, 97.2), mk(27, 97.2, 98, 96.5, 97.5), mk(28, 97.5, 103, 97.4, 102.8), mk(29, 102.8, 103.2, 101.5, 102)];
    const g = detectIfvg(seq, "LONG");
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ low: 98, high: 99.5, inversionIndex: 28 });
  });
});

describe("Diagrams 11/12 — LTF fakeout traps", () => {
  const build = () => {
    const a = Array.from({ length: 40 }, (_, i) => mk(i, 105, 106, 104, 105.5));
    a[20] = mk(20, 105, 106, 101, 105.5);
    a[32] = mk(32, 103, 104, 100.5, 102.5);
    a[35] = mk(35, 103, 107, 102.9, 106.5);
    return a;
  };
  const poi = { high: 102, low: 99 };
  const run = (c: Candle[], idx = 35) => evaluateLtfTraps(c, { direction: "LONG", trigger: "CHOCH", poi, atr14: 2, chochIndex: idx }).failures.map((f) => f.trap);
  it("passes a sweep → displacement CHoCH at the POI", () => expect(run(build())).toEqual([]));
  it("flags a CHoCH with no liquidity sweep", () => {
    const c = build(); c[32] = mk(32, 105, 106, 104, 105.5);
    expect(run(c)).toEqual(["CHOCH_NO_SWEEP"]);
  });
  it("flags a weak-body CHoCH", () => {
    const c = build(); c[35] = mk(35, 105, 108, 104, 105.8);
    expect(run(c)).toEqual(["WEAK_DISPLACEMENT"]);
  });
  it("flags a CHoCH printed before the POI tap", () => expect(run(build(), 15)).toContain("PREMATURE_CHOCH"));
  it("flags a SCOB whose sweep candle grabbed no swing liquidity", () => {
    const c = build(); c[32] = mk(32, 105, 106, 104, 105.5);
    const r = evaluateLtfTraps(c, { direction: "LONG", trigger: "SCOB", poi, atr14: 2, scobCandle1Ts: c[31].ts });
    expect(r.failures.map((f) => f.trap)).toEqual(["FAKE_SCOB"]);
  });
});

describe("Diagrams 7 & 13/14 — breaker blocks and OB selection", () => {
  const pre = Array.from({ length: 12 }, (_, i) => mk(i, 9, 9.6, 8.9, 9.2));
  const body = [
    mk(12, 9.0, 9.5, 8.5, 9.0), mk(13, 9.2, 9.8, 8.7, 9.5), mk(14, 9.5, 10.0, 8.1, 9.4), mk(15, 9.3, 9.7, 8.6, 9.1),
    mk(16, 9.1, 9.8, 8.2, 8.5), mk(17, 10.0, 10.8, 9.9, 10.5), mk(18, 10.5, 10.9, 10.1, 10.8),
    mk(19, 10.1, 10.2, 10.05, 10.1), mk(20, 10.1, 10.15, 10.05, 10.1), mk(21, 10.1, 10.15, 10.05, 10.1),
  ];
  const all = [...pre, ...body];
  const zone = () => detectSMCZones(all).zones.find((z) => z.direction === "LONG")!;
  it("accepts a swept, FVG-backed, first-tap OB", () => {
    expect(evaluateObCriteria(all, "LONG", zone().ts)).toMatchObject({ found: true, sweep: true, fvg: true, bos: true, passed: true });
  });
  it("rejects a spent zone (second separate tap)", () => {
    const tapped = [...all, mk(22, 10.1, 10.3, 8.8, 9.9), mk(23, 10.2, 10.5, 10.1, 10.4), mk(24, 10.3, 10.4, 8.7, 10.2)];
    const r = evaluateObCriteria(tapped, "LONG", zone().ts);
    expect(r.spent).toBe(true);
    expect(r.passed).toBe(false);
  });
  it("flips a failed demand OB into a bearish breaker after a displacement close through it", () => {
    const flat = Array.from({ length: 10 }, (_, i) => mk(22 + i, 10.1, 10.2, 10.0, 10.1));
    const flip = detectFlipBlocks([...all, ...flat, mk(32, 10.0, 10.05, 6.5, 6.6)], "SHORT");
    expect(flip).toHaveLength(1);
    expect(flip[0]).toMatchObject({ kind: "BREAKER", direction: "SHORT", flipIndex: 32 });
  });
});
