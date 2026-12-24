/**
 * Institutional structural validation + Dual-POI routing + 4-Candle SCOB + adaptive risk.
 *
 * Pure, headless helpers consumed by pipeline.ts. Every function only reads CLOSED candles,
 * except the SCOB evaluator, which may additionally receive the forming LTF bar (Candle 4).
 */
import type { Candle, Direction, POI, Timeframe, TimeframeMatrix } from "./types";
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
  const epsilon = Number.EPSILON * Math.max(1, Math.abs(pivot), Math.abs(wickExtreme), tol) * 4;
  // LONG setups sweep an IDM low (wick below); SHORT setups sweep an IDM high (wick above).
  return direction === "LONG"
    ? pivot - wickExtreme >= tol - epsilon
    : wickExtreme - pivot >= tol - epsilon;
}

// ---------------------------------------------------------------------------------------
// Protected High / Protected Low validation
// ---------------------------------------------------------------------------------------

export type StructuralTag = "PROTECTED_LOW" | "PROTECTED_HIGH" | "ENGINEERED_LIQUIDITY";
export interface StructuralLevel {
  price: number;
  index: number;
  ts: number;
  /** Timestamp of the confirming body-close BOS (not the pivot timestamp). */
  bosTs?: number;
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
 * Find BOS only after the sweep has been reclaimed. The candidate origin must
 * remain intact until the body-close break; a close through it first cancels
 * this structural sequence.
 */
export function findProtectedBosIndex(
  candles: Candle[],
  side: "LOW" | "HIGH",
  originIndex: number,
  originPrice: number,
  bosLevel: number,
  rejectionIndex: number,
  tolerance: number,
): number {
  for (let i = Math.max(originIndex + 1, rejectionIndex + 1); i < candles.length; i++) {
    const candle = candles[i];
    const close = candle.close;
    // Protected-origin invalidation is a body close through the origin itself.
    // Do not let the sweep/BOS distance tolerance create a grace zone after the close.
    const originInvalidated = side === "LOW"
      ? close < originPrice
      : close > originPrice;
    if (originInvalidated) return -1;
    // BOS must be a directional body close AND hold beyond the broken swing
    // on the following closed candle. A one-candle wick/spike is not structure.
    const directionalBody = side === "LOW" ? close > candle.open : close < candle.open;
    const brokeStructure = side === "LOW"
      ? close > bosLevel + tolerance
      : close < bosLevel - tolerance;
    const followThrough = candles[i + 1] != null && (side === "LOW"
      ? candles[i + 1].close > bosLevel + tolerance
      : candles[i + 1].close < bosLevel - tolerance);
    if (directionalBody && brokeStructure && followThrough) return i;
  }
  return -1;
}

/**
 * Find the first reclaim after a candidate raid, but cancel if the candidate
 * origin is body-close invalidated before that reclaim. This keeps the raid,
 * rejection and later BOS in one valid structural sequence.
 */
export function findProtectedRejectionIndex(
  candles: Candle[],
  side: "LOW" | "HIGH",
  originIndex: number,
  originPrice: number,
  poolPrice: number,
  tolerance: number,
  maxBars: number,
): number {
  // The origin candle establishes the raid; only subsequent candles may
  // provide the reclaim. Counting the origin itself can accept a reclaim
  // before checking whether the next candle invalidates the candidate.
  const start = Math.max(0, originIndex + 1);
  const end = Math.min(candles.length, originIndex + maxBars + 1);
  for (let i = start; i < end; i++) {
    const close = candles[i].close;
    // Protected-origin invalidation is a body close through the origin itself.
    // Do not let the sweep/BOS distance tolerance create a grace zone after the close.
    const originInvalidated = side === "LOW"
      ? close < originPrice
      : close > originPrice;
    if (originInvalidated) return -1;
    const reclaimed = side === "LOW" ? close > poolPrice : close < poolPrice;
    if (reclaimed) return i;
  }
  return -1;
}

/** A valid liquidity raid must extend beyond the pool by at least the configured tolerance. */
export function sweepsLiquidityPool(
  side: "LOW" | "HIGH",
  wickExtreme: number,
  poolPrice: number,
  tolerance: number,
): boolean {
  if (
    !Number.isFinite(wickExtreme) ||
    !Number.isFinite(poolPrice) ||
    !Number.isFinite(tolerance) ||
    tolerance < 0
  ) return false;
  const scale = Math.max(1, Math.abs(wickExtreme), Math.abs(poolPrice), tolerance);
  const epsilon = Number.EPSILON * scale * 4;
  return side === "LOW"
    ? poolPrice - wickExtreme >= tolerance - epsilon
    : wickExtreme - poolPrice >= tolerance - epsilon;
}

/** Check whether a pool was already swept between its formation and a later candidate. */
export function wasPoolAlreadySwept(
  side: "LOW" | "HIGH",
  poolPrice: number,
  laterMinimum: number,
  laterMaximum: number,
  tolerance: number,
): boolean {
  if (
    !Number.isFinite(poolPrice) ||
    !Number.isFinite(laterMinimum) ||
    !Number.isFinite(laterMaximum) ||
    !Number.isFinite(tolerance) ||
    tolerance < 0
  ) return false;

  // Price subtraction can land a few ULPs below an exact decimal boundary
  // (for example 100 - 99.9). Preserve the inclusive ≥ tolerance rule.
  const scale = Math.max(1, Math.abs(poolPrice), Math.abs(laterMinimum), Math.abs(laterMaximum), tolerance);
  const epsilon = Number.EPSILON * scale * 4;
  return side === "LOW"
    ? poolPrice - laterMinimum >= tolerance - epsilon
    : laterMaximum - poolPrice >= tolerance - epsilon;
}

/**
 * Track A (LOW) / Track B (HIGH):
 *  1. Multi-point liquidity hunt: the swing's wick sweeps ANY un-swept prior structural/engineered
 *     pool on the same side by ≥0.1 pip, and a body closes back inside the swept level within
 *     REJECT_BARS (wick-only breach / immediate rejection).
 *  2. Entry origin: the swing's wick tip.
 *  3. Displacement: a later candle BODY CLOSE beyond the nearest prior opposite swing (BOS),
 *     before the origin is violated.
 *  4. Only a candidate that was both swept and followed by BOS can become PROTECTED_*.
 *     If the latest protected level is closed through, retain the previous intact swept+BOS
 *     candidate. An unswept BOS origin is never promoted to a protected level.
 */
const REJECT_BARS = 3;
export function validateProtectedLevels(candles: Candle[]): ProtectedLevels {
  const out: ProtectedLevels = { engineered: [] };
  if (candles.length < 10) return out;
  const { highs, lows } = findSwings(candles);
  const pip = pipSize(candles[candles.length - 1].close);
  const tol = 0.1 * pip;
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

  // Static range-extrema index. The original validator repeatedly scanned every candle
  // between two pivots to determine whether a liquidity pool had already been swept.
  // A segment tree preserves the exact inclusive range semantics with O(log n) queries.
  const treeSize = 1 << Math.ceil(Math.log2(Math.max(1, candles.length)));
  const lowTree = new Float64Array(treeSize * 2);
  const highTree = new Float64Array(treeSize * 2);
  lowTree.fill(Infinity);
  highTree.fill(-Infinity);
  for (let i = 0; i < candles.length; i++) {
    lowTree[treeSize + i] = candles[i].low;
    highTree[treeSize + i] = candles[i].high;
  }
  for (let i = treeSize - 1; i > 0; i--) {
    lowTree[i] = Math.min(lowTree[i * 2], lowTree[i * 2 + 1]);
    highTree[i] = Math.max(highTree[i * 2], highTree[i * 2 + 1]);
  }
  const rangeMin = (from: number, to: number): number => {
    let left = from + treeSize;
    let right = to + treeSize + 1;
    let result = Infinity;
    while (left < right) {
      if (left & 1) result = Math.min(result, lowTree[left++]);
      if (right & 1) result = Math.min(result, lowTree[--right]);
      left >>>= 1;
      right >>>= 1;
    }
    return result;
  };
  const rangeMax = (from: number, to: number): number => {
    let left = from + treeSize;
    let right = to + treeSize + 1;
    let result = -Infinity;
    while (left < right) {
      if (left & 1) result = Math.max(result, highTree[left++]);
      if (right & 1) result = Math.max(result, highTree[--right]);
      left >>>= 1;
      right >>>= 1;
    }
    return result;
  };
  const suffixCloseMin = new Float64Array(candles.length + 1);
  const suffixCloseMax = new Float64Array(candles.length + 1);
  suffixCloseMin[candles.length] = Infinity;
  suffixCloseMax[candles.length] = -Infinity;
  for (let i = candles.length - 1; i >= 0; i--) {
    suffixCloseMin[i] = Math.min(candles[i].close, suffixCloseMin[i + 1]);
    suffixCloseMax[i] = Math.max(candles[i].close, suffixCloseMax[i + 1]);
  }

  const evalSide = (side: "LOW" | "HIGH") => {
    const pivots = side === "LOW" ? lows : highs;
    const opp = side === "LOW" ? highs : lows;
    const ext = (c: Candle) => (side === "LOW" ? c.low : c.high);
    const beyond = (a: number, b: number) => (side === "LOW" ? b - a >= tol : a - b >= tol);
    const closedThrough = (from: number, price: number) =>
      side === "LOW" ? suffixCloseMin[from] < price : suffixCloseMax[from] > price;

    const protectedC: StructuralLevel[] = [];

    for (const pi of pivots) {
      const tip = ext(candles[pi]);

      // 1. Old Swings & Equal Highs/Lows liquidity hunt
      let swept = false;
      let rejectionIndex = -1;
      for (const qi of pivots) {
        if (qi >= pi) break;
        const pool = ext(candles[qi]);
        // Equal highs/lows and prior structural swings both require a real
        // wick breach; merely touching an equal pool is not a liquidity sweep.
        if (!sweepsLiquidityPool(side, tip, pool, tol)) continue;

        const alreadyTaken = qi + 1 < pi && (
          side === "LOW"
            ? pool - rangeMin(qi + 1, pi - 1) >= tol
            : rangeMax(qi + 1, pi - 1) - pool >= tol
        );
        if (alreadyTaken) continue;

        // Reclaim must occur before any body-close invalidation of the raid origin.
        rejectionIndex = findProtectedRejectionIndex(candles, side, pi, tip, pool, tol, REJECT_BARS);
        if (rejectionIndex >= 0) swept = true;
        if (swept) break;
      }

      // 2. First structural pullback sweep after opposing swing / BOS
      const oi = prevBefore(opp, pi);
      if (!swept && oi >= 0 && oi < pi) {
        for (let k = oi + 1; k < pi; k++) {
          const pool = ext(candles[k]);
          if (!beyond(tip, pool)) continue;
          // The fallback pool must still be unswept immediately before this
          // candidate. Otherwise an old wick raid can be reused as fresh
          // liquidity for a later protected-level sequence.
          const alreadyTaken = k + 1 < pi && wasPoolAlreadySwept(
            side, pool, rangeMin(k + 1, pi - 1), rangeMax(k + 1, pi - 1), tol
          );
          if (alreadyTaken) continue;
          rejectionIndex = findProtectedRejectionIndex(candles, side, pi, tip, pool, tol, REJECT_BARS);
          if (rejectionIndex >= 0) swept = true;
          if (swept) break;
        }
      }

      // 3. BOS must occur after reclaiming the swept pool, before origin invalidation.
      let bos = false;
      if (swept && rejectionIndex >= 0 && oi >= 0) {
        const lvl = side === "LOW" ? candles[oi].high : candles[oi].low;
        bos = findProtectedBosIndex(candles, side, pi, tip, lvl, rejectionIndex, tol) >= 0;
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
    }

    // 4. Retain latest intact confirmed structural level
    const intactProtected = protectedC.filter((l) => !closedThrough(l.index + 1, l.price));

    const active: StructuralLevel | undefined = intactProtected.length
      ? intactProtected[intactProtected.length - 1]
      : undefined;

    if (!active) return undefined;

    out.engineered = out.engineered.filter((e) => e.index !== active!.index);
    return {
      ...active,
      tag: side === "LOW" ? ("PROTECTED_LOW" as const) : ("PROTECTED_HIGH" as const),
      idmTarget: false,
    };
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

/** Setup 2 confirmation must be downstream of its raid and a subsequent POI interaction. */
export function setup2ConfirmationFollowsRaid(
  raidTs: number | undefined,
  confirmationTs: number | undefined,
  poiTapTs: number | undefined,
): boolean {
  return raidTs != null && confirmationTs != null && poiTapTs != null &&
    confirmationTs > raidTs && poiTapTs > raidTs && poiTapTs <= confirmationTs;
}

/** Setup 2 is invalid only after a post-raid candle body closes beyond the POI. */
export function setup2PoiWasInvalidated(
  candles: Candle[],
  high: number,
  low: number,
  direction: Direction,
  raidTs: number,
): boolean {
  return pushedThrough(candles, high, low, direction, raidTs + 1);
}

/** Return the latest closed LTF candle overlapping the active OB inside a lifecycle window. */
export function lastPoiTapCandle(
  candles: Candle[],
  poi: POI,
  afterTs = -Infinity,
  throughTs = Infinity,
): Candle | undefined {
  if (poi.status !== "VALID_PROTECTED" || !(throughTs > afterTs)) return undefined;
  for (let i = candles.length - 1; i >= 0; i--) {
    const candle = candles[i];
    if (candle.ts <= afterTs || candle.ts > throughTs) continue;
    const tapped = poi.ob.direction === "LONG" ? candle.low <= poi.ob.high : candle.high >= poi.ob.low;
    if (tapped) return candle;
  }
  return undefined;
}
export interface Setup1Result {
  state: SetupState;
  idm?: number;
  idmTf?: string;
  /** Timestamp of the pivot that created this inducement. */
  idmTs?: number;
  /** First candle that swept this exact inducement. */
  sweepTs?: number;
  /** First subsequent candle that interacted with the active POI. */
  poiTapTs?: number;
  detail: string;
}

/** A directional IDM pivot must be a confirmed radius-2 swing, not a one-bar fluctuation. */
export function isConfirmedIdmPivot(
  candles: Candle[],
  index: number,
  direction: Direction,
  poiHigh: number,
  poiLow: number,
): boolean {
  if (!Number.isInteger(index) || index < 2 || index + 2 >= candles.length) return false;
  const pivot = candles[index];
  const neighbors = [candles[index - 2], candles[index - 1], candles[index + 1], candles[index + 2]];
  return direction === "LONG"
    ? pivot.low < Math.min(...neighbors.map((c) => c.low)) && pivot.low > poiHigh
    : pivot.high > Math.max(...neighbors.map((c) => c.high)) && pivot.high < poiLow;
}

/** Setup 1 qualifies once the strict IDM sweep and a wick interaction with the POI coincide. */
export function evaluateSetup1(
  idmFeeds: { tf: string; candles: Candle[] }[],
  poi: POI,
  direction: Direction,
  macroRange?: { high: number; low: number },
): Setup1Result {
  if (
    poi.status !== "VALID_PROTECTED" ||
    poi.ob.direction !== direction ||
    !Number.isFinite(poi.ob.ts) ||
    !Number.isFinite(poi.ob.low) ||
    !Number.isFinite(poi.ob.high) ||
    !(poi.ob.high > poi.ob.low)
  ) return { state: "TRACKING", detail: "no active direction-matched protected POI" };
  const poiLow = Math.min(poi.ob.low, poi.fvg?.low ?? Infinity);
  const poiHigh = Math.max(poi.ob.high, poi.fvg?.high ?? -Infinity);
  if (!(poiLow <= poiHigh) || !Number.isFinite(poiLow) || !Number.isFinite(poiHigh)) {
    return { state: "TRACKING", detail: "invalid POI bounds" };
  }
  const validMacroRange = macroRange != null &&
    Number.isFinite(macroRange.high) && Number.isFinite(macroRange.low) &&
    macroRange.high > macroRange.low && macroRange.low > 0;
  if (macroRange != null && !validMacroRange) {
    return { state: "TRACKING", detail: "waiting for valid macro dealing range for inducement classification" };
  }
  const macroEquilibrium = validMacroRange
    ? macroRange!.low + (macroRange!.high - macroRange!.low) * 0.5
    : undefined;
  let best: Setup1Result = { state: "TRACKING", detail: "waiting for IDM pullback sweep and POI tap" };
  for (const feed of idmFeeds) {
    const c = feed.candles;
    if (c.length < 5) continue;
    const startIdx = c.findIndex((k) => k.ts >= (poi.ob.confirmedTs ?? poi.ob.ts));
    if (startIdx < 0) continue;

    // Identify eligible IDM pivots before building the range index. Most historical
    // cutoffs have no qualifying pivot for the active POI; those cutoffs should not
    // allocate or populate an index they will never query.
    const pivots: { index: number; idm: number }[] = [];
    for (let pivotIdx = Math.max(startIdx + 2, 2); pivotIdx < c.length - 2; pivotIdx++) {
      if (!isConfirmedIdmPivot(c, pivotIdx, direction, poi.ob.high, poi.ob.low)) continue;
      const pivot = c[pivotIdx];
      const idm = direction === "LONG" ? pivot.low : pivot.high;
      if (!Number.isFinite(idm)) continue;
      const inRequiredMacroZone = macroEquilibrium == null || (direction === "LONG"
        ? idm < macroEquilibrium
        : idm > macroEquilibrium);
      if (inRequiredMacroZone) pivots.push({ index: pivotIdx, idm });
    }
    if (!pivots.length) continue;

    // Only two aggregates are needed for the active direction: wick extremes
    // for sweep/tap and body closes for POI invalidation. Building the opposite
    // direction's arrays duplicated memory traffic without serving any query.
    let size = 1;
    while (size < c.length) size <<= 1;
    const wickExtreme = new Float64Array(size * 2);
    const closeExtreme = new Float64Array(size * 2);
    const isLong = direction === "LONG";
    wickExtreme.fill(isLong ? Infinity : -Infinity);
    closeExtreme.fill(isLong ? Infinity : -Infinity);
    for (let i = 0; i < c.length; i++) {
      const at = size + i;
      wickExtreme[at] = isLong ? c[i].low : c[i].high;
      closeExtreme[at] = c[i].close;
    }
    for (let i = size - 1; i > 0; i--) {
      const l = i * 2, r = l + 1;
      wickExtreme[i] = isLong
        ? Math.min(wickExtreme[l], wickExtreme[r])
        : Math.max(wickExtreme[l], wickExtreme[r]);
      closeExtreme[i] = isLong
        ? Math.min(closeExtreme[l], closeExtreme[r])
        : Math.max(closeExtreme[l], closeExtreme[r]);
    }
    type Query = "sweep" | "tap" | "invalidate";
    const firstIndex = (from: number, to: number, query: Query, level: number): number => {
      if (from > to) return -1;
      const matches = (node: number): boolean => query === "invalidate"
        ? (isLong ? closeExtreme[node] < level : closeExtreme[node] > level)
        : (isLong ? wickExtreme[node] <= level : wickExtreme[node] >= level);

      // Decompose the inclusive query into canonical segment-tree nodes in
      // chronological order. Only the first matching node needs to be descended;
      // this avoids recursive visits to unrelated branches on every IDM query.
      let left = from + size;
      let right = to + size + 1;
      const leftNodes: number[] = [];
      const rightNodes: number[] = [];
      while (left < right) {
        if (left & 1) leftNodes.push(left++);
        if (right & 1) rightNodes.push(--right);
        left >>>= 1;
        right >>>= 1;
      }
      let candidate = -1;
      for (const node of leftNodes) {
        if (matches(node)) { candidate = node; break; }
      }
      if (candidate < 0) {
        for (let i = rightNodes.length - 1; i >= 0; i--) {
          if (matches(rightNodes[i])) { candidate = rightNodes[i]; break; }
        }
      }
      if (candidate < 0) return -1;

      // Each selected node is fully contained in [from, to]. Descend left-first
      // to retain the exact earliest matching candle semantics.
      let node = candidate;
      while (node < size) {
        const child = node * 2;
        node = matches(child) ? child : child + 1;
      }
      const index = node - size;
      return index < c.length ? index : -1;
    };

    let feedBest: Setup1Result | undefined;
    let feedQualified: Setup1Result | undefined;
    for (const { index: pivotIdx, idm } of pivots) {
      const pivot = c[pivotIdx];

      // A body close through the POI anywhere after the IDM pivot invalidates
      // this lifecycle, including a close on the would-be sweep candle.
      const invalidationIdx = firstIndex(pivotIdx + 1, c.length - 1, "invalidate",
        direction === "LONG" ? poi.ob.low : poi.ob.high);
      const validEnd = invalidationIdx >= 0 ? invalidationIdx - 1 : c.length - 1;
      // Strict wick-through semantics: any finite amount beyond the IDM level
      // is a sweep; epsilon only protects strict comparison from float equality.
      const sweepEpsilon = Number.EPSILON * Math.max(1, Math.abs(idm)) * 4;
      const sweepLevel = direction === "LONG" ? idm - sweepEpsilon : idm + sweepEpsilon;
      const sweepIdx = firstIndex(pivotIdx + 1, validEnd, "sweep", sweepLevel);
      const sweepTs = sweepIdx >= 0 ? c[sweepIdx].ts : undefined;
      // Any post-confirmation OB tap before the IDM sweep consumes this POI;
      // only a fresh sweep -> first tap sequence can authorize execution.
      const tapLevel = direction === "LONG" ? poi.ob.high : poi.ob.low;
      const preSweepTapIdx = sweepIdx >= 0
        ? firstIndex(startIdx + 1, sweepIdx - 1, "tap", tapLevel)
        : -1;
      if (preSweepTapIdx >= 0) {
        return {
          state: "INVALIDATED",
          detail: "The first post-BOS OB tap occurred before the IDM sweep; this POI is already mitigated.",
        };
      }
      const tapIdx = sweepIdx >= 0 ? firstIndex(sweepIdx + 1, validEnd, "tap", tapLevel) : -1;
      const poiTapTs = tapIdx >= 0 ? c[tapIdx].ts : undefined;

      if (sweepTs != null && poiTapTs != null) {
        // Keep scanning this native feed: the most recently formed valid IDM
        // that completes sweep -> POI tap is the active inducement, not a stale
        // earlier pivot. Feed priority remains MTF before LTF for EXTREME setups.
        feedQualified = {
          state: "AWAITING_LTF_CONFIRMATION", idm, idmTf: feed.tf,
          idmTs: pivot.ts, sweepTs, poiTapTs,
          detail: feed.tf + " IDM " + idm + " swept at " + sweepTs + " · subsequent conservative POI tap at " + poiTapTs,
        };
        continue;
      }
      const candidate: Setup1Result = {
        state: "TRACKING", idm, idmTf: feed.tf, idmTs: pivot.ts, sweepTs,
        detail: invalidationIdx >= 0
          ? feed.tf + " IDM @ " + idm + " swept · POI subsequently invalidated"
          : sweepTs != null
            ? feed.tf + " IDM @ " + idm + " swept · waiting for a later POI tap"
            : feed.tf + " IDM @ " + idm + " · not swept",
      };
      if (!feedBest || sweepTs != null || feedBest.sweepTs == null) feedBest = candidate;
    }
    if (feedQualified) return feedQualified;
    if (feedBest) best = feedBest;
  }
  return best;
}

export interface Setup2Result {
  state: SetupState;
  protectedLevel?: number;
  raidExtreme?: number;
  raidTs?: number;
  /** Exact native LTF candle that produced the selected first eligible raid. */
  raidCandle?: Candle;
  detail: string;
}

/**
 * Setup 2 is a protected-level raid; it does not depend on an Extreme OB being present or broken.
 */
export function evaluateSetup2(
  ltf: Candle[],
  htf: Candle[],
  _zone: SMCZone | null,
  levels: ProtectedLevels,
  direction: Direction,
): Setup2Result {
  const protectedLevel = direction === "LONG" ? levels.protectedLow : levels.protectedHigh;
  const prot = protectedLevel?.price;
  if (prot == null) return { state: "TRACKING", detail: "no validated protected level" };
  const pip = pipSize(ltf.at(-1)?.close ?? prot);
  let firstRaid: Candle | undefined;
  let raidExtreme: number | undefined;

  // LTF candles are chronological. Jump directly to the first candle strictly
  // after the protected swing instead of scanning the pre-swing prefix.
  let raidLo = 0;
  let raidHi = ltf.length;
  if (protectedLevel.ts != null) {
    while (raidLo < raidHi) {
      const mid = (raidLo + raidHi) >>> 1;
      if (ltf[mid].ts <= protectedLevel.ts) raidLo = mid + 1;
      else raidHi = mid;
    }
  }
  for (let i = raidLo; i < ltf.length; i++) {
    const c = ltf[i];
    const swept = direction === "LONG"
      ? idmSwept(prot, c.low, "LONG", pip) && c.close > prot
      : idmSwept(prot, c.high, "SHORT", pip) && c.close < prot;
    if (swept) {
      // Keep the timestamp and extreme bound to the same raid candle. Later raids
      // must not silently move the stop anchor while retaining the first raid time.
      firstRaid = c;
      raidExtreme = direction === "LONG" ? c.low : c.high;
      break;
    }
  }

  if (!firstRaid || raidExtreme == null) {
    return {
      state: "TRACKING",
      protectedLevel: prot,
      detail: "waiting for a post-protected-level ≥0.1-pip wick sweep and close back inside",
    };
  }

  // Only HTF candles strictly after the raid can invalidate Setup 2. Binary
  // search that chronological boundary, then stop at the first body-close break.
  let htfLo = 0;
  let htfHi = htf.length;
  while (htfLo < htfHi) {
    const mid = (htfLo + htfHi) >>> 1;
    if (htf[mid].ts <= firstRaid.ts) htfLo = mid + 1;
    else htfHi = mid;
  }
  let htfBreak = false;
  for (let i = htfLo; i < htf.length; i++) {
    const close = htf[i].close;
    if (direction === "LONG" ? close < prot : close > prot) {
      htfBreak = true;
      break;
    }
  }
  if (htfBreak) return { state: "INVALIDATED", protectedLevel: prot, raidExtreme, raidTs: firstRaid.ts, raidCandle: firstRaid, detail: "HTF body closed beyond protected level · dealing range reset" };
  return { state: "AWAITING_LTF_CHOCH", protectedLevel: prot, raidExtreme, raidTs: firstRaid.ts, raidCandle: firstRaid, detail: "VALID_LIQUIDITY_RAID · wick swept ≥0.1 pip and close returned inside" };
}

/** Select the latest valid directional HTF order block confirmed no later than the raid. */
export function selectZoneBeforeRaid(
  zones: SMCZone[],
  candles: Candle[],
  direction: Direction,
  cutoffTs: number,
): SMCZone | null {
  const eligible = zones.filter((zone) =>
    zone.direction === direction &&
    !zone.invalidated &&
    candles[zone.displacementIndex]?.ts != null &&
    candles[zone.displacementIndex].ts <= cutoffTs
  );
  return eligible.length
    ? eligible.reduce((latest, zone) =>
        zone.displacementIndex > latest.displacementIndex ? zone : latest
      )
    : null;
}

export function latestZoneBefore(candles: Candle[], direction: Direction, cutoffTs: number): SMCZone | null {
  if (candles.length < 12) return null;
  return selectZoneBeforeRaid(detectSMCZones(candles).zones, candles, direction, cutoffTs);
}

/** Most recent directional zone INCLUDING mitigated ones (Setup 2 needs the broken OB). */
export function latestZone(candles: Candle[], direction: Direction): SMCZone | null {
  if (candles.length < 12) return null;
  const zs = detectSMCZones(candles).zones.filter((z) => z.direction === direction && !z.invalidated);
  return zs.length ? zs.reduce((a, b) => (b.displacementIndex > a.displacementIndex ? b : a)) : null;
}

// ---------------------------------------------------------------------------------------
// 4-Candle SCOB sequence (Dual-Confirmation LTF engine)
// ---------------------------------------------------------------------------------------

export type ScobPhase = "NONE" | "PRE_ENTRY" | "TRIGGERED" | "CANCELLED";
export interface ScobResult {
  phase: ScobPhase;
  direction?: Direction;
  /** C1 reference candle. */
  candle1?: Candle;
  /** C2 sweep candle and SCOB zone. */
  candle2?: Candle;
  /** C3 body-close confirmation and C4 mitigation/invalidation candles. */
  candle3?: Candle;
  candle4?: Candle;
  /** Limit entry = C2.low (bearish) / C2.high (bullish). */
  entry?: number;
  /** Stop anchor = C2.high (bearish) / C2.low (bullish). */
  anchor?: number;
  reason: string;
}

function scobC2Valid(c1: Candle, c2: Candle, direction: Direction): boolean {
  const pip = pipSize(c2.close);
  return direction === "SHORT"
    ? idmSwept(c1.high, c2.high, "SHORT", pip) && c2.close < c1.high
    : idmSwept(c1.low, c2.low, "LONG", pip) && c2.close > c1.low;
}

function scobC3Confirms(c2: Candle, c3: Candle, direction: Direction): boolean {
  const bodyHigh = Math.max(c2.open, c2.close);
  const bodyLow = Math.min(c2.open, c2.close);
  return direction === "SHORT" ? c3.close < bodyLow : c3.close > bodyHigh;
}

function scobBase(c1: Candle, c2: Candle, direction: Direction) {
  return {
    direction,
    candle1: c1,
    candle2: c2,
    entry: direction === "SHORT" ? c2.low : c2.high,
    anchor: direction === "SHORT" ? c2.high : c2.low,
  };
}

/** C1 reference, C2 strict sweep + POI tap, C3 body-close confirmation, C4 mitigation or cancellation. */
export function evaluateScob(
  closed: Candle[],
  direction: Direction,
  forming?: Candle,
  poiBounds?: { high: number; low: number },
): ScobResult {
  const n = closed.length;
  if (n < 3) return { phase: "NONE", reason: "waiting for C1, C2 sweep, and C3 confirmation" };
  const formingIsC4 = forming != null && forming.ts > closed[n - 1].ts;
  const hasClosedC4 = !formingIsC4 && n >= 4;
  const c1 = closed[n - (hasClosedC4 ? 4 : 3)];
  const c2 = closed[n - (hasClosedC4 ? 3 : 2)];
  const c3 = closed[n - (hasClosedC4 ? 2 : 1)];
  const c4 = formingIsC4 ? forming : hasClosedC4 ? closed[n - 1] : undefined;
  if (!scobC2Valid(c1, c2, direction) || !scobC3Confirms(c2, c3, direction)) {
    return { phase: "NONE", reason: "no valid C1/C2 sweep and C3 close sequence" };
  }
  // The sweep candle itself (C2) must trade into the active HTF POI.
  // A separate earlier/later POI tap cannot qualify this SCOB.
  if (poiBounds && !(c2.high >= poiBounds.low && c2.low <= poiBounds.high)) {
    return { phase: "NONE", reason: "C2 did not tap the active HTF POI" };
  }
  const base = scobBase(c1, c2, direction);
  if (!c4 || c4.ts <= c3.ts) return { ...base, candle3: c3, candle4: c4, phase: "PRE_ENTRY", reason: "C3 closed beyond the C2 body; awaiting C4 mitigation" };
  const c4Mitigates = c4.high >= c2.low && c4.low <= c2.high;
  const c4BreachesC3 = direction === "LONG" ? c4.high > c3.high : c4.low < c3.low;

  // Diagram 5 & 6: Invalidation takes precedence if C4 breaches C3's extreme before confirmed mitigation
  if (c4BreachesC3) return { ...base, candle3: c3, candle4: c4, phase: "CANCELLED", reason: "C4 breached the C3 extreme before confirmed mitigation" };
  if (c4Mitigates) return { ...base, candle3: c3, candle4: c4, phase: "TRIGGERED", reason: "C4 wick mitigated the C2 SCOB zone" };
  if (hasClosedC4) return { ...base, candle3: c3, candle4: c4, phase: "CANCELLED", reason: "C4 closed without mitigating C2; setup expired" };
  return { ...base, candle3: c3, candle4: c4, phase: "PRE_ENTRY", reason: "C4 is live; awaiting mitigation or invalidation" };
}

// ---------------------------------------------------------------------------------------
// Timeframe-adaptive risk
// ---------------------------------------------------------------------------------------

/**
 * Diagram 12: SL Trap Protection — checks if the stop anchor sits behind unmitigated Equal Highs / Equal Lows.
 */
export function isAnchorEqualLevelTrap(candles: Candle[], anchor: number, direction: Direction, tolerancePrice?: number): boolean {
  if (!(anchor > 0) || !Number.isFinite(anchor)) return false;
  // Two instrument-scaled pips preserve the FX default while correctly scaling JPY,
  // metals and crypto. A caller-supplied price tolerance remains available for tests.
  const tolerance = tolerancePrice ?? pipSize(anchor) * 2;
  if (!(tolerance >= 0) || !Number.isFinite(tolerance)) return false;
  const recent = candles.slice(-20);
  let touchCount = 0;
  for (const c of recent) {
    const price = direction === "LONG" ? c.low : c.high;
    if (Number.isFinite(price) && Math.abs(price - anchor) <= tolerance) {
      touchCount++;
    }
  }
  return touchCount >= 2; // ≥2 equal level touches form an EQH/EQL liquidity pool
}

/** Estimated bid/ask spread when no live quote is available (fraction of price). */
export function estimatedSpread(price: number, symbol?: string, assetType?: string): number {
  const s = (symbol ?? "EURUSD").toUpperCase();
  const t = assetType ?? (/(USDT|USDC|BTC|ETH)/.test(s) ? "crypto" : "forex");
  const bps = t === "crypto" ? 2 : /XAU|XAG|GOLD|SILVER|OIL|WTI|BCO|NATGAS/.test(s) || t === "commodity" ? 2.5 : t === "index" || t === "stock" ? 1.5 : 1;
  return price * bps * 1e-4;
}

/** Existing spread buffer rule: 1.5× spread. */
export const spreadBuffer = (spread: number) => spread * 1.5;

/**
 * Route 1 (A/B): 2.5 × ATR(LTF). Route 2 (C/D): 2.3 × ATR(LTF). Plus the spread buffer.
 */
export function riskBuffer(matrix: TimeframeMatrix, ltf: Candle[], mtf: Candle[], spread: number): { atrBuffer: number; atrReference: number; atrTimeframe: Timeframe; total: number; route: 1 | 2 } {
  if (!Number.isFinite(spread) || spread < 0) {
    throw new Error("Cannot construct structural stop: spread must be finite and non-negative");
  }
  const route1 = matrix.name === "A" || matrix.name === "B";
  // Both matrix routes use the native LTF ATR for stop-loss distance.
  const atrReference = atr(ltf, 14);
  const atrTimeframe = matrix.ltf;
  if (!(atrReference > 0) || !Number.isFinite(atrReference)) {
    throw new Error("Cannot construct structural stop: no valid positive ATR on the routed or fallback timeframe");
  }
  const atrBuffer = (route1 ? 2.5 : 2.3) * atrReference;
  const total = atrBuffer + spreadBuffer(spread);
  if (!(total > 0) || !Number.isFinite(total)) {
    throw new Error("Cannot construct structural stop: calculated risk buffer is invalid");
  }
  return { atrBuffer, atrReference, atrTimeframe, total, route: route1 ? 1 : 2 };
}

/** Push a stop anchor beyond the active protected swing when that swing is more extreme. */
export function constrainStopAnchorToProtectedLevel(direction: Direction, anchor: number, protectedLevel?: number): number {
  if (!Number.isFinite(anchor) || !(protectedLevel != null && protectedLevel > 0 && Number.isFinite(protectedLevel))) {
    return anchor;
  }
  return direction === "LONG" ? Math.min(anchor, protectedLevel) : Math.max(anchor, protectedLevel);
}

/** Null means no usable protected swing was supplied; otherwise validate strict structural invalidation. */
export function isStopBeyondProtectedLevel(direction: Direction, stop: number, protectedLevel?: number): boolean | null {
  if (!(protectedLevel != null && protectedLevel > 0 && Number.isFinite(protectedLevel))) return null;
  if (!Number.isFinite(stop)) return false;
  return direction === "LONG" ? stop < protectedLevel : stop > protectedLevel;
}

/** Flat round-trip transaction fee in fractional terms (4 bps). */
export const ROUND_TRIP_FEE = 0.0004;
