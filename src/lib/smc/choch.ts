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

/** First pivot index whose candle index is >= target. */
function lowerBoundPivot(pivots: number[], target: number): number {
  let lo = 0;
  let hi = pivots.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pivots[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Last pivot index whose candle index is < target, or -1 when none exists. */
function lastPivotBefore(pivots: number[], target: number): number {
  return lowerBoundPivot(pivots, target) - 1;
}

function chochStrict(candles: Candle[], direction: Direction): CHoCHResult {
  const { highs, lows } = findSwings(candles);
  const pivotConfirmationBars = 2;

  if (direction === "LONG") {
    // Required chronology:
    // confirmed LL → confirmed LH → bearish body close below LL →
    // bullish body close above LH body-close level.
    let sequence: { ll: number; lh: number } | null = null;
    for (let i = lows.length - 1; i >= 1 && !sequence; i--) {
      const ll = lows[i];
      const previousLow = lows[i - 1];
      if (candles[ll].low >= candles[previousLow].low) continue;

      const priorHighPosition = lastPivotBefore(highs, ll);
      if (priorHighPosition < 0) continue;
      const priorHigh = highs[priorHighPosition];
      const firstEligibleHigh = lowerBoundPivot(highs, ll + pivotConfirmationBars + 1);
      for (let j = highs.length - 1; j >= firstEligibleHigh; j--) {
        const lh = highs[j];
        if (candles[lh].high < candles[priorHigh].high &&
            candles[lh].close < candles[priorHigh].close) {
          sequence = { ll, lh };
          break;
        }
      }
    }

    if (!sequence) {
      return { valid: false, validationType: "NONE", message: "Awaiting confirmed LL followed by a confirmed LH" };
    }

    const { ll, lh } = sequence;
    const lhLevel = candles[lh].close;
    let llBodyBreakIndex = -1;
    for (let i = lh + pivotConfirmationBars + 1; i < candles.length; i++) {
      if (bodyBreaks(candles[i], candles[ll].low, "SHORT")) {
        llBodyBreakIndex = i;
        break;
      }
    }
    if (llBodyBreakIndex < 0) {
      return {
        valid: false, validationType: "NONE", preRaidLevel: lhLevel,
        message: "LL and LH confirmed — awaiting bearish body close below the LL swing low",
      };
    }

    for (let i = llBodyBreakIndex + 1; i < candles.length; i++) {
      if (bodyBreaks(candles[i], lhLevel, "LONG")) {
        return {
          valid: true, validationType: "BODY_CHOCH_STRICT", preRaidLevel: lhLevel,
          message: "Bullish CHoCH — confirmed LL → confirmed LH → bearish body close below LL → bullish body close above LH",
          index: i, ts: candles[i].ts, direction,
        };
      }
    }
    return {
      valid: false, validationType: "NONE", preRaidLevel: lhLevel,
      message: "LL body break confirmed — awaiting bullish body close above the LH body-close level",
    };
  }

  // Exact bearish mirror:
  // confirmed HH → confirmed HL → bullish body close above HH →
  // bearish body close below HL body-close level.
  let sequence: { hh: number; hl: number } | null = null;
  for (let i = highs.length - 1; i >= 1 && !sequence; i--) {
    const hh = highs[i];
    const previousHigh = highs[i - 1];
    if (candles[hh].high <= candles[previousHigh].high) continue;

    const priorLowPosition = lastPivotBefore(lows, hh);
    if (priorLowPosition < 0) continue;
    const priorLow = lows[priorLowPosition];
    const firstEligibleLow = lowerBoundPivot(lows, hh + pivotConfirmationBars + 1);
    for (let j = lows.length - 1; j >= firstEligibleLow; j--) {
      const hl = lows[j];
      if (candles[hl].low > candles[priorLow].low &&
          candles[hl].close > candles[priorLow].close) {
        sequence = { hh, hl };
        break;
      }
    }
  }

  if (!sequence) {
    return { valid: false, validationType: "NONE", message: "Awaiting confirmed HH followed by a confirmed HL" };
  }

  const { hh, hl } = sequence;
  const hlLevel = candles[hl].close;
  let hhBodyBreakIndex = -1;
  for (let i = hl + pivotConfirmationBars + 1; i < candles.length; i++) {
    if (bodyBreaks(candles[i], candles[hh].high, "LONG")) {
      hhBodyBreakIndex = i;
      break;
    }
  }
  if (hhBodyBreakIndex < 0) {
    return {
      valid: false, validationType: "NONE", preRaidLevel: hlLevel,
      message: "HH and HL confirmed — awaiting bullish body close above the HH swing high",
    };
  }

  for (let i = hhBodyBreakIndex + 1; i < candles.length; i++) {
    if (bodyBreaks(candles[i], hlLevel, "SHORT")) {
      return {
        valid: true, validationType: "BODY_CHOCH_STRICT", preRaidLevel: hlLevel,
        message: "Bearish CHoCH — confirmed HH → confirmed HL → bullish body close above HH → bearish body close below HL",
        index: i, ts: candles[i].ts, direction,
      };
    }
  }
  return {
    valid: false, validationType: "NONE", preRaidLevel: hlLevel,
    message: "HH body break confirmed — awaiting bearish body close below the HL body-close level",
  };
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
