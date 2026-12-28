import type { Candle, CHoCHResult, Direction, Mode } from "./types";
import { findSwings } from "./liquidity";
import { detectLiquiditySweep } from "./sweep";
import { structureLevelDepth, structurePointDepth } from "./structure-depth";

/**
 * FREQUENCY MODE (diagram 2) — Signature A: wick-only liquidity raid of the range extreme.
 * Signature B: a BODY CLOSE through the EXACT minor swing that immediately preceded the raid.
 * A close through any other internal minor level (diagram 3) is NOT a CHoCH.
 */
function chochFrequency(candles: Candle[], direction: Direction): CHoCHResult {
  const sweep = detectLiquiditySweep(candles, direction);
  if (!sweep.swept || sweep.index == null) {
    return { valid: false, validationType: "NONE", message: "Whales haven't raided the honey pot yet" };
  }
  const preRaidOpposite = sweep.preRaidMinor;
  if (preRaidOpposite == null) {
    return { valid: false, validationType: "NONE", preRaidLevel: sweep.level, sweepPrice: sweep.price, message: "No pre-raid minor level" };
  }

  // SHALLOW STRUCTURE FILTER — breaking a micro pullback is a trap, not a CHoCH.
  const depth = structureLevelDepth(candles, preRaidOpposite, direction === "SHORT" ? "HL" : "LH", sweep.index);
  if (!depth.isValidForChoch) {
    return { valid: false, validationType: "NONE", preRaidLevel: preRaidOpposite, sweepPrice: sweep.price, message: `Invalid CHoCH — ${depth.reason}` };
  }

  for (let i = sweep.index + 1; i < candles.length; i++) {
    const c = candles[i];
    // Strict body close beyond the pre-raid minor level — a wick through it is only a sweep.
    if (direction === "SHORT" && c.close < preRaidOpposite) {
      return { valid: true, validationType: "BODY_CHOCH_FREQUENCY", preRaidLevel: preRaidOpposite, sweepPrice: sweep.price, message: "A+ still valid", index: i, ts: c.ts, direction };
    }
    if (direction === "LONG" && c.close > preRaidOpposite) {
      return { valid: true, validationType: "BODY_CHOCH_FREQUENCY", preRaidLevel: preRaidOpposite, sweepPrice: sweep.price, message: "A+ still valid", index: i, ts: c.ts, direction };
    }
  }
  return { valid: false, validationType: "NONE", preRaidLevel: preRaidOpposite, sweepPrice: sweep.price, message: "Sweep locked, awaiting body close" };
}

/**
 * Find the most recent BOS using a min-heap of unbroken prior swing levels.
 * This is exactly equivalent to scanning every swing against every later candle,
 * but reduces that nested O(swings × candles) search to O(n log n).
 * For same-candle ties, the original ascending-pivot loop retained the earliest swing.
 */
export function findLatestBreak(
  candles: Candle[],
  pivots: number[],
  direction: Direction,
  minBarsAfterPivot = 1,
): { swing: number; at: number } | null {
  type Candidate = { key: number; index: number };
  const heap: Candidate[] = [];
  const push = (candidate: Candidate) => {
    let i = heap.length;
    heap.push(candidate);
    while (i > 0) {
      const parent = (i - 1) >>> 1;
      if (heap[parent].key <= candidate.key) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = candidate;
  };
  const pop = () => {
    const root = heap[0];
    const tail = heap.pop()!;
    if (heap.length) {
      let i = 0;
      while (true) {
        const left = i * 2 + 1;
        const right = left + 1;
        if (left >= heap.length) break;
        const child = right < heap.length && heap[right].key < heap[left].key ? right : left;
        if (heap[child].key >= tail.key) break;
        heap[i] = heap[child];
        i = child;
      }
      heap[i] = tail;
    }
    return root;
  };

  let pivotCursor = 0;
  let latest: { swing: number; at: number } | null = null;
  for (let i = 0; i < candles.length; i++) {
    // A pivot can only be broken by a candle after the pivot candle itself.
    while (pivotCursor < pivots.length && pivots[pivotCursor] + minBarsAfterPivot <= i) {
      const swing = pivots[pivotCursor++];
      const level = direction === "LONG" ? candles[swing].high : candles[swing].low;
      // Negating SHORT levels turns "level > close" into the same min-heap query.
      push({ key: direction === "LONG" ? level : -level, index: swing });
    }
    const candle = candles[i];
    const directionalBody = direction === "LONG" ? candle.close > candle.open : candle.close < candle.open;
    if (!directionalBody) continue;
    const threshold = direction === "LONG" ? candle.close : -candle.close;
    let earliestSwing = Infinity;
    while (heap.length && heap[0].key < threshold) {
      earliestSwing = Math.min(earliestSwing, pop().index);
    }
    if (earliestSwing !== Infinity && (!latest || i > latest.at)) {
      latest = { swing: earliestSwing, at: i };
    }
  }
  return latest;
}

/**
 * STRICT MODE (diagram 1).
 *
 * Bearish path:
 *  1. Find the MOST RECENT bullish BOS — a body close above a prior swing high.
 *  2. The valid Higher Low is the lowest wick of the pullback phase that produced that BOS
 *     (between the broken swing high and the breaking candle). Internal minor lows printed
 *     later never qualify (diagram 3 = invalid).
 *  3. Bearish CHoCH triggers only on a subsequent BODY CLOSE below that valid_HL_price.
 *     A wick below it with a close back above is a Liquidity Sweep, not a CHoCH.
 *
 * Bullish path is the exact mirror (valid_LH_price after the most recent bearish BOS).
 */
/**
 * "No wick blocking" break test used by strict CHoCH confirmation.
 * The candle must have a directional body and close fully beyond the level.
 */
export function bodyBreaks(c: Candle, level: number, dir: Direction): boolean {
  if (dir === "SHORT") return c.close < c.open && c.close < level;
  return c.close > c.open && c.close > level;
}

function chochStrict(candles: Candle[], direction: Direction): CHoCHResult {
  const { highs, lows } = findSwings(candles);

  // Structural points are located with confirmed swing pivots, but their reference
  // prices are the pivot candles' CLOSES (not wick extremes).
  if (direction === "LONG") {
    let llIndex = -1;
    for (let i = lows.length - 1; i > 0; i--) {
      if (candles[lows[i]].close < candles[lows[i - 1]].close) {
        llIndex = lows[i];
        break;
      }
    }
    if (llIndex < 0) {
      return { valid: false, validationType: "NONE", message: "No body-close confirmed Lower Low" };
    }

    const lhCandidates = highs.filter((index) => index > llIndex);
    let lhIndex = -1;
    for (let i = lhCandidates.length - 1; i >= 0; i--) {
      const priorHigh = [...highs].reverse().find((index) => index < lhCandidates[i]);
      if (priorHigh != null && candles[lhCandidates[i]].close < candles[priorHigh].close) {
        lhIndex = lhCandidates[i];
        break;
      }
    }
    if (lhIndex < 0) {
      return { valid: false, validationType: "NONE", preRaidLevel: candles[llIndex].close, message: "Lower Low confirmed — awaiting a body-close Lower High" };
    }

    const level = candles[lhIndex].close;
    for (let i = lhIndex + 1; i < candles.length; i++) {
      if (bodyBreaks(candles[i], level, "LONG")) {
        return { valid: true, validationType: "BODY_CHOCH_STRICT", preRaidLevel: level, message: "Bullish CHoCH — body close above the Lower High body-close level", index: i, ts: candles[i].ts, direction };
      }
    }
    return { valid: false, validationType: "NONE", preRaidLevel: level, message: "Lower Low and Lower High confirmed — awaiting bullish body close above the Lower High" };
  }

  let hhIndex = -1;
  for (let i = highs.length - 1; i > 0; i--) {
    if (candles[highs[i]].close > candles[highs[i - 1]].close) {
      hhIndex = highs[i];
      break;
    }
  }
  if (hhIndex < 0) {
    return { valid: false, validationType: "NONE", message: "No body-close confirmed Higher High" };
  }

  const hlCandidates = lows.filter((index) => index > hhIndex);
  let hlIndex = -1;
  for (let i = hlCandidates.length - 1; i >= 0; i--) {
    const priorLow = [...lows].reverse().find((index) => index < hlCandidates[i]);
    if (priorLow != null && candles[hlCandidates[i]].close > candles[priorLow].close) {
      hlIndex = hlCandidates[i];
      break;
    }
  }
  if (hlIndex < 0) {
    return { valid: false, validationType: "NONE", preRaidLevel: candles[hhIndex].close, message: "Higher High confirmed — awaiting a body-close Higher Low" };
  }

  const level = candles[hlIndex].close;
  for (let i = hlIndex + 1; i < candles.length; i++) {
    if (bodyBreaks(candles[i], level, "SHORT")) {
      return { valid: true, validationType: "BODY_CHOCH_STRICT", preRaidLevel: level, message: "Bearish CHoCH — body close below the Higher Low body-close level", index: i, ts: candles[i].ts, direction };
    }
  }
  return { valid: false, validationType: "NONE", preRaidLevel: level, message: "Higher High and Higher Low confirmed — awaiting bearish body close below the Higher Low" };
}

export function detectCHoCH(candles: Candle[], direction: Direction, mode: Mode): CHoCHResult {
  if (candles.length < 20) return { valid: false, validationType: "NONE", message: "Insufficient candles" };
  return mode === "frequency" ? chochFrequency(candles, direction) : chochStrict(candles, direction);
}

/**
 * Most recent CHoCH of EITHER direction. Used to reject a bias-direction CHoCH that has
 * since been superseded by an opposing CHoCH printed on the same bias.
 */
export function detectLatestCHoCH(candles: Candle[], mode: Mode): CHoCHResult {
  const long = detectCHoCH(candles, "LONG", mode);
  const short = detectCHoCH(candles, "SHORT", mode);
  if (long.valid && short.valid) return (long.index ?? -1) >= (short.index ?? -1) ? long : short;
  if (long.valid) return long;
  if (short.valid) return short;
  return { valid: false, validationType: "NONE", message: "No CHoCH in either direction" };
}
