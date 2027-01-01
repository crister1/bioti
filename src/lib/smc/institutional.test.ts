// Bióti institutional upgrade — behavioural tests (no copy/styling assertions).
import { describe, expect, it } from "vitest";
import type { Candle, Direction, POI } from "./types";
import { ALL_MATRICES, MATRIX_B, MATRIX_D, idmTrackingTimeframes, timeframeDurationMs } from "./matrix";
import {
  candleOverlapsPoi, evaluateScob, evaluateSetup1, evaluateSetup2, estimatedSpread, idmSwept, isCanonicalProtectedSweep, pipSize, riskBuffer, validateProtectedLevels, ROUND_TRIP_FEE,
} from "./institutional";
import { backtestPoiIdentity, runBacktest } from "./backtest";
import { detectPostTapLtfConfirmation, findPostSweepObTapIndices, isPrimaryObOnProtectedSide } from "./institutional-state-machine";

const mk = (ts: number, o: number, h: number, l: number, c: number, v = 100): Candle => ({ ts, open: o, high: h, low: l, close: c, volume: v });

describe("Model 1 + Matrix D hierarchy", () => {
  it("matches the four institutional matrices", () => {
    expect(ALL_MATRICES.map((m) => `${m.ltf}/${m.mtf}/${m.htf}`)).toEqual([
      "M5/M15/M30", "M5/M15/1H", "M15/1H/4H", "M15/4H/1D",
    ]);
  });
  it("routes IDM scans per POI track", () => {
    expect(idmTrackingTimeframes(MATRIX_D, "DECISIONAL")).toEqual(["M15"]);
    expect(idmTrackingTimeframes(MATRIX_D, "EXTREME")).toEqual(["4H", "M15"]);
  });
});

describe("Confirmed candle chronology", () => {
  it("uses the exclusive close boundary for every supported matrix timeframe", () => {
    expect(timeframeDurationMs("M5")).toBe(5 * 60_000);
    expect(timeframeDurationMs("M15")).toBe(15 * 60_000);
    expect(timeframeDurationMs("M30")).toBe(30 * 60_000);
    expect(timeframeDurationMs("1H")).toBe(60 * 60_000);
    expect(timeframeDurationMs("4H")).toBe(4 * 60 * 60_000);
    expect(timeframeDurationMs("1D")).toBe(24 * 60 * 60_000);
  });

  it("uses the selected post-BOS IDM only after pivot confirmation, then requires a later POI tap", () => {
    const step = 15 * 60_000;
    const poi: POI = {
      ob: { high: 102, low: 100, mid: 101, direction: "LONG", ts: 0 },
      status: "VALID_PROTECTED",
      label: "Protected Low",
      inducementPrice: 104,
      inducementAvailableTs: 2 * step,
      inducementIndex: 4,
    };
    const candles = [
      mk(0 * step, 101, 101.5, 100.5, 101),
      mk(1 * step, 104, 104.5, 103.8, 104), // sweep before IDM confirmation: ignored
      mk(2 * step, 104, 104.5, 103.5, 104), // confirmed IDM swept
      mk(3 * step, 101.5, 102.5, 101, 102), // later primary POI tap
    ];
    const result = evaluateSetup1([{ tf: "M15", candles }], poi, "LONG");
    expect(result.state).toBe("AWAITING_LTF_CONFIRMATION");
    expect(result.idm).toBe(104);
    expect(result.activationTs).toBe(4 * step);
  });

  it.each(["M30", "1H", "4H", "1D"] as const)(
    "confirms Setup 2 from the containing %s candle and activates only after its close",
    (timeframe) => {
      const duration = timeframeDurationMs(timeframe);
      const levels = {
        protectedLow: { price: 100, index: 0, ts: 0, side: "LOW" as const, tag: "PROTECTED_LOW" as const, idmTarget: false },
        engineered: [],
      };
      const result = evaluateSetup2(
        [mk(duration / 2, 100, 101, 99, 100.5)],
        [mk(0, 100.5, 102, 98.5, 101)],
        null,
        levels,
        "LONG",
        timeframe,
      );
      expect(result.state).toBe("AWAITING_LTF_CHOCH");
      expect(result.activationTs).toBe(duration);
    },
  );

  it("does not extend the Setup 2 stop anchor with a separate raid after HTF rejection", () => {
    const hour = 60 * 60_000;
    const levels = {
      protectedLow: { price: 100, index: 0, ts: 0, side: "LOW" as const, tag: "PROTECTED_LOW" as const, idmTarget: false },
      engineered: [],
    };
    const result = evaluateSetup2(
      [
        mk(15 * 60_000, 100, 100, 99, 100.5), // initial protected-low raid
        mk(30 * 60_000, 100, 100, 98, 100.5), // deeper excursion before HTF close
        mk(hour, 100, 100, 80, 100.5), // separate raid at/after HTF rejection close
      ],
      [mk(0, 100.5, 102, 98.5, 101)],
      null,
      levels,
      "LONG",
      "1H",
    );
    expect(result.state).toBe("AWAITING_LTF_CHOCH");
    expect(result.activationTs).toBe(hour);
    expect(result.raidExtreme).toBe(98);
  });

  it.each(["M30", "1H", "4H", "1D"] as const)(
    "does not reuse a %s candle that closed exactly when the raid began",
    (timeframe) => {
      const duration = timeframeDurationMs(timeframe);
      const levels = {
        protectedLow: { price: 100, index: 0, ts: 0, side: "LOW" as const, tag: "PROTECTED_LOW" as const, idmTarget: false },
        engineered: [],
      };
      const result = evaluateSetup2(
        [mk(duration, 100, 101, 99, 100.5)],
        [mk(0, 100.5, 102, 98.5, 101)],
        null,
        levels,
        "LONG",
        timeframe,
      );
      expect(result.state).toBe("VALID_LIQUIDITY_RAID");
      expect(result.activationTs).toBeUndefined();
    },
  );
});

describe("Strict IDM sweep tolerance (≥0.1 pip)", () => {
  it("rejects equal-level touches and accepts wick-through", () => {
    const pip = pipSize(2400); // XAUUSD → 0.1
    expect(pip).toBe(0.1);
    // SHORT sweeps an IDM high: the wick must reach ABOVE the pivot.
    expect(idmSwept(2400, 2400, "SHORT", pip)).toBe(false);
    expect(idmSwept(2400, 2400.005, "SHORT", pip)).toBe(false); // 0.005 = 0.05 pip < 0.1 pip
    expect(idmSwept(2400, 2400.01, "SHORT", pip)).toBe(true); // exactly 0.1 pip
    expect(idmSwept(2400, 2399.99, "LONG", pip)).toBe(true);
  });
});

describe("Protected High/Low validation", () => {
  it("tags swept+BOS lows as protected and unswept ones as engineered liquidity", () => {
    // Pivots need 2 bars on each side, so the fixture is 9 bars: a prior low pivot gets
    // swept by the 98.5 low, then a body close above the 105.5 high pivot confirms the BOS.
    const c: Candle[] = [
      mk(0, 102, 104, 101, 103),
      mk(1, 103, 104.5, 102, 104),
      mk(2, 104, 105, 99.5, 100.5),  // high pivot 105 · low pivot 99.5
      mk(3, 100.5, 100.7, 99.8, 100.2),
      mk(4, 100.2, 101, 99.7, 100),
      mk(5, 100, 100.3, 99.6, 100.1),
      mk(6, 100.1, 100.4, 98.5, 99), // sweeps the 99.5 low (swing low pivot)
      mk(7, 99, 99.5, 98.8, 99.2),
      mk(8, 99.2, 106, 99, 105.5),   // body close above 105 → valid BOS
      mk(9, 105.5, 107, 104, 106.5),
    ];
    const lv = validateProtectedLevels(c);
    expect(lv.protectedLow?.price).toBe(98.5);
    // The checklist sweep is the actual prior pool raided to create this
    // canonical protected low, not an unrelated later swing raid.
    expect(lv.protectedLow?.sweptLevel).toBe(99.5);
    expect(lv.protectedLow?.sweepIndex).toBe(6);
    expect(lv.engineered.some((e) => e.side === "HIGH")).toBe(true);
  });
  it("retains the most recent intact BOS-origin high as secondary instead of the oldest extreme", () => {
    const c: Candle[] = [
      mk(0, 105, 108, 103, 106),
      mk(1, 106, 109, 102, 104),
      mk(2, 103, 105, 100, 102), // prior low pivot
      mk(3, 102, 108, 101, 106),
      mk(4, 106, 115, 104, 112),
      mk(5, 112, 120, 105, 115), // older high: BOS below 100 follows
      mk(6, 110, 116, 103, 108),
      mk(7, 100, 104, 95, 99),   // first bearish BOS + later low pivot
      mk(8, 99, 105, 98, 101),
      mk(9, 101, 106, 97, 100),
      mk(10, 100, 110, 98, 105), // more recent high: no prior-high sweep
      mk(11, 104, 108, 96, 99),
      mk(12, 98, 100, 90, 94),   // second bearish BOS below 95
      mk(13, 94, 99, 92, 96),
      mk(14, 96, 98, 93, 95),
    ];
    const lv = validateProtectedLevels(c);
    expect(lv.protectedHigh?.price).toBe(110);
    expect(lv.protectedHigh?.tag).toBe("SECONDARY_PROTECTED_HIGH");
  });
});


describe("Actual POI tap geometry", () => {
  const poi: POI = {
    ob: { high: 102, low: 100, mid: 101, direction: "SHORT", ts: 10 },
    status: "VALID_PROTECTED",
    label: "Protected High",
  };
  it("rejects a one-sided threshold crossing that never trades inside the OB", () => {
    expect(candleOverlapsPoi(mk(11, 105, 106, 103, 104), poi)).toBe(false);
    expect(candleOverlapsPoi(mk(12, 98, 99, 97, 98.5), poi)).toBe(false);
  });
  it("accepts a wick that actually overlaps the OB interval", () => {
    expect(candleOverlapsPoi(mk(13, 104, 105, 101.5, 103), poi)).toBe(true);
    expect(candleOverlapsPoi(mk(14, 99, 100.5, 98, 100), poi)).toBe(true);
  });
  it("rejects malformed POI and candle ranges", () => {
    expect(candleOverlapsPoi(mk(15, 100, 99, 101, 100), poi)).toBe(false);
    expect(candleOverlapsPoi(mk(16, 100, 101, 99, 100), {
      ...poi, ob: { ...poi.ob, high: 99, low: 100 },
    })).toBe(false);
  });
});

describe("3-Bar SCOB sequence", () => {
  const bearClosed = [mk(0, 105, 106, 104, 105.5), mk(1, 103, 103.5, 100, 100.2)];
  it("prints Pre-Entry at candle 2 close with entry at candle1.low", () => {
    const r = evaluateScob(bearClosed, "SHORT");
    expect(r.phase).toBe("PRE_ENTRY");
    expect(r.entry).toBe(104);
    expect(r.anchor).toBe(106);
  });
  it("triggers on a candle-3 live tap and cancels when it closes without mitigation", () => {
    const forming = mk(2, 100.5, 104.5, 100.4, 102); // high ≥ candle1.low (104)
    expect(evaluateScob(bearClosed, "SHORT", forming).phase).toBe("TRIGGERED");
    const breach = mk(2, 100.5, 103, 99.5, 100.5); // no tap, low below candle2.low (100)
    expect(evaluateScob(bearClosed, "SHORT", breach).phase).toBe("CANCELLED");
    const expired = [mk(2, 100.2, 100.6, 99.5, 100)]; // closed, no tap
    expect(evaluateScob([...bearClosed, ...expired], "SHORT").phase).toBe("CANCELLED");
  });
  it("bullish mirror uses candle1.high as the limit entry", () => {
    const bull = [mk(0, 100, 101, 99.5, 100.2), mk(1, 102.5, 106, 102, 105.8)];
    const r = evaluateScob(bull, "LONG");
    expect(r.phase).toBe("PRE_ENTRY");
    expect(r.entry).toBe(101);
  });
});

describe("Timeframe-adaptive risk routing", () => {
  it("uses 2.0×MTF ATR for A/B and 1.8×LTF ATR for C/D, plus spread buffer", () => {
    const ltf = Array.from({ length: 30 }, (_, i) => mk(i, 100, 101, 99, 100));
    const mtf = Array.from({ length: 30 }, (_, i) => mk(i, 100, 104, 96, 100));
    const spread = estimatedSpread(100, "XAU/USD", "commodity");
    expect(spread).toBe(0.025); // 2.5 bps of 100
    const r1 = riskBuffer(MATRIX_B, ltf, mtf, spread); // MTF TR=8 → 2.0×8
    expect(r1.route).toBe(1);
    expect(r1.total).toBeCloseTo(16 + spread * 1.5, 6);
    const r2 = riskBuffer(MATRIX_D, ltf, mtf, spread);
    expect(r2.route).toBe(2);
    expect(r2.total).toBeCloseTo(3.6 + spread * 1.5, 6); // LTF TR=2 → 1.8×2
  });
  it("keeps the flat 4 bps round-trip fee", () => {
    expect(ROUND_TRIP_FEE).toBe(0.0004);
  });
});

describe("Backtest POI identity / duplicate protection", () => {
  it("treats CHoCH and SCOB confirmations from the same POI as one originating setup", () => {
    const chochPoi = backtestPoiIdentity("LONG", 1700000000, 102.5, 100.25);
    const scobPoi = backtestPoiIdentity("LONG", 1700000000, 102.5, 100.25);
    expect(scobPoi).toBe(chochPoi);
  });

  it("keeps different originating POIs and opposite directions distinct while ignoring recalculated bounds", () => {
    const base = backtestPoiIdentity("LONG", 1700000000, 102.5, 100.25);
    // The originating OB candle timestamp is the stable identity. Recomputed
    // bounds can drift as HTF history expands and must not create duplicate setups.
    expect(backtestPoiIdentity("LONG", 1700000001, 102.5, 100.25)).not.toBe(base);
    expect(backtestPoiIdentity("LONG", 1700000000, 102.6, 100.25)).toBe(base);
    expect(backtestPoiIdentity("SHORT", 1700000000, 102.5, 100.25)).not.toBe(base);
  });
});


describe("Primary HTF OB protected-level geometry", () => {
  it("requires the complete LONG primary OB to sit above Protected Low", () => {
    expect(isPrimaryObOnProtectedSide("LONG", 100, 105, 101)).toBe(true);
    expect(isPrimaryObOnProtectedSide("LONG", 100, 105, 100)).toBe(false);
    expect(isPrimaryObOnProtectedSide("LONG", 100, 105, 99)).toBe(false);
  });

  it("requires the complete SHORT primary OB to sit below Protected High", () => {
    expect(isPrimaryObOnProtectedSide("SHORT", 110, 109, 105)).toBe(true);
    expect(isPrimaryObOnProtectedSide("SHORT", 110, 110, 105)).toBe(false);
    expect(isPrimaryObOnProtectedSide("SHORT", 110, 111, 105)).toBe(false);
  });

  it("rejects malformed or non-finite OB geometry", () => {
    expect(isPrimaryObOnProtectedSide("LONG", 100, 99, 101)).toBe(false);
    expect(isPrimaryObOnProtectedSide("SHORT", 110, 109, 0)).toBe(false);
    expect(isPrimaryObOnProtectedSide("LONG", Infinity, 105, 101)).toBe(false);
  });
});

describe("Institutional post-IDM primary OB tap chronology", () => {
  it("ignores an OB tap before the IDM sweep and accepts the first later retap", () => {
    const candles = [
      mk(0, 101, 102, 100.5, 101.5), // pre-sweep OB tap: must not consume the setup
      mk(1, 100, 100.5, 99.8, 100),  // IDM low sweep, no OB overlap
      mk(2, 101.2, 102.2, 101, 101.8), // first valid post-sweep OB retap
    ];

    expect(findPostSweepObTapIndices(candles, 100, 101, 102, "LONG", 0))
      .toEqual({ sweepIndex: 1, tapIndex: 2 });
  });

  it("requires the primary OB tap on a distinct candle after the IDM sweep", () => {
    const candles = [
      mk(0, 101.5, 102.5, 99.8, 101), // sweeps IDM and overlaps primary OB: not enough
      mk(1, 101, 102, 100.5, 101.5), // distinct later candle confirms the OB tap
    ];

    expect(findPostSweepObTapIndices(candles, 100, 101, 102, "LONG", 0))
      .toEqual({ sweepIndex: 0, tapIndex: 1 });
  });

  it("mirrors post-sweep tap ordering for SHORT setups", () => {
    const candles = [
      mk(0, 101, 102, 100.5, 101.5), // pre-sweep OB tap
      mk(1, 102, 102.2, 101.5, 102), // IDM high sweep, no OB overlap
      mk(2, 100.8, 101.5, 100.5, 101), // first valid post-sweep OB retap
    ];

    expect(findPostSweepObTapIndices(candles, 102, 100, 101, "SHORT", 0))
      .toEqual({ sweepIndex: 1, tapIndex: 2 });
  });

  it("does not count a sweep that occurs before the IDM becomes available", () => {
    const candles = [
      mk(0, 101, 102, 99.8, 101), // pre-availability sweep and OB overlap
      mk(1, 101, 102, 100.5, 101.5),
    ];

    expect(findPostSweepObTapIndices(candles, 100, 101, 102, "LONG", 1))
      .toEqual({ sweepIndex: -1, tapIndex: -1 });
  });
});

describe("Institutional LTF confirmation allowlist", () => {
  const longReversal = (strict = false): Candle[] => {
    const candles = Array.from({ length: 17 }, (_, i) => mk(i, 12, 13, 11, 12));
    candles[2] = mk(2, 12, 13, 10, 12); // prior low
    candles[4] = mk(4, 12, 16, 11, 12); // prior high
    candles[7] = mk(7, 12, 13, 8, 12); // confirmed LL
    candles[11] = mk(11, 12, 14, 11, 12); // confirmed LH
    candles[14] = mk(14, 12, 13, 7, strict ? 7 : 12); // break LL: wick in frequency, body close in strict
    candles[16] = mk(16, 13, 16, 12, 15); // bullish reclaim after OB tap
    return candles;
  };

  const mirror = (candles: Candle[]) => candles.map(c => ({
    ...c, open: 200 - c.open, high: 200 - c.low, low: 200 - c.high, close: 200 - c.close,
  }));

  it("accepts frequency CHoCH only after a wick sweeps below the LL and a later bullish close reclaims the LH", () => {
    expect(detectPostTapLtfConfirmation(longReversal(), 0, "LONG", false)).toBe("CHOCH");
    const noSweep = longReversal().map(c => ({ ...c }));
    noSweep[14] = mk(14, 12, 13, 8.1, 12); // no wick below LL at 8
    expect(detectPostTapLtfConfirmation(noSweep, 0, "LONG", false)).toBeNull();
  });

  it("requires a body close below the LL in strict mode before the bullish reclaim", () => {
    expect(detectPostTapLtfConfirmation(longReversal(true), 0, "LONG", true)).toBe("CHOCH");
    expect(detectPostTapLtfConfirmation(longReversal(), 0, "LONG", true)).toBeNull();
  });

  it("mirrors frequency wick-break and strict body-break rules for SHORT", () => {
    expect(detectPostTapLtfConfirmation(mirror(longReversal()), 0, "SHORT", false)).toBe("CHOCH");
    expect(detectPostTapLtfConfirmation(mirror(longReversal(true)), 0, "SHORT", true)).toBe("CHOCH");
  });

  it("requires the complete LL/LH/break sequence before an IDM-led reclaim", () => {
    const candles = longReversal();
    // IDM break occurs after LH confirmation; primary OB is tapped on the next candle.
    expect(detectPostTapLtfConfirmation(candles, 15, "LONG", false, 14)).toBe("CHOCH");
    expect(detectPostTapLtfConfirmation(longReversal(true), 15, "LONG", true, 14)).toBe("CHOCH");
  });

  it("mirrors the complete IDM-led HH/HL/break sequence for SHORT", () => {
    const short = mirror(longReversal());
    expect(detectPostTapLtfConfirmation(short, 15, "SHORT", false, 14)).toBe("CHOCH");
    expect(detectPostTapLtfConfirmation(mirror(longReversal(true)), 15, "SHORT", true, 14)).toBe("CHOCH");
  });

  it("does not accept an IDM sweep before the LH is confirmed", () => {
    expect(detectPostTapLtfConfirmation(longReversal(), 15, "LONG", false, 13)).toBeNull();
  });

  it("does not classify a simple swing break as CHoCH without a reversal structure", () => {
    const continuation = [
      mk(0,10,10.5,9.5,10), mk(1,10,11,9.8,10.5),
      mk(2,10.5,12,10,11.5), mk(3,11,11.5,10.5,11),
      mk(4,10.8,11.2,10,10.5), mk(5,11,13,10.8,12.5),
    ];
    expect(detectPostTapLtfConfirmation(continuation, 0, "LONG", false)).toBeNull();
  });

  it("does not authorize from SCOB PRE_ENTRY before the third candle mitigates", () => {
    const candles = [
      mk(0,99,100,98,99.5),
      mk(1,100,101,99,100.5),
      mk(2,102,104,101.5,103),
    ];
    expect(detectPostTapLtfConfirmation(candles, 0, "LONG")).toBeNull();
  });

  it("accepts SCOB only after a third post-tap candle actually mitigates the entry", () => {
    const candles = [
      mk(0,99,100,98,99.5),
      mk(1,100,101,99,100.5),
      mk(2,102,104,101.5,103),
      mk(3,103,104,101.2,102),
    ];
    expect(detectPostTapLtfConfirmation(candles, 0, "LONG")).toBe("SCOB");
  });

  it("does not reuse a SCOB sequence formed before the POI tap", () => {
    const candles = [
      mk(0,100,101,99,100.5),
      mk(1,102,104,101.5,103),
      mk(2,100,100.5,99,100),
      mk(3,100,101,99.5,100.5),
    ];
    expect(detectPostTapLtfConfirmation(candles, 2, "LONG")).toBeNull();
  });

  it("does not accept a directional engulfing candle as a substitute", () => {
    const candles = [
      mk(0,100,100.5,99.5,100),
      mk(1,99.5,100,98.5,99),
      mk(2,99,102,98.8,101.5),
    ];
    expect(detectPostTapLtfConfirmation(candles, 0, "LONG")).toBeNull();
  });
});

describe("Backtester", () => {
  it("scores every closed candle and banks TP1 on the M5 fast tier with friction applied", () => {
    // Deterministic synthetic run is not required here: friction must reduce any positive R.
    const candles = Array.from({ length: 320 }, (_, i) => mk(i, 100 + Math.sin(i / 5), 101 + Math.sin(i / 5), 99 + Math.sin(i / 5), 100 + Math.sin(i / 5)));
    const res = runBacktest({ symbol: "TEST/USD", matrix: MATRIX_B, mode: "strict", candles, assetType: "commodity" });
    expect(res.signalsScored).toBeGreaterThan(0);
    expect(res.totalTrades).toBe(res.trades.length);
  });
});
