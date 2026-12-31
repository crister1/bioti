import type { Candle } from "./types";

export type PrimaryObReplayOutcome = "TP1" | "TP2" | "SL" | "BREAKEVEN" | "OPEN";

export interface PrimaryObReplayInput {
  direction: "LONG" | "SHORT";
  /** Conservative directional boundary: LONG=OB high, SHORT=OB low. */
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  /** Closed-LTF candle timestamp of the engine-confirmed first primary-OB tap. */
  tapTs: number;
  candles: Candle[];
}

export interface PrimaryObReplayResult {
  status: "FILLED" | "NO_TAP_CANDLE";
  tapTs: number;
  entry: number;
  outcome: PrimaryObReplayOutcome;
  resolvedTs: number | null;
  tp1Touched: boolean;
  breakevenMoved: boolean;
  rr: number | null;
  bestFavorableR: number;
}

/**
 * Independent first-touch replay for the pre-identified institutional primary OB.
 * It intentionally does not require or inspect LTF CHoCH/SCOB confirmation.
 * All observations are closed provider candles at/after the engine's tap timestamp.
 */
export function replayPrimaryObFirstTouch(input: PrimaryObReplayInput): PrimaryObReplayResult {
  const { direction, entry, sl, tp1, tp2, tapTs } = input;
  const valid = [entry, sl, tp1, tp2, tapTs].every(Number.isFinite) &&
    entry > 0 && sl > 0 && tp1 > 0 && tp2 > 0 && tapTs > 0 &&
    (direction === "LONG" ? sl < entry && tp1 > entry && tp2 > entry
      : sl > entry && tp1 < entry && tp2 < entry);
  if (!valid) throw new Error("Invalid primary-OB replay levels or chronology");

  const risk = Math.abs(entry - sl);
  const candles = input.candles.filter((c) => Number.isFinite(c.ts) && c.ts >= tapTs);
  const tapCandle = candles.find((c) => c.ts === tapTs);
  const base = {
    status: tapCandle ? "FILLED" as const : "NO_TAP_CANDLE" as const,
    tapTs, entry, tp1Touched: false, breakevenMoved: false, bestFavorableR: 0,
  };
  if (!tapCandle) return { ...base, outcome: "OPEN", resolvedTs: null, rr: null };

  let tp1Touched = false;
  let breakevenMoved = false;
  let bestFavorableR = 0;
  let activeSl = sl;
  let entered = false;

  for (const candle of candles) {
    if (!entered) {
      // Engine's tap timestamp is the first closed candle that overlaps the primary OB.
      // The replay models immediate fill at the directional primary-OB boundary.
      entered = true;
    }
    const favorable = direction === "LONG" ? candle.high - entry : entry - candle.low;
    bestFavorableR = Math.max(bestFavorableR, favorable / risk);
    const slPrint = direction === "LONG" ? candle.low <= activeSl : candle.high >= activeSl;
    const tp1Print = direction === "LONG" ? candle.high >= tp1 : candle.low <= tp1;
    const tp2Print = direction === "LONG" ? candle.high >= tp2 : candle.low <= tp2;

    // Ambiguous OHLC bars resolve conservatively: stop before target.
    if (slPrint) {
      const isBe = breakevenMoved;
      return {
        ...base, outcome: isBe ? "BREAKEVEN" : "SL", resolvedTs: candle.ts,
        tp1Touched, breakevenMoved, bestFavorableR,
        rr: isBe ? bestFavorableR : -1,
      };
    }
    if (tp2Print) {
      return { ...base, outcome: "TP2", resolvedTs: candle.ts, tp1Touched: tp1Touched || tp1Print,
        breakevenMoved, bestFavorableR, rr: Math.abs(tp2 - entry) / risk };
    }
    if (tp1Print) tp1Touched = true;

    // Match the existing engine's BE rule: +1R, before TP1, armed at close,
    // and actionable from the following candle.
    const reachedOneR = direction === "LONG" ? candle.high >= entry + risk : candle.low <= entry - risk;
    if (!breakevenMoved && !tp1Touched && reachedOneR) {
      activeSl = entry;
      breakevenMoved = true;
    }
  }

  return { ...base, outcome: "OPEN", resolvedTs: null, tp1Touched, breakevenMoved,
    bestFavorableR, rr: null };
}
