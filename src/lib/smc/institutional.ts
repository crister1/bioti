/**
 * Institutional structural validation + Dual-POI routing + 3-Bar SCOB + adaptive risk.
 *
 * Pure, headless helpers consumed by pipeline.ts. Every function only reads CLOSED candles,
 * except the SCOB evaluator, which may additionally receive the forming LTF bar (Candle 3).
 */
import type { Candle, Direction, POI, TimeframeMatrix } from "./types";
import { atr } from "./atr";
import { findSwings } from "./liquidity";
import { detectSMCZones, type SMCZone } from "./zones";

// ---------------------------------------------------------------------------------------
// Pip / IDM tolerance
// ---------------------------------------------------------------------------------------

/** Price-scaled pip: EURUSD 1.08 → 0.0001, USDJPY 150 → 0.01, XAU 2400 → 0.1, BTC 60k → 1. */
export function pipSize(price: number): number {
  if (!(price > 0) || !Number.isFinite(price)) return 0.0001;
  return Math.pow(10, Math.floor(Math.log10(price)) - 4);
}

/** IDM sweep = wick strictly beyond the pivot by at least 0.1 pip. Equal-level touches fail. */
export function idmSwept(pivot: number, wickExtreme: number, direction: Direction, pip: number): boolean {
  const tol = 0.1 * pip;
  // LONG setups sweep an IDM low (wick below); SHORT setups sweep an IDM high (wick above).
  return direction === "LONG" ? pivot - wickExtreme >= tol : wickExtreme - pivot >= tol;
}

// ---------------------------------------------------------------------------------------
// Protected High / Protected Low validation
// ---------------------------------------------------------------------------------------

export type StructuralTag = "PROTECTED_LOW" | "PROTECTED_HIGH" | "ENGINEERED_LIQUIDITY";
export interface StructuralLevel {
  price: number;
  index: number;
  ts: number;
  side: "LOW" | "HIGH";
  tag: StructuralTag;
  /** Every non-protected swing is an IDM target usable by Setup 1. */
  idmTarget: boolean;
}

export interface ProtectedLevels {
  protectedLow?: StructuralLevel;
  protectedHigh?: StructuralLevel;
  engineered: StructuralLevel[];
}

/**
 * Track A (LOW) / Track B (HIGH):
 *  1. Multi-point liquidity hunt: the swing's wick sweeps ANY un-swept prior structural/engineered
 *     pool on the same side by ≥0.1 pip, and a body closes back inside the swept level within
 *     REJECT_BARS (wick-only breach / immediate rejection).
 *  2. Entry origin: the swing's wick tip.
 *  3. Displacement: a later candle BODY CLOSE beyond the nearest prior opposite swing (BOS),
 *     before the origin is violated.
 *  4. Swept+BOS → PROTECTED_*. Ordered candidate retention: if the latest protected level is
 *     closed through, fall back to the previous intact one, then to the external dealing-range
 *     anchor (the most extreme BOS-origin swing still intact). Everything else is ENGINEERED_LIQUIDITY.
 */
const REJECT_BARS = 3;
export function validateProtectedLevels(candles: Candle[]): ProtectedLevels {
  const out: ProtectedLevels = { engineered: [] };
  if (candles.length < 10) return out;
  const { highs, lows } = findSwings(candles);
  const pip = pipSize(candles[candles.length - 1].close);
  const tol = 0.1 * pip;

  const lowerBound = (values: number[], target: number) => {
    let lo = 0;
    let hi = values.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (values[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const upperBound = (values: number[], target: number) => {
    let lo = 0;
    let hi = values.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (values[mid] <= target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  // Suffix extrema preserve the exact intact-level retention test in O(1).
  const suffixMinClose = new Float64Array(candles.length + 1);
  const suffixMaxClose = new Float64Array(candles.length + 1);
  suffixMinClose[candles.length] = Infinity;
  suffixMaxClose[candles.length] = -Infinity;
  for (let i = candles.length - 1; i >= 0; i--) {
    suffixMinClose[i] = Math.min(candles[i].close, suffixMinClose[i + 1]);
    suffixMaxClose[i] = Math.max(candles[i].close, suffixMaxClose[i + 1]);
  }

  const evalSide = (side: "LOW" | "HIGH") => {
    const pivots = side === "LOW" ? lows : highs;
    const opp = side === "LOW" ? highs : lows;
    const ext = (c: Candle) => (side === "LOW" ? c.low : c.high);
    const beyond = (a: number, b: number) => (side === "LOW" ? b - a >= tol : a - b >= tol);

    // Keep prior unswept pools ordered by price. A Fenwick tree supports range-existence
    // queries and deletes each pool at most once as subsequent candles raid it.
    const orderedPools = pivots
      .map((pivotIndex) => ({ pivotIndex, price: ext(candles[pivotIndex]) }))
      .sort((a, b) => a.price - b.price || a.pivotIndex - b.pivotIndex);
    const prices = orderedPools.map((pool) => pool.price);
    const orderByPivot = new Map(orderedPools.map((pool, index) => [pool.pivotIndex, index]));
    const poolCount = prices.length;
    const fenwick = new Int32Array(poolCount + 1);
    const active = new Uint8Array(poolCount);

    const add = (index: number, delta: number) => {
      for (let i = index + 1; i <= poolCount; i += i & -i) fenwick[i] += delta;
    };
    const prefixCount = (endExclusive: number) => {
      let total = 0;
      for (let i = endExclusive; i > 0; i -= i & -i) total += fenwick[i];
      return total;
    };
    const findByOrder = (order: number) => {
      let index = 0;
      let bit = 1;
      while ((bit << 1) <= poolCount) bit <<= 1;
      for (; bit > 0; bit >>= 1) {
        const next = index + bit;
        if (next <= poolCount && fenwick[next] < order) {
          index = next;
          order -= fenwick[next];
        }
      }
      return index;
    };
    const firstActiveInRange = (start: number, end: number): number => {
      if (start >= end || poolCount === 0) return -1;
      const before = prefixCount(start);
      if (prefixCount(end) <= before) return -1;
      return findByOrder(before + 1);
    };
    const activate = (pivotIndex: number) => {
      const index = orderByPivot.get(pivotIndex);
      if (index == null || active[index]) return;
      active[index] = 1;
      add(index, 1);
    };
    const deactivate = (index: number) => {
      if (!active[index]) return;
      active[index] = 0;
      add(index, -1);
    };

    // A prior pool remains eligible only until a later candle wicks through it by tol.
    // Each pool is removed once, replacing the old pivot-pair × candle-range rescans.
    const removeSweptPools = (candle: Candle) => {
      if (side === "LOW") {
        // Include one predecessor to preserve subtraction-based tolerance at FP boundaries.
        let start = Math.max(0, lowerBound(prices, candle.low + tol) - 1);
        while (start < poolCount) {
          const index = firstActiveInRange(start, poolCount);
          if (index < 0) break;
          const pool = prices[index];
          if (beyond(candle.low, pool)) deactivate(index);
          else start = upperBound(prices, pool); // skip equal-price peers at the boundary
        }
      } else {
        // Include one successor for the mirrored floating-point boundary case.
        const end = Math.min(poolCount, upperBound(prices, candle.high - tol) + 1);
        while (true) {
          const index = firstActiveInRange(0, end);
          if (index < 0) break;
          if (!beyond(candle.high, prices[index])) break;
          deactivate(index);
        }
      }
    };

    const hasRejectedSweep = (pivotIndex: number, tip: number): boolean => {
      let maxClose = -Infinity;
      let minClose = Infinity;
      for (
        let k = pivotIndex;
        k < Math.min(candles.length, pivotIndex + 1 + REJECT_BARS);
        k++
      ) {
        maxClose = Math.max(maxClose, candles[k].close);
        minClose = Math.min(minClose, candles[k].close);
      }

      if (side === "LOW") {
        // Candidate pool: current wick raids it, and at least one close returns above it.
        let start = Math.max(0, lowerBound(prices, tip + tol) - 1);
        const end = lowerBound(prices, maxClose);
        while (start < end) {
          const index = firstActiveInRange(start, end);
          if (index < 0) return false;
          const pool = prices[index];
          if (beyond(tip, pool) && maxClose > pool) return true;
          start = upperBound(prices, pool);
        }
        return false;
      }

      // Mirrored candidate pool: current wick raids it, and a close returns below it.
      let start = upperBound(prices, minClose);
      const end = Math.min(poolCount, upperBound(prices, tip - tol) + 1);
      while (start < end) {
        const index = firstActiveInRange(start, end);
        if (index < 0) return false;
        const pool = prices[index];
        if (beyond(tip, pool) && minClose < pool) return true;
        start = upperBound(prices, pool);
      }
      return false;
    };

    const protectedC: StructuralLevel[] = [];
    const bosOrigins: StructuralLevel[] = [];
    const prevBefore = (arr: number[], idx: number) => {
      let lo = 0;
      let hi = arr.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (arr[mid] < idx) lo = mid + 1;
        else hi = mid;
      }
      return lo > 0 ? arr[lo - 1] : -1;
    };

    let pivotCursor = 0;
    for (let candleIndex = 0; candleIndex < candles.length; candleIndex++) {
      const pi = pivots[pivotCursor];
      if (pi === candleIndex) {
        const tip = ext(candles[pi]);
        const swept = hasRejectedSweep(pi, tip);

        // BOS by body close beyond the nearest prior opposite swing, origin intact.
        const oi = prevBefore(opp, pi);
        let bos = false;
        if (oi >= 0) {
          const lvl = side === "LOW" ? candles[oi].high : candles[oi].low;
          for (let j = pi + 1; j < candles.length; j++) {
            if (beyond(ext(candles[j]), tip)) break;
            if (side === "LOW" ? candles[j].close > lvl : candles[j].close < lvl) {
              bos = true;
              break;
            }
          }
        }

        const prot = swept && bos;
        const lvl: StructuralLevel = {
          price: tip,
          index: pi,
          ts: candles[pi].ts,
          side,
          tag: prot ? (side === "LOW" ? "PROTECTED_LOW" : "PROTECTED_HIGH") : "ENGINEERED_LIQUIDITY",
          idmTarget: !prot,
        };
        if (prot) protectedC.push(lvl);
        else out.engineered.push(lvl);
        if (bos) bosOrigins.push(lvl);

        // The current pivot candle can sweep older pools, but cannot sweep its own pool.
        removeSweptPools(candles[candleIndex]);
        activate(pi);
        pivotCursor++;
      } else {
        removeSweptPools(candles[candleIndex]);
      }
    }

    const closedThrough = (from: number, price: number) =>
      side === "LOW" ? suffixMinClose[from] < price : suffixMaxClose[from] > price;
    for (let i = protectedC.length - 1; i >= 0; i--) {
      if (!closedThrough(protectedC[i].index + 1, protectedC[i].price)) return protectedC[i];
    }
    const intact = bosOrigins.filter((level) => !closedThrough(level.index + 1, level.price));
    if (!intact.length) return undefined;
    const anchor = intact.reduce((a, b) =>
      side === "LOW" ? (b.price < a.price ? b : a) : (b.price > a.price ? b : a),
    );
    out.engineered = out.engineered.filter((level) => level !== anchor);
    return {
      ...anchor,
      tag: side === "LOW" ? "PROTECTED_LOW" : "PROTECTED_HIGH",
      idmTarget: false,
    } as StructuralLevel;
  };

  out.protectedLow = evalSide("LOW");
  out.protectedHigh = evalSide("HIGH");
  return out;
}

// ---------------------------------------------------------------------------------------
// Dual-POI routing
// ---------------------------------------------------------------------------------------

export type POITrack = "DECISIONAL" | "EXTREME";
export type SetupModel = "SETUP_1_INDUCED_OB" | "SETUP_2_LIQUIDITY_RAID" | "NONE";
export type SetupState =
  | "AWAITING_LTF_CONFIRMATION"
  | "AWAITING_LTF_CHOCH"
  | "VALID_LIQUIDITY_RAID"
  | "TRACKING"
  | "INVALIDATED";

/** Price closed completely through the zone (beyond its far boundary). */
export function pushedThrough(candles: Candle[], high: number, low: number, direction: Direction, fromTs = 0): boolean {
  for (const c of candles) {
    if (c.ts < fromTs) continue;
    if (direction === "LONG" ? c.close < low : c.close > high) return true;
  }
  return false;
}

export interface Setup1Result {
  state: SetupState;
  idm?: number;
  idmTf?: string;
  detail: string;
}

/**
 * Setup 1 — Induced OB Mitigation.
 *  1. Reaction: price touches the FVG boundary OR the parent block's outer boundary and prints a
 *     local reaction low (LONG) / high (SHORT) on the IDM tracking TF → that pivot is the IDM.
 *  2. Displacement: price moves cleanly away (≥ 1·ATR of the tracking TF) from the IDM.
 *  3. Liquidity raid: price returns, wicks beyond the IDM by ≥ 0.1 pip and taps the block body.
 *  → AWAITING_LTF_CONFIRMATION.
 */
export function evaluateSetup1(
  idmFeeds: { tf: string; candles: Candle[] }[],
  poi: POI,
  direction: Direction,
): Setup1Result {
  if (poi.status !== "VALID_PROTECTED") return { state: "TRACKING", detail: "no valid POI" };
  const touchLevel = direction === "LONG"
    ? Math.max(poi.fvg?.high ?? -Infinity, poi.ob.high)
    : Math.min(poi.fvg?.low ?? Infinity, poi.ob.low);
  let best: Setup1Result = { state: "TRACKING", detail: "waiting for POI reaction" };
  for (const feed of idmFeeds) {
    const c = feed.candles;
    if (c.length < 10) continue;
    const a = atr(c, 14) || Math.abs(poi.ob.high - poi.ob.low) || 0;
    const pip = pipSize(c[c.length - 1].close);
    // Candle feeds are chronological: binary-search the first bar at/after the POI.
    let startLo = 0;
    let startHi = c.length;
    while (startLo < startHi) {
      const mid = (startLo + startHi) >>> 1;
      if (c[mid].ts < poi.ob.ts) startLo = mid + 1;
      else startHi = mid;
    }
    const startIdx = startLo;
    if (startIdx >= c.length) continue;
    // 1. First touch of the zone boundary after the zone formed.
    let touch = -1;
    for (let i = Math.max(startIdx + 1, 1); i < c.length; i++) {
      if (direction === "LONG" ? c[i].low <= touchLevel : c[i].high >= touchLevel) { touch = i; break; }
    }
    if (touch < 0) continue;
    // Reaction pivot: lowest low (LONG) / highest high (SHORT) of the reaction, confirmed by two
    // following bars that do not exceed it.
    let pivotIdx = -1;
    for (let i = touch; i < c.length - 2; i++) {
      const ok = direction === "LONG"
        ? c[i].low <= c[i + 1].low && c[i].low <= c[i + 2].low && (i === touch || c[i].low <= c[i - 1].low)
        : c[i].high >= c[i + 1].high && c[i].high >= c[i + 2].high && (i === touch || c[i].high >= c[i - 1].high);
      if (ok) { pivotIdx = i; break; }
    }
    if (pivotIdx < 0) { best = { state: "TRACKING", detail: `${feed.tf} reaction forming at POI` }; continue; }
    const idm = direction === "LONG" ? c[pivotIdx].low : c[pivotIdx].high;
    // 2. Clean displacement away from the IDM.
    let disp = -1;
    for (let i = pivotIdx + 1; i < c.length; i++) {
      if (direction === "LONG" ? c[i].high - idm >= a : idm - c[i].low >= a) { disp = i; break; }
    }
    if (disp < 0) { best = { state: "TRACKING", idm, idmTf: feed.tf, detail: `${feed.tf} IDM @ ${idm} · awaiting displacement` }; continue; }
    // 3. Return, strict ≥0.1-pip sweep of the IDM, and a tap into the parent block body.
    for (let i = disp + 1; i < c.length; i++) {
      const k = c[i];
      const wick = direction === "LONG" ? k.low : k.high;
      if (!idmSwept(idm, wick, direction, pip)) continue;
      const tapsBody = direction === "LONG" ? k.low <= poi.ob.high : k.high >= poi.ob.low;
      if (tapsBody) {
        return { state: "AWAITING_LTF_CONFIRMATION", idm, idmTf: feed.tf, detail: `${feed.tf} IDM ${idm} swept ≥0.1 pip · POI body tapped` };
      }
    }
    best = { state: "TRACKING", idm, idmTf: feed.tf, detail: `${feed.tf} IDM @ ${idm} · not swept yet` };
  }
  return best;
}

export interface Setup2Result {
  state: SetupState;
  protectedLevel?: number;
  raidExtreme?: number;
  detail: string;
}

/**
 * Setup 2 — Liquidity Raid / Failed OB.
 *  1. Price closes completely through the Extreme OB.
 *  2. Price extends to test the PROTECTED_LOW / PROTECTED_HIGH.
 *  3. HTF candle lock: only the matrix HTF CLOSE matters. Wick-only breach with the HTF close
 *     strictly inside → VALID_LIQUIDITY_RAID → AWAITING_LTF_CHOCH. HTF body close outside →
 *     INVALIDATED (dealing range reset).
 */
export function evaluateSetup2(
  ltf: Candle[],
  htf: Candle[],
  zone: SMCZone | null,
  levels: ProtectedLevels,
  direction: Direction,
): Setup2Result {
  if (!zone) return { state: "TRACKING", detail: "no extreme OB" };
  const prot = direction === "LONG" ? levels.protectedLow?.price : levels.protectedHigh?.price;
  if (prot == null) return { state: "TRACKING", detail: "no validated protected level" };
  // One chronological pass finds the first OB body breach and then tracks every
  // subsequent protected-level wick raid. This preserves the original inclusive breach bar.
  let breachTs: number | undefined;
  let raidExtreme: number | undefined;
  for (const c of ltf) {
    if (breachTs == null) {
      if (c.ts <= zone.ts || !(direction === "LONG" ? c.close < zone.low : c.close > zone.high)) continue;
      breachTs = c.ts;
    }
    if (direction === "LONG" ? c.low <= prot : c.high >= prot) {
      raidExtreme = raidExtreme == null ? (direction === "LONG" ? c.low : c.high)
        : direction === "LONG" ? Math.min(raidExtreme, c.low) : Math.max(raidExtreme, c.high);
    }
  }
  if (breachTs == null) return { state: "TRACKING", detail: "extreme OB holding" };
  if (raidExtreme == null) return { state: "TRACKING", protectedLevel: prot, detail: "OB breached · extending toward protected level" };
  // HTF candle lock — LTF/MTF body closes during the HTF bar never invalidate.
  const htfBreak = htf.some((c) => c.ts >= breachTs - 1 && (direction === "LONG" ? c.close < prot : c.close > prot));
  if (htfBreak) return { state: "INVALIDATED", protectedLevel: prot, raidExtreme, detail: "HTF body closed beyond protected level · dealing range reset" };
  return { state: "AWAITING_LTF_CHOCH", protectedLevel: prot, raidExtreme, detail: "VALID_LIQUIDITY_RAID · HTF close held inside protected level" };
}

/** Most recent directional zone INCLUDING mitigated ones (Setup 2 needs the broken OB). */
export function latestZone(candles: Candle[], direction: Direction): SMCZone | null {
  if (candles.length < 12) return null;
  const zs = detectSMCZones(candles).zones.filter((z) => z.direction === direction);
  return zs.length ? zs.reduce((a, b) => (b.displacementIndex > a.displacementIndex ? b : a)) : null;
}

// ---------------------------------------------------------------------------------------
// 3-Bar SCOB sequence (Dual-Confirmation LTF engine)
// ---------------------------------------------------------------------------------------

export type ScobPhase = "NONE" | "PRE_ENTRY" | "TRIGGERED" | "CANCELLED";
export interface ScobResult {
  phase: ScobPhase;
  direction?: Direction;
  candle1?: Candle;
  candle2?: Candle;
  /** Limit entry = candle1.low (bearish) / candle1.high (bullish). */
  entry?: number;
  /** SCOB anchor for the stop: candle1.high (bearish) / candle1.low (bullish). */
  anchor?: number;
  reason: string;
}

const condAB = (c1: Candle, c2: Candle, d: Direction) =>
  d === "SHORT"
    ? c2.close < c1.low && c2.high < c1.low // A: displacement close · B: FVG between c1.low and c2.high
    : c2.close > c1.high && c2.low > c1.high; // A · B: FVG between c1.high and c2.low

const condC = (c1: Candle, c2: Candle, c3: Candle, d: Direction) =>
  d === "SHORT" ? c3.high >= c1.low || c3.high >= c2.high : c3.low <= c1.high || c3.low <= c2.low;

const condDBreach = (c2: Candle, c3: Candle, d: Direction) =>
  d === "SHORT" ? c3.low < c2.low : c3.high > c2.high;

/**
 * Evaluates the most recent 3-bar memory buffer.
 *  - Closed …c1,c2 (+ optional forming c3): PRE_ENTRY at c2 close; c3 live tap → TRIGGERED;
 *    c3 live breach beyond c2 before mitigation → CANCELLED.
 *  - Closed …c1,c2,c3: c3 satisfied C → TRIGGERED; otherwise 1-bar expiry → CANCELLED.
 */
export function evaluateScob(closed: Candle[], direction: Direction, forming?: Candle): ScobResult {
  const n = closed.length;
  if (n >= 2) {
    const c1 = closed[n - 2], c2 = closed[n - 1];
    if (condAB(c1, c2, direction)) {
      const base = { direction, candle1: c1, candle2: c2, entry: direction === "SHORT" ? c1.low : c1.high, anchor: direction === "SHORT" ? c1.high : c1.low };
      if (forming && forming.ts > c2.ts) {
        if (condC(c1, c2, forming, direction)) return { ...base, phase: "TRIGGERED", reason: "Candle 3 tapped the SCOB level" };
        if (condDBreach(c2, forming, direction)) return { ...base, phase: "CANCELLED", reason: "Candle 3 ran beyond Candle 2 before mitigation" };
      }
      return { ...base, phase: "PRE_ENTRY", reason: "Candle 2 closed with displacement + FVG" };
    }
  }
  if (n >= 3) {
    const c1 = closed[n - 3], c2 = closed[n - 2], c3 = closed[n - 1];
    if (condAB(c1, c2, direction)) {
      const base = { direction, candle1: c1, candle2: c2, entry: direction === "SHORT" ? c1.low : c1.high, anchor: direction === "SHORT" ? c1.high : c1.low };
      // OHLC cannot order the tap vs. the breach inside c3: a breach without a tap cancels.
      if (condC(c1, c2, c3, direction)) return { ...base, phase: "TRIGGERED", reason: "Candle 3 mitigated the SCOB level" };
      return { ...base, phase: "CANCELLED", reason: "Candle 3 closed without mitigation (1-bar expiry)" };
    }
  }
  return { phase: "NONE", reason: "no 3-bar SCOB sequence" };
}

// ---------------------------------------------------------------------------------------
// Timeframe-adaptive risk
// ---------------------------------------------------------------------------------------

/** Estimated bid/ask spread when no live quote is available (fraction of price). */
export function estimatedSpread(price: number, symbol: string, assetType?: string): number {
  const s = symbol.toUpperCase();
  const t = assetType ?? (/(USDT|USDC|BTC|ETH)/.test(s) ? "crypto" : "forex");
  const bps = t === "crypto" ? 2 : /XAU|XAG|GOLD|SILVER|OIL|WTI|BCO|NATGAS/.test(s) || t === "commodity" ? 2.5 : t === "index" || t === "stock" ? 1.5 : 1;
  return price * bps * 1e-4;
}

/** Existing spread buffer rule: 1.5× spread. */
export const spreadBuffer = (spread: number) => spread * 1.5;

/**
 * Route 1 (A/B): 2.0 × ATR(MTF). Route 2 (C/D): 1.8 × ATR(LTF). Plus the spread buffer.
 */
export function riskBuffer(matrix: TimeframeMatrix, ltf: Candle[], mtf: Candle[], spread: number): { atrBuffer: number; total: number; route: 1 | 2 } {
  const route1 = matrix.name === "A" || matrix.name === "B";
  const atrBuffer = route1 ? 2.0 * (atr(mtf, 14) || atr(ltf, 14)) : 1.8 * atr(ltf, 14);
  return { atrBuffer, total: atrBuffer + spreadBuffer(spread), route: route1 ? 1 : 2 };
}

/** Flat round-trip transaction fee in fractional terms (4 bps). */
export const ROUND_TRIP_FEE = 0.0004;