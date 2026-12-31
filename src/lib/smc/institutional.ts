/**
 * Institutional structural validation + Dual-POI routing + 3-Bar SCOB + adaptive risk.
 *
 * Pure, headless helpers consumed by pipeline.ts. Every function only reads CLOSED candles,
 * except the SCOB evaluator, which may additionally receive the forming LTF bar (Candle 3).
 */
import type { Candle, Direction, POI, Timeframe, TimeframeMatrix } from "./types";
import { timeframeDurationMs } from "./matrix";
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

export type StructuralTag = "PROTECTED_LOW" | "PROTECTED_HIGH" | "SECONDARY_PROTECTED_LOW" | "SECONDARY_PROTECTED_HIGH" | "ENGINEERED_LIQUIDITY";
export interface StructuralLevel {
  price: number;
  index: number;
  ts: number;
  side: "LOW" | "HIGH";
  tag: StructuralTag;
  /** Every non-protected swing is an IDM target usable by Setup 1. */
  idmTarget: boolean;
  /** Prior same-side liquidity pool swept by the wick that formed this protected pivot. */
  sweptLevel?: number;
  /** Candle index of the protected-pivot raid; the protected level is only canonical when this exists. */
  sweepIndex?: number;
}

export interface ProtectedLevels {
  protectedLow?: StructuralLevel;
  protectedHigh?: StructuralLevel;
  engineered: StructuralLevel[];
}

/** True only for the sweep event that created the canonical strong protected swing. */
export function isCanonicalProtectedSweep(level: StructuralLevel | undefined, direction: Direction): boolean {
  return !!level &&
    level.tag === (direction === "LONG" ? "PROTECTED_LOW" : "PROTECTED_HIGH") &&
    level.side === (direction === "LONG" ? "LOW" : "HIGH") &&
    level.sweptLevel != null &&
    level.sweepIndex != null;
}

/**
 * Track A (LOW) / Track B (HIGH):
 *  1. Multi-point liquidity hunt: the swing's wick sweeps ANY un-swept prior structural/engineered
 *     pool on the same side by ≥0.1 pip, and a body closes back inside the swept level within
 *     REJECT_BARS (wick-only breach / immediate rejection).
 *  2. Entry origin: the swing's wick tip.
 *  3. Displacement: a later candle BODY CLOSE beyond the nearest prior opposite swing (BOS),
 *     before the origin is violated.
 *  4. Swept+BOS → strong PROTECTED_*. If no strong candidate remains intact, the most recent
 *     intact BOS-origin swing is retained as SECONDARY_PROTECTED_*; it is not promoted to the
 *     same confidence class as a swept+BOS level. Non-BOS swings remain ENGINEERED_LIQUIDITY.
 */
const REJECT_BARS = 3;
export function validateProtectedLevels(candles: Candle[]): ProtectedLevels {
  const out: ProtectedLevels = { engineered: [] };
  if (candles.length < 10) return out;
  const { highs, lows } = findSwings(candles);
  const pip = pipSize(candles[candles.length - 1].close);
  const tol = 0.1 * pip;
  // Binary-search the previous opposite swing instead of rescanning the pivot list.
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

  // Suffix extrema make the "was this protected level closed through?" check O(1).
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
    const beyond = (a: number, b: number) => (side === "LOW" ? b - a >= tol : a - b >= tol); // a beyond b by ≥ tol

    // Segment-tree range extrema answer whether any candle swept a prior pool in O(log n),
    // replacing the old full candle scan inside every (prior pivot, current pivot) pair.
    const size = 1 << Math.ceil(Math.log2(candles.length));
    const tree = new Float64Array(size * 2);
    const isLow = side === "LOW";
    tree.fill(isLow ? Infinity : -Infinity);
    for (let i = 0; i < candles.length; i++) tree[size + i] = ext(candles[i]);
    for (let i = size - 1; i > 0; i--) {
      tree[i] = isLow ? Math.min(tree[i * 2], tree[i * 2 + 1]) : Math.max(tree[i * 2], tree[i * 2 + 1]);
    }
    const rangeExtreme = (from: number, to: number): number => {
      let left = from + size;
      let right = to + size;
      let result = isLow ? Infinity : -Infinity;
      while (left < right) {
        if (left & 1) {
          result = isLow ? Math.min(result, tree[left]) : Math.max(result, tree[left]);
          left++;
        }
        if (right & 1) {
          --right;
          result = isLow ? Math.min(result, tree[right]) : Math.max(result, tree[right]);
        }
        left >>= 1;
        right >>= 1;
      }
      return result;
    };
    const closedThrough = (from: number, price: number) =>
      isLow ? suffixMinClose[from] < price : suffixMaxClose[from] > price;
    const protectedC: StructuralLevel[] = [];
    const bosOrigins: StructuralLevel[] = [];

    // Keep only prior pools that have not been swept since their pivot formed.
    // Each pool receives its first post-pivot sweep index using a logarithmic
    // search over the segment tree. A price-priority heap then exposes the most
    // extreme still-valid pool in O(log P), replacing the nested P × P scan.
    type Pool = { index: number; price: number; expiresAt: number };
    const heap: Pool[] = [];
    const higherPriority = (a: Pool, b: Pool) => isLow ? a.price > b.price : a.price < b.price;
    const pushPool = (pool: Pool) => {
      heap.push(pool);
      let i = heap.length - 1;
      while (i > 0) {
        const parent = (i - 1) >>> 1;
        if (!higherPriority(heap[i], heap[parent])) break;
        [heap[i], heap[parent]] = [heap[parent], heap[i]];
        i = parent;
      }
    };
    const popPool = () => {
      const first = heap[0];
      const last = heap.pop();
      if (heap.length && last) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const left = i * 2 + 1;
          const right = left + 1;
          let best = i;
          if (left < heap.length && higherPriority(heap[left], heap[best])) best = left;
          if (right < heap.length && higherPriority(heap[right], heap[best])) best = right;
          if (best === i) break;
          [heap[i], heap[best]] = [heap[best], heap[i]];
          i = best;
        }
      }
      return first;
    };
    const firstSweepAfter = (pivotIndex: number, poolPrice: number): number => {
      const from = pivotIndex + 1;
      const threshold = isLow ? poolPrice - tol : poolPrice + tol;
      const sweptAt = (to: number) => {
        const extreme = rangeExtreme(from, to + 1);
        return isLow ? extreme <= threshold : extreme >= threshold;
      };
      if (from >= candles.length || !sweptAt(candles.length - 1)) return Infinity;
      let lo = from;
      let hi = candles.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sweptAt(mid)) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };

    let addCursor = 0;
    for (const pi of pivots) {
      while (addCursor < pivots.length && pivots[addCursor] < pi) {
        const qi = pivots[addCursor++];
        const poolPrice = ext(candles[qi]);
        pushPool({ index: qi, price: poolPrice, expiresAt: firstSweepAfter(qi, poolPrice) });
      }
      while (heap.length && heap[0].expiresAt < pi) popPool();

      const tip = ext(candles[pi]);
      // Preserve the original wick-only raid + body rejection rule. If the
      // most extreme active pool is not reclaimed within REJECT_BARS, inspect
      // the next eligible pool; skipped heap entries are restored for later pivots.
      const deferred: Pool[] = [];
      let sweptLevel: number | undefined;
      const rejectEnd = Math.min(candles.length, pi + 1 + REJECT_BARS);
      while (heap.length) {
        const candidatePool = heap[0];
        if (!beyond(tip, candidatePool.price)) break;
        let rejected = false;
        for (let k = pi; k < rejectEnd; k++) {
          const close = candles[k].close;
          if (side === "LOW" ? close > candidatePool.price : close < candidatePool.price) {
            rejected = true;
            break;
          }
        }
        if (rejected) {
          sweptLevel = candidatePool.price;
          break;
        }
        deferred.push(popPool()!);
      }
      for (const pool of deferred) pushPool(pool);
      const swept = sweptLevel != null;

      // 3. BOS by body close beyond the nearest prior opposite swing, origin intact.
      const oi = prevBefore(opp, pi);
      let bos = false;
      if (oi >= 0) {
        const lvl = side === "LOW" ? candles[oi].high : candles[oi].low;
        // The protected pivot needs two right-hand closed candles before it
        // is knowable. BOS must occur after that confirmation, not inside the
        // pivot's confirmation window (which would introduce lookahead).
        for (let j = pi + 3; j < candles.length; j++) {
          if (beyond(ext(candles[j]), tip)) break;
          if (side === "LOW" ? candles[j].close > lvl : candles[j].close < lvl) { bos = true; break; }
        }
      }
      const prot = swept && bos;
      const lvl: StructuralLevel = {
        price: tip, index: pi, ts: candles[pi].ts, side,
        tag: prot ? (side === "LOW" ? "PROTECTED_LOW" : "PROTECTED_HIGH") : "ENGINEERED_LIQUIDITY",
        idmTarget: !prot,
        ...(prot && sweptLevel != null ? { sweptLevel, sweepIndex: pi } : {}),
      };
      if (prot) protectedC.push(lvl); else out.engineered.push(lvl);
      if (bos) bosOrigins.push(lvl);
    }
    // 4. Retention: latest intact strong level first. If none survives, retain the most recent
    // intact BOS-origin swing as a secondary structural level. Do not resurrect the most
    // extreme historical swing: recency is the fallback tie-break, not price extremity.
    for (let i = protectedC.length - 1; i >= 0; i--) {
      if (!closedThrough(protectedC[i].index + 1, protectedC[i].price)) return protectedC[i];
    }
    const intact = bosOrigins.filter((l) => !closedThrough(l.index + 1, l.price));
    if (!intact.length) return undefined;
    const anchor = intact.reduce((a, b) => (b.index > a.index ? b : a));
    out.engineered = out.engineered.filter((e) => e !== anchor);
    return {
      ...anchor,
      tag: side === "LOW" ? "SECONDARY_PROTECTED_LOW" : "SECONDARY_PROTECTED_HIGH",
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
export type SetupModel = "SETUP_1_INDUCED_OB" | "SETUP_2_LIQUIDITY_RAID" | "SETUP_3_INSTITUTIONAL" | "NONE";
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

/** True only when a candle's traded high-low range intersects the actual OB price interval. */
export function candleOverlapsPoi(candle: Candle, poi: POI): boolean {
  const { high, low } = poi.ob;
  return Number.isFinite(high) && Number.isFinite(low) && high > 0 && low > 0 && high >= low &&
    Number.isFinite(candle.high) && Number.isFinite(candle.low) && candle.high >= candle.low &&
    candle.high >= low && candle.low <= high;
}

export interface Setup1Result {
  state: SetupState;
  idm?: number;
  idmTf?: string;
  activationTs?: number;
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
  idmFeeds: { tf: Timeframe; candles: Candle[] }[],
  poi: POI,
  direction: Direction,
): Setup1Result {
  if (poi.status !== "VALID_PROTECTED") return { state: "TRACKING", detail: "no valid POI" };
  const idm = poi.inducementPrice;
  const availableTs = poi.inducementAvailableTs;
  if (!Number.isFinite(idm) || !Number.isFinite(availableTs)) {
    return { state: "TRACKING", detail: "waiting for a confirmed post-BOS IDM on the protective side of the POI" };
  }

  let best: Setup1Result = {
    state: "TRACKING",
    idm,
    detail: `IDM @ ${idm} confirmed after BOS · awaiting liquidity sweep`,
  };
  for (const feed of idmFeeds) {
    const c = feed.candles;
    if (c.length < 2) continue;
    const pip = pipSize(c[c.length - 1].close);
    let sweepIndex = -1;
    for (let i = 0; i < c.length; i++) {
      // Do not use an IDM until both right-hand pivot-confirmation candles close.
      if (c[i].ts < availableTs!) continue;
      if (sweepIndex < 0) {
        const wick = direction === "LONG" ? c[i].low : c[i].high;
        if (idmSwept(idm!, wick, direction, pip)) {
          sweepIndex = i;
          continue;
        }
      } else if (i > sweepIndex && candleOverlapsPoi(c[i], poi)) {
        return {
          state: "AWAITING_LTF_CONFIRMATION",
          idm,
          idmTf: feed.tf,
          activationTs: c[i].ts + timeframeDurationMs(feed.tf),
          detail: `${feed.tf} post-BOS IDM ${idm} swept · subsequent primary POI body tap confirmed`,
        };
      }
    }
    best = {
      state: "TRACKING",
      idm,
      idmTf: feed.tf,
      detail: sweepIndex >= 0
        ? `${feed.tf} IDM ${idm} swept · awaiting a subsequent POI tap`
        : `${feed.tf} IDM ${idm} confirmed · awaiting liquidity sweep`,
    };
  }
  return best;
}

export interface Setup2Result {
  state: SetupState;
  /** Selected protected or engineered-liquidity level that was raided. */
  protectedLevel?: number;
  raidExtreme?: number;
  activationTs?: number;
  detail: string;
}

/**
 * Setup 2 — Protected-Level Liquidity Reversal.
 * Only the validated HTF protected level on the trade side is eligible:
 * protected low for LONG, protected high for SHORT. Internal engineered-liquidity
 * swings are deliberately excluded. A raid must occur after the protected level formed.
 * The corresponding HTF candle must reject back inside the level; a body close through
 * the level invalidates the setup. LTF CHoCH is required downstream.
 *
 * The legacy `zone` argument is retained for API compatibility.
 */
export function evaluateSetup2(
  ltf: Candle[],
  htf: Candle[],
  _zone: SMCZone | null,
  levels: ProtectedLevels,
  direction: Direction,
  htfTimeframe: Timeframe,
): Setup2Result {
  const protectedCandidate = direction === "LONG" ? levels.protectedLow : levels.protectedHigh;
  // Setup 2 is exclusively a protected-level raid. Never fall back to internal
  // engineered-liquidity/IDM swings, even when the protected level is unavailable.
  if (!protectedCandidate) {
    return { state: "TRACKING", detail: direction === "LONG"
      ? "waiting for validated protected-low liquidity sweep"
      : "waiting for validated protected-high liquidity sweep" };
  }

  let invalidated = false;
  for (const level of [protectedCandidate]) {
    let raidExtreme: number | undefined;
    let raidTs: number | undefined;
    for (const c of ltf) {
      if (c.ts <= level.ts) continue;
      const raided = direction === "LONG" ? c.low < level.price : c.high > level.price;
      if (!raided) continue;
      raidTs = c.ts;
      raidExtreme = direction === "LONG" ? c.low : c.high;
      break;
    }
    if (raidTs == null || raidExtreme == null) continue;

    // Include the HTF candle that CONTAINS the LTF raid. Candle timestamps are opens,
    // so comparing open timestamps alone incorrectly drops an in-progress containing bar.
    // The exclusive close boundary also prevents using a bar that closed exactly at raid time.
    const confirmingHtf = htf.filter((c) => c.ts + timeframeDurationMs(htfTimeframe) > raidTs!);
    const invalid = confirmingHtf.some((c) => direction === "LONG"
      ? c.close < level.price : c.close > level.price);
    if (invalid) { invalidated = true; continue; }

    // Require an HTF candle at/after the raid to have closed back on the protected side.
    const confirmation = confirmingHtf.find((c) => direction === "LONG"
      ? c.close > level.price : c.close < level.price);
    const activationTs = confirmation ? confirmation.ts + timeframeDurationMs(htfTimeframe) : undefined;
    const rejected = confirmation != null;

    // The raid remains unresolved only until the confirming HTF candle closes.
    // Do not let a later, separate raid widen the original setup's stop anchor.
    for (const later of ltf) {
      if (later.ts < raidTs!) continue;
      if (activationTs != null && later.ts >= activationTs) break;
      const stillBeyond = direction === "LONG" ? later.low < level.price : later.high > level.price;
      if (stillBeyond) raidExtreme = direction === "LONG"
        ? Math.min(raidExtreme!, later.low) : Math.max(raidExtreme!, later.high);
    }

    if (!rejected) {
      return { state: "VALID_LIQUIDITY_RAID", protectedLevel: level.price, raidExtreme,
        detail: `liquidity swept · awaiting HTF close back inside (${level.tag})` };
    }
    return { state: "AWAITING_LTF_CHOCH", protectedLevel: level.price, raidExtreme, activationTs,
      detail: `VALID PROTECTED-LEVEL LIQUIDITY RAID · HTF rejection confirmed (${level.tag})` };
  }

  return invalidated
    ? { state: "INVALIDATED", detail: "HTF body closed beyond raided liquidity level" }
    : { state: "TRACKING", detail: direction === "LONG" ? "waiting for protected-low liquidity sweep" : "waiting for protected-high liquidity sweep" };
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

// Candle 3 must mitigate the actual Candle 1 limit level. Touching only
// Candle 2's nearer boundary is not an entry trigger for the Candle 1 order.
const condC = (c1: Candle, _c2: Candle, c3: Candle, d: Direction) =>
  d === "SHORT" ? c3.high >= c1.low : c3.low <= c1.high;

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