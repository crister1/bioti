import type { Candle, Direction, Timeframe } from "./types";
import { timeframeDurationMs } from "./matrix";
import { evaluateScob, idmSwept, pipSize } from "./institutional";
import { findBestInducementForPOI } from "./idm";
import { detectSMCZones } from "./zones";

/** Minimum external-liquidity reward relative to structural stop risk. */
export const MIN_INSTITUTIONAL_RR = 1;

export interface InstitutionalStageStatus {
  idmCandidateFound: boolean;
  idmSweepFound: boolean;
  primaryObTapFound: boolean;
  chochEvaluated: boolean;
  chochConfirmed: boolean;
  executionObFound: boolean;
}

/** Return only the earliest unmet stage so downstream diagnostics never count stages that were not reached. */
export function firstInstitutionalStageRejection(status: InstitutionalStageStatus): string | null {
  if (!status.idmCandidateFound) return "No qualifying IDM candidate was found after the Primary OB formed.";
  if (!status.idmSweepFound) return "The confirmed IDM has not been swept.";
  if (!status.primaryObTapFound) return "The Primary OB has not been tapped after the IDM sweep.";
  if (!status.chochEvaluated) return "Post-tap CHoCH evaluation was not reached despite a recorded Primary OB tap.";
  if (!status.chochConfirmed) return "No confirmed post-tap LTF CHoCH.";
  if (!status.executionObFound) return "No fresh post-tap LTF Execution OB with CHoCH-linked displacement and mandatory FVG.";
  return null;
}

export interface InstitutionalEngineResult {
  validStructure: boolean;
  protectedLevel: number | null;
  /** Confirmed HTF pivot index and timestamp backing the canonical protected level. */
  protectedIndex: number | null;
  protectedTs: number | null;
  /** Prior confirmed liquidity pool raided by the protected pivot. */
  protectedSweptLevel: number | null;
  protectedSweepIndex: number | null;
  externalLiquidity: number | null;
  externalIndex: number | null;
  externalTs: number | null;
  equilibrium: number | null;
  premiumDiscount: "DISCOUNT" | "PREMIUM" | "EQUILIBRIUM" | "UNAVAILABLE";
  obHigh: number | null;
  obLow: number | null;
  obTs: number | null;
  idmLevel: number | null;
  idmSwept: boolean;
  obTapped: boolean;
  ltfConfirmed: boolean;
  ltfConfirmation: "CHOCH" | null;
  /** Which post-tap CHoCH route confirmed: standard main structure or IDM-led alternative. */
  ltfChochType: "MAIN_CHOCH" | "ALTERNATIVE_CHOCH" | null;
  executionObHigh: number | null;
  executionObLow: number | null;
  executionObTs: number | null;
  executionFvgHigh: number | null;
  executionFvgLow: number | null;
  executionFvgTs: number | null;
  executionEntry: number | null;
  /** Active trade-planning entry: Primary OB before LTF execution confirmation, then LTF OB. */
  activeEntry: number | null;
  /** Stop is permanently anchored beyond the canonical HTF protected swing. */
  activeStopLoss: number | null;
  riskSource: "HTF_PROTECTED" | null;
  executionSweepExtreme: number | null;
  rr: number;
  tp1: number | null;
  tp2: number | null;
  stopLoss: number | null;
  authorized: boolean;
  reasons: string[];
}

/**
 * Canonical checklist lifecycle projection. Each stage is monotonic and depends
 * on its predecessor; a later-stage flag cannot make an earlier stage pass.
 */
export function deriveChecklistLifecycle(
  canonicalProtectedSweep: boolean,
  engine: Pick<InstitutionalEngineResult, "idmSwept" | "obTapped" | "ltfConfirmed">,
): { canonicalSweep: boolean; idmSweep: boolean; primaryObTapped: boolean; ltfConfirmed: boolean } {
  const idmSweep = engine.idmSwept;
  const primaryObTapped = idmSweep && engine.obTapped;
  return {
    canonicalSweep: canonicalProtectedSweep,
    idmSweep,
    primaryObTapped,
    ltfConfirmed: primaryObTapped && engine.ltfConfirmed,
  };
}

interface Pivot { index: number; price: number; side: "HIGH" | "LOW" }

/**
 * Place the stop beyond the canonical HTF protected swing. LTF sweep and
 * execution-OB geometry are deliberately not inputs to stop placement.
 */
/**
 * Adaptive price-based institutional SL buffer.
 * Uses only the supplied closed HTF candles: recent 14-bar mean true-range %
 * is compared with the median true-range % of preceding candles. The baseline
 * is 0.20%, bounded to 0.10%-0.50%; insufficient/degenerate data falls back
 * to the 0.20% baseline.
 */
export function deriveAdaptiveInstitutionalBufferPercent(candles: Candle[]): number {
  const BASE = 0.002;
  const MIN = 0.001;
  const MAX = 0.005;
  const ranges: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const previousClose = i > 0 ? candles[i - 1].close : c.close;
    if (![c.high, c.low, previousClose].every(Number.isFinite) || previousClose <= 0) continue;
    const trueRange = Math.max(c.high - c.low, Math.abs(c.high - previousClose), Math.abs(c.low - previousClose));
    ranges.push(trueRange / previousClose);
  }
  if (ranges.length === 0) return BASE;
  const recent = ranges.slice(-14);
  const baselineSource = ranges.slice(0, Math.max(0, ranges.length - recent.length));
  const baseline = baselineSource.length > 0 ? baselineSource : ranges;
  const sorted = [...baseline].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
  const recentMean = recent.reduce((sum, value) => sum + value, 0) / recent.length;
  if (!Number.isFinite(median) || median <= 0 || !Number.isFinite(recentMean)) return BASE;
  return Math.min(MAX, Math.max(MIN, BASE * (recentMean / median)));
}

export type ProtectedStopLossFailure =
  | "MISSING_OR_NONFINITE_STOP_INPUT"
  | "INVALID_STOP_BUFFER"
  | "BUFFERED_STOP_NONPOSITIVE"
  | "STOP_NOT_BEYOND_ENTRY";

export type ProtectedStopLossResult =
  | { stopLoss: number; failure: null }
  | { stopLoss: null; failure: ProtectedStopLossFailure };

export function deriveProtectedStopLossResult(
  direction: Direction, entry: number, protectedLevel: number, buffer: number,
): ProtectedStopLossResult {
  if (![entry, protectedLevel].every(Number.isFinite) || entry <= 0 || protectedLevel <= 0) {
    return { stopLoss: null, failure: "MISSING_OR_NONFINITE_STOP_INPUT" };
  }
  if (!Number.isFinite(buffer) || buffer < 0) {
    return { stopLoss: null, failure: "INVALID_STOP_BUFFER" };
  }
  const stop = direction === "LONG" ? protectedLevel - buffer : protectedLevel + buffer;
  if (!Number.isFinite(stop) || stop <= 0) {
    return { stopLoss: null, failure: "BUFFERED_STOP_NONPOSITIVE" };
  }
  if (direction === "LONG" ? stop >= entry : stop <= entry) {
    return { stopLoss: null, failure: "STOP_NOT_BEYOND_ENTRY" };
  }
  return { stopLoss: stop, failure: null };
}

export function deriveProtectedStopLoss(
  direction: Direction, entry: number, protectedLevel: number, buffer: number,
): number | null {
  return deriveProtectedStopLossResult(direction, entry, protectedLevel, buffer).stopLoss;
}

export interface InstitutionalExecutionRisk {
  stopLoss: number | null;
  rr: number;
  stopFailure: ProtectedStopLossFailure | null;
}

/**
 * Evaluate execution risk only after every required execution input exists.
 * Missing post-tap execution structure is an upstream stage failure, not an
 * invalid stop or a sub-1R target. This helper deliberately does not relax
 * stop geometry or the minimum reward/risk threshold.
 */
export function deriveInstitutionalExecutionRisk(
  direction: Direction, entry: number | null, protectedLevel: number | null,
  target: number | null, buffer: number,
): InstitutionalExecutionRisk {
  if (entry == null || protectedLevel == null || target == null) {
    return { stopLoss: null, rr: 0, stopFailure: null };
  }
  const stop = deriveProtectedStopLossResult(direction, entry, protectedLevel, buffer);
  if (stop.failure || stop.stopLoss == null) {
    return { stopLoss: null, rr: 0, stopFailure: stop.failure };
  }

  const risk = Math.abs(entry - stop.stopLoss);
  const rr = risk > 0 ? Math.abs(target - entry) / risk : 0;
  return { stopLoss: stop.stopLoss, rr, stopFailure: null };
}
/**
 * Return the first body-close BOS candle after a swept protected swing, provided
 * the protected origin is still intact at the current closed-candle cutoff.
 * Suffix extrema make the invalidation check O(1) after the first break.
 */
export function findFirstConfirmedBreakIndex(
  candles: Candle[],
  candidateIndex: number,
  breakPrice: number,
  protectedPrice: number,
  direction: Direction,
  suffixMinClose: number[],
  suffixMaxClose: number[],
): number {
  // A 2-right pivot is only confirmed after candidateIndex + 2 closes.
  // The first candle that can confirm BOS without same-bar ordering ambiguity is +3.
  for (let j = candidateIndex + 3; j < candles.length; j++) {
    const close = candles[j].close;
    const originViolated = direction === "LONG" ? close < protectedPrice : close > protectedPrice;
    if (originViolated) return -1;
    const closedBreak = direction === "LONG" ? close > breakPrice : close < breakPrice;
    if (!closedBreak) continue;
    const laterInvalidated = direction === "LONG"
      ? suffixMinClose[j + 1] < protectedPrice
      : suffixMaxClose[j + 1] > protectedPrice;
    return laterInvalidated ? -1 : j;
  }
  return -1;
}

/** A directional three-candle FVG completed during the BOS displacement leg. */
export function findDisplacementFvgIndex(
  candles: Candle[],
  breakIndex: number,
  direction: Direction,
): number {
  // The BOS candle may be the middle candle of the three-candle sequence.
  // Allow the FVG's third candle to complete on the BOS candle or either of
  // the next two closed candles; the FVG requirement itself remains mandatory.
  const last = Math.min(candles.length - 1, breakIndex + 2);
  for (let i = Math.max(2, breakIndex); i <= last; i++) {
    const hasGap = direction === "LONG"
      ? candles[i].low > candles[i - 2].high
      : candles[i].high < candles[i - 2].low;
    if (hasGap) return i;
  }
  return -1;
}

/** Confirm 2-left/2-right pivots. The pivot is only available after its right-hand bars close. */
function confirmedPivots(candles: Candle[]): Pivot[] {
  const out: Pivot[] = [];
  for (let i = 2; i < candles.length - 2; i++) {
    const c = candles[i];
    if (c.high > candles[i - 1].high && c.high > candles[i - 2].high &&
        c.high >= candles[i + 1].high && c.high >= candles[i + 2].high) {
      out.push({ index: i, price: c.high, side: "HIGH" });
    }
    if (c.low < candles[i - 1].low && c.low < candles[i - 2].low &&
        c.low <= candles[i + 1].low && c.low <= candles[i + 2].low) {
      out.push({ index: i, price: c.low, side: "LOW" });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

/**
 * A protected swing is a valid liquidity raid only when its wick trades
 * strictly beyond a previously confirmed pool and that same candle closes
 * back through the pool. The reclaim must occur on the sweep candle itself.
 */
export function isWickSweepAndReclaim(
  candle: Candle,
  priorPoolPrice: number,
  direction: Direction,
): boolean {
  if (![candle.high, candle.low, candle.close, priorPoolPrice].every(Number.isFinite) ||
      priorPoolPrice <= 0 || candle.low <= 0 || candle.high <= candle.low) return false;
  return direction === "LONG"
    ? candle.low < priorPoolPrice && candle.close > priorPoolPrice
    : candle.high > priorPoolPrice && candle.close < priorPoolPrice;
}

function lastIndex<T>(items: T[], predicate: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i--) if (predicate(items[i])) return i;
  return -1;
}

/**
 * External dealing-range liquidity is the farthest confirmed opposing swing
 * beyond the protected level, not simply the most recently formed swing.
 */
/**
 * The primary HTF POI must remain fully on the retracement side of its
 * protected swing: above Protected Low for LONG, below Protected High for SHORT.
 */
export function isPrimaryObOnProtectedSide(
  direction: Direction,
  protectedPrice: number,
  obHigh: number,
  obLow: number,
): boolean {
  if (![protectedPrice, obHigh, obLow].every(Number.isFinite) ||
      protectedPrice <= 0 || obLow <= 0 || obHigh <= obLow) return false;
  return direction === "LONG" ? obLow > protectedPrice : obHigh < protectedPrice;
}

export function selectExternalLiquidityPivot(
  pivots: Pivot[],
  suffixMinLow: number[],
  suffixMaxHigh: number[],
  protectedIndex: number,
  protectedPrice: number,
  direction: Direction,
): Pivot | undefined {
  let selected: Pivot | undefined;
  for (const pivot of pivots) {
    if (pivot.index <= protectedIndex) continue;
    const beyondProtected = direction === "LONG"
      ? pivot.price > protectedPrice
      : pivot.price < protectedPrice;
    if (!beyondProtected) continue;
    if (!selected || (direction === "LONG"
      ? pivot.price > selected.price
      : pivot.price < selected.price)) selected = pivot;
  }
  return selected;
}


export type InstitutionalLtfConfirmation = "CHOCH";

/**
 * Select the post-tap execution OB whose displacement confirms the directional
 * CHoCH and leaves a mandatory three-candle FVG. Candidate OB formation must
 * occur after the primary POI tap. Later mitigation is allowed only after the
 * FVG is complete, because that later touch may be the intended limit fill.
 */
export function selectLtfExecutionOb(
  candles: Candle[],
  tapIndex: number,
  chochIndex: number,
  direction: Direction,
): {
  obHigh: number;
  obLow: number;
  obTs: number;
  fvgHigh: number;
  fvgLow: number;
  fvgTs: number;
} | null {
  const confirmation = candles[chochIndex];
  if (!confirmation || tapIndex < 0 || chochIndex <= tapIndex) return null;

  const candidate = detectSMCZones(candles).zones
    .filter((zone) => zone.direction === direction)
    .filter((zone) => zone.startIndex > tapIndex && zone.displacementIndex > tapIndex)
    .filter((zone) => Math.abs(zone.displacementIndex - chochIndex) <= 1)
    .filter((zone) => zone.fvg.index >= zone.displacementIndex && zone.fvg.index <= zone.displacementIndex + 2)
    .filter((zone) => zone.displacementIndex <= chochIndex)
    .filter((zone) => zone.fvg.index < candles.length)
    // Wick mitigation after FVG completion is a potential proximal-limit fill,
    // not automatic invalidation. Invalidate only on a later body close beyond
    // the execution OB's distal boundary, evaluated as of the current cutoff.
    .filter((zone) => !candles.slice(zone.fvg.index + 1).some((candle) =>
      direction === "LONG" ? candle.close < zone.low : candle.close > zone.high
    ))
    .filter((zone) => direction === "LONG"
      ? confirmation.close > zone.brokenLevel
      : confirmation.close < zone.brokenLevel)
    .sort((a, b) => b.displacementIndex - a.displacementIndex || b.score - a.score)[0];

  if (!candidate) return null;
  const fvg = candidate.fvg;
  const fvgCandle = candles[fvg.index];
  if (!fvgCandle || !(fvg.high > fvg.low)) return null;

  return {
    obHigh: candidate.high,
    obLow: candidate.low,
    obTs: candidate.ts,
    fvgHigh: fvg.high,
    fvgLow: fvg.low,
    fvgTs: fvgCandle.ts,
  };
}

/** LTF execution OB must be no farther than 0.5R from the original Primary OB entry.
 * R is measured from the original Primary OB proximal entry to its protected-level SL.
 */
export function isLtfExecutionObWithinHalfR(
  originalObEntry: number,
  executionObEntry: number,
  originalObStopLoss: number,
): boolean {
  if (![originalObEntry, executionObEntry, originalObStopLoss].every(Number.isFinite) ||
      originalObEntry <= 0 || executionObEntry <= 0 || originalObStopLoss <= 0) return false;
  const originalRisk = Math.abs(originalObEntry - originalObStopLoss);
  if (originalRisk <= 0) return false;
  const placementDistance = Math.abs(executionObEntry - originalObEntry);
  const tolerance = Math.max(1e-10, Math.abs(originalObEntry) * 1e-10);
  return placementDistance <= originalRisk * 0.5 + tolerance;
}

/** Proximal limit entry: bullish OB high, bearish OB low. */
export function deriveProximalExecutionEntry(
  direction: Direction,
  obHigh: number,
  obLow: number,
): number | null {
  if (![obHigh, obLow].every(Number.isFinite) || obLow <= 0 || obHigh <= obLow) return null;
  return direction === "LONG" ? obHigh : obLow;
}

/**
 * Strict four-stage CHoCH. All swing points are 2-left/2-right confirmed,
 * and each pivot is only usable after its two right-hand candles have closed.
 * LONG: LL -> LH -> body close below LL -> bullish body close above LH.
 * SHORT: HH -> HL -> body close above HH -> bearish body close below HL.
 */
/**
 * Find a post-tap structural CHoCH and return the candle index that confirms it.
 * Both modes require a confirmed reversal structure: LONG LL -> LH -> close above
 * LH; SHORT HH -> HL -> close below HL. Strict mode additionally requires the
 * counter-directional break of the new extreme before the reversal close.
 */
function findIdmLedChochConfirmationIndex(
  candles: Candle[], tapIndex: number, sweepIndex: number, direction: Direction, strictMode: boolean,
): number {
  // IDM-led confirmation must preserve the complete reversal chronology:
  // LONG: confirmed LL -> confirmed LH -> break below LL -> bullish reclaim above LH.
  // SHORT is the exact mirror. Frequency accepts a wick through the extreme;
  // strict requires a body close through it. The reclaim is always a body close.
  if (sweepIndex < 0 || sweepIndex > tapIndex) return -1;
  const pivots = confirmedPivots(candles);
  const highs = pivots.filter(p => p.side === "HIGH");
  const lows = pivots.filter(p => p.side === "LOW");

  if (direction === "LONG") {
    for (let a = 0; a < lows.length; a++) {
      const ll = lows[a];
      const priorLow = [...lows.slice(0, a)].reverse().find(p => p.index + 2 < ll.index);
      if (!priorLow || ll.price >= priorLow.price) continue;
      const priorHigh = [...highs].reverse().find(p => p.index < ll.index && p.index + 2 < ll.index);
      if (!priorHigh) continue;
      const lh = [...highs].reverse().find(p =>
        p.index > ll.index && p.index + 2 < candles.length &&
        p.price < priorHigh.price && p.index + 2 < (candles.length - 1)
      );
      if (!lh) continue;
      const lhAvailable = lh.index + 2;
      if (lhAvailable >= sweepIndex) continue;
      const confirmation = candles.findIndex((c, index) =>
        index > tapIndex && c.close > c.open && c.close > lh.price);
      if (confirmation < 0) continue;
      const breakIndex = candles.findIndex((c, index) => index >= sweepIndex && index < tapIndex &&
        index > lhAvailable && index < confirmation && (
          strictMode ? c.close < ll.price : c.low < ll.price
        ));
      if (breakIndex >= 0) return confirmation;
    }
    return -1;
  }

  for (let a = 0; a < highs.length; a++) {
    const hh = highs[a];
    const priorHigh = [...highs.slice(0, a)].reverse().find(p => p.index + 2 < hh.index);
    if (!priorHigh || hh.price <= priorHigh.price) continue;
    const priorLow = [...lows].reverse().find(p => p.index < hh.index && p.index + 2 < hh.index);
    if (!priorLow) continue;
    const hl = [...lows].reverse().find(p =>
      p.index > hh.index && p.price > priorLow.price && p.index + 2 < (candles.length - 1)
    );
    if (!hl) continue;
    const hlAvailable = hl.index + 2;
    if (hlAvailable >= sweepIndex) continue;
    const confirmation = candles.findIndex((c, index) =>
      index > tapIndex && c.close < c.open && c.close < hl.price);
    if (confirmation < 0) continue;
    const breakIndex = candles.findIndex((c, index) => index >= sweepIndex && index < tapIndex &&
      index > hlAvailable && index < confirmation && (
        strictMode ? c.close > hh.price : c.high > hh.price
      ));
    if (breakIndex >= 0) return confirmation;
  }
  return -1;
}

function findPostTapChochConfirmation(
  candles: Candle[], tapIndex: number, direction: Direction, strictMode: boolean,
  idmSweepIndex = -1,
): { index: number; type: "MAIN_CHOCH" | "ALTERNATIVE_CHOCH" } | null {
  // Alternative CHoCH: an already-confirmed LH/HL is reclaimed after IDM sweep
  // and the subsequent Primary-OB tap.
  const idmLedIndex = findIdmLedChochConfirmationIndex(candles, tapIndex, idmSweepIndex, direction, strictMode);
  if (idmLedIndex >= 0) return { index: idmLedIndex, type: "ALTERNATIVE_CHOCH" };

  // Main CHoCH: the complete reversal structure forms after the Primary-OB tap.
  const pivots = confirmedPivots(candles).filter(p => p.index > tapIndex);
  const lows = pivots.filter(p => p.side === "LOW");
  const highs = pivots.filter(p => p.side === "HIGH");

  if (direction === "LONG") {
    for (let a = 0; a < lows.length; a++) {
      const ll = lows[a];
      const priorLow = [...lows.slice(0, a)].reverse().find(p => p.index + 2 < ll.index);
      if (!priorLow || ll.price >= priorLow.price) continue;
      const priorHigh = [...highs].reverse().find(p => p.index < ll.index && p.index + 2 < ll.index);
      if (!priorHigh) continue;
      const lh = [...highs].reverse().find(p => p.index > ll.index && p.price < priorHigh.price);
      if (!lh) continue;

      const lhAvailable = lh.index + 2;
      const breakIndex = candles.findIndex((c, i) => i > lhAvailable && (
        strictMode ? c.close < ll.price : c.low < ll.price
      ));
      if (breakIndex < 0) continue;
      const confirmation = candles.findIndex((c, i) =>
        i > breakIndex && c.close > lh.price && c.close > c.open &&
        !candles.slice(breakIndex + 1, i).some(bar => bar.close < ll.price));
      if (confirmation >= 0) return { index: confirmation, type: "MAIN_CHOCH" };
    }
    return null;
  }

  for (let a = 0; a < highs.length; a++) {
    const hh = highs[a];
    const priorHigh = [...highs.slice(0, a)].reverse().find(p => p.index + 2 < hh.index);
    if (!priorHigh || hh.price <= priorHigh.price) continue;
    const priorLow = [...lows].reverse().find(p => p.index < hh.index && p.index + 2 < hh.index);
    if (!priorLow) continue;
    const hl = [...lows].reverse().find(p => p.index > hh.index && p.price > priorLow.price);
    if (!hl) continue;

    const hlAvailable = hl.index + 2;
    const breakIndex = candles.findIndex((c, i) => i > hlAvailable && (
      strictMode ? c.close > hh.price : c.high > hh.price
    ));
    if (breakIndex < 0) continue;
    const confirmation = candles.findIndex((c, i) =>
      i > breakIndex && c.close < hl.price && c.close < c.open &&
      !candles.slice(breakIndex + 1, i).some(bar => bar.close > hh.price));
    if (confirmation >= 0) return { index: confirmation, type: "MAIN_CHOCH" };
  }
  return null;
}

function findPostTapChochConfirmationIndex(
  candles: Candle[], tapIndex: number, direction: Direction, strictMode: boolean,
  idmSweepIndex = -1,
): number {
  return findPostTapChochConfirmation(candles, tapIndex, direction, strictMode, idmSweepIndex)?.index ?? -1;
}

/** Strict four-stage CHoCH: LL -> LH -> close below LL -> bullish close above LH (and SHORT mirror). */
export function hasStrictFourStageChoch(
  candles: Candle[], tapIndex: number, direction: Direction,
): boolean {
  if (!Number.isInteger(tapIndex) || tapIndex < 0 || tapIndex >= candles.length - 1) return false;
  return findPostTapChochConfirmationIndex(candles, tapIndex, direction, true) >= 0;
}

/**
 * Compatibility-facing institutional confirmation helper. SCOB is deliberately
 * excluded; only a structurally validated post-tap CHoCH can confirm execution.
 */
export function detectPostTapLtfConfirmation(
  candles: Candle[], tapIndex: number, direction: Direction, strictMode = false,
  idmSweepIndex = -1,
): InstitutionalLtfConfirmation | null {
  if (!Number.isInteger(tapIndex) || tapIndex < 0 || tapIndex >= candles.length - 1) return null;
  return findPostTapChochConfirmationIndex(candles, tapIndex, direction, strictMode, idmSweepIndex) >= 0
    ? "CHOCH"
    : null;
}

/**
 * Find the first IDM sweep after the IDM pivot becomes available, then the
 * first primary-OB overlap on a distinct later candle. The sweep candle
 * itself cannot also satisfy the tap stage; pre-sweep overlaps are ignored.
 */
export function findPostSweepObTapIndices(
  candles: Candle[],
  idmLevel: number,
  obLow: number,
  obHigh: number,
  direction: Direction,
  idmAvailableTs: number,
): { sweepIndex: number; tapIndex: number } {
  let sweepIndex = -1;
  let tapIndex = -1;
  const sweepPip = pipSize(idmLevel);

  for (let i = 0; i < candles.length; i++) {
    const candle = candles[i];
    if (candle.ts < idmAvailableTs) continue;

    if (sweepIndex < 0) {
      const wickExtreme = direction === "LONG" ? candle.low : candle.high;
      if (idmSwept(idmLevel, wickExtreme, direction, sweepPip)) sweepIndex = i;
    }

    // The primary-OB tap must be a distinct later closed candle.
    // A single candle cannot establish both chronological stages.
    if (sweepIndex >= 0 && i > sweepIndex && candle.high >= obLow && candle.low <= obHigh) {
      tapIndex = i;
      break;
    }
  }

  return { sweepIndex, tapIndex };
}

/**
 * Closed-candle SMC state machine. It deliberately has no indicator dependencies.
 * Sweeps use wicks; BOS/CHoCH and invalidation use candle closes.
 */
export function evaluateInstitutionalEngine(
  htf: Candle[],
  ltf: Candle[],
  direction: Direction,
  entryHint?: number,
  htfTimeframe: Timeframe = "1H",
  mode: "strict" | "frequency" = "strict",
): InstitutionalEngineResult {
  const fail = (reason: string): InstitutionalEngineResult => ({
    validStructure: false, protectedLevel: null, protectedIndex: null, protectedTs: null,
    protectedSweptLevel: null, protectedSweepIndex: null,
    externalLiquidity: null, externalIndex: null, externalTs: null, equilibrium: null,
    premiumDiscount: "UNAVAILABLE", obHigh: null, obLow: null, obTs: null, idmLevel: null,
    idmSwept: false, obTapped: false, ltfConfirmed: false, ltfConfirmation: null, ltfChochType: null,
    executionObHigh: null, executionObLow: null, executionObTs: null,
    executionFvgHigh: null, executionFvgLow: null, executionFvgTs: null,
    executionEntry: null, activeEntry: null, activeStopLoss: null, riskSource: null,
    executionSweepExtreme: null, rr: 0,
    tp1: null, tp2: null, stopLoss: null, authorized: false, reasons: [reason],
  });
  if (htf.length < 8 || ltf.length < 5) return fail("Insufficient closed candles to confirm institutional structure.");

  const pivots = confirmedPivots(htf);
  const side = direction === "LONG" ? "LOW" : "HIGH";
  const opposite = direction === "LONG" ? "HIGH" : "LOW";
  const ext = (c: Candle) => direction === "LONG" ? c.low : c.high;
  const sweeps = pivots.filter(p => p.side === side);
  const opposing = pivots.filter(p => p.side === opposite);
  let protectedPivot: Pivot | undefined;
  let protectedSweptLevel: number | undefined;
  let displacementIndex = -1;
  // Precompute suffix close extremes once. The previous implementation allocated and
  // rescanned htf.slice(j + 1) for every candidate break, creating quadratic work
  // inside the candidate loop during every backtest evaluation.
  const suffixMinClose = new Array<number>(htf.length + 1).fill(Infinity);
  const suffixMaxClose = new Array<number>(htf.length + 1).fill(-Infinity);
  const suffixMinLow = new Array<number>(htf.length + 1).fill(Infinity);
  const suffixMaxHigh = new Array<number>(htf.length + 1).fill(-Infinity);
  for (let i = htf.length - 1; i >= 0; i--) {
    suffixMinClose[i] = Math.min(htf[i].close, suffixMinClose[i + 1]);
    suffixMaxClose[i] = Math.max(htf[i].close, suffixMaxClose[i + 1]);
    suffixMinLow[i] = Math.min(htf[i].low, suffixMinLow[i + 1]);
    suffixMaxHigh[i] = Math.max(htf[i].high, suffixMaxHigh[i + 1]);
  }
  // Select the newest COMPLETE protected-level chain. Do not commit to a later
  // swept swing until its external target, OB origin, FVG and OB validity have
  // all been checked: a later incomplete candidate must not mask an earlier
  // fully-qualified structure.
  let external: Pivot | undefined;
  let obIndex = -1;
  let candidateFailure: string | undefined;

  for (const candidate of [...sweeps].reverse()) {
    let previousPool: Pivot | undefined;
    for (let k = sweeps.length - 1; k >= 0; k--) {
      const p = sweeps[k];
      // The raided reference pool must itself have been confirmed before
      // the candidate swing forms; otherwise the sweep is not knowable in real time.
      if (p.index + 2 < candidate.index &&
          isWickSweepAndReclaim(htf[candidate.index], p.price, direction)) {
        previousPool = p;
        break;
      }
    }
    if (!previousPool) continue;

    let breakPivot: Pivot | undefined;
    for (let k = opposing.length - 1; k >= 0; k--) {
      const p = opposing[k];
      // The opposing break level must already have been confirmed before the
      // candidate sweep begins; its two right-hand bars cannot overlap the sweep.
      if (p.index + 2 < candidate.index && p.index > previousPool.index) {
        breakPivot = p;
        break;
      }
    }
    if (!breakPivot) continue;

    const firstBreakIndex = findFirstConfirmedBreakIndex(
      htf, candidate.index, breakPivot.price, candidate.price, direction,
      suffixMinClose, suffixMaxClose,
    );
    if (firstBreakIndex < 0) continue;

    const candidateExternal = selectExternalLiquidityPivot(
      opposing, suffixMinLow, suffixMaxHigh, candidate.index, candidate.price, direction,
    );
    if (!candidateExternal) {
      candidateFailure ??= "No confirmed opposing external liquidity target.";
      continue;
    }

    let candidateObIndex = -1;
    for (let i = firstBreakIndex - 1; i >= candidate.index; i--) {
      const c = htf[i];
      if (direction === "LONG" ? c.close < c.open : c.close > c.open) {
        candidateObIndex = i;
        break;
      }
    }
    if (candidateObIndex < 0 || firstBreakIndex < 2) {
      candidateFailure ??= "No qualifying origin candle for the displacement order block.";
      continue;
    }

    const candidateFvgIndex = findDisplacementFvgIndex(htf, firstBreakIndex, direction);
    if (candidateFvgIndex < 0) {
      candidateFailure ??= "Displacement did not leave the required three-candle fair value gap.";
      continue;
    }

    const candidateOb = htf[candidateObIndex];
    if (!isPrimaryObOnProtectedSide(direction, candidate.price, candidateOb.high, candidateOb.low)) {
      candidateFailure ??= direction === "LONG"
        ? "The primary LONG order block is not fully above its Protected Low."
        : "The primary SHORT order block is not fully below its Protected High.";
      continue;
    }
    // The OB must be the final opposing candle before the displacement leg,
    // and that leg must complete its FVG after the OB within the BOS window.
    // This prevents an unrelated earlier opposing candle being promoted to POI.
    const displacementStart = candidateObIndex + 1;
    const hasDirectionalDisplacement = displacementStart <= firstBreakIndex &&
      htf.slice(displacementStart, firstBreakIndex + 1).some(c =>
        direction === "LONG" ? c.close > c.open : c.close < c.open);
    const fvgIsPartOfDisplacement = candidateFvgIndex >= candidateObIndex + 2 &&
      candidateFvgIndex <= firstBreakIndex + 2;
    if (!hasDirectionalDisplacement || !fvgIsPartOfDisplacement) {
      candidateFailure ??= "The candidate order block is not causally linked to the BOS displacement and FVG.";
      continue;
    }
    const candidateObBodyMidpoint = (candidateOb.open + candidateOb.close) / 2;
    const htfInvalidated = htf.slice(candidateObIndex + 1).some(candle =>
      direction === "LONG" ? candle.close < candidateObBodyMidpoint : candle.close > candidateObBodyMidpoint
    );
    // LTF closes invalidate while the next HTF candle is still forming.
    const ltfInvalidated = ltf.some(candle =>
      candle.ts >= candidateOb.ts + timeframeDurationMs(htfTimeframe) &&
      (direction === "LONG" ? candle.close < candidateObBodyMidpoint : candle.close > candidateObBodyMidpoint)
    );
    const candidateObInvalidated = htfInvalidated || ltfInvalidated;
    if (candidateObInvalidated) {
      candidateFailure ??= "The primary order block was invalidated by a candle-body close.";
      continue;
    }

    protectedPivot = candidate;
    protectedSweptLevel = previousPool.price;
    displacementIndex = firstBreakIndex;
    external = candidateExternal;
    obIndex = candidateObIndex;
    break;
  }

  const selectedExternal = external;
  if (!protectedPivot || !selectedExternal || displacementIndex < 0) {
    return fail(candidateFailure ?? "No swept swing followed by a confirmed body-close structure break.");
  }

  const ob = htf[obIndex];
  const obHigh = ob.high;
  const obLow = ob.low;
  const primaryEntry = deriveProximalExecutionEntry(direction, obHigh, obLow);
  const bufferPercent = deriveAdaptiveInstitutionalBufferPercent(htf);
  // SL is permanently anchored beyond the HTF protected pivot. This original
  // Primary-OB risk defines the 1R placement envelope for the LTF execution OB.
  const primaryBuffer = protectedPivot.price * bufferPercent;
  const primaryStop = primaryEntry == null
    ? null
    : deriveProtectedStopLossResult(direction, primaryEntry, protectedPivot.price, primaryBuffer).stopLoss;

  const equilibrium = protectedPivot.price + 0.5 * (selectedExternal.price - protectedPivot.price);
  // The legacy entry hint is intentionally ignored: execution is now anchored
  // exclusively to the validated LTF OB proximal boundary.
  void entryHint;

  // IDM is selected only from confirmed internal pivots formed after the
  // completed BOS, strictly on the protective side of the primary POI.
  const idm = findBestInducementForPOI(
    htf,
    { top: obHigh, bottom: obLow },
    displacementIndex,
    direction,
    2,
  );
  const idmLevel = idm?.price ?? null;
  // The candidate pivot is not knowable until its two right-hand candles close.
  // LTF sweep and OB tap must both occur after that confirmation time.
  const idmAvailableTs = idm
    ? htf[idm.index + 2].ts + timeframeDurationMs(htfTimeframe)
    : Infinity;
  const { sweepIndex, tapIndex } = idmLevel == null
    ? { sweepIndex: -1, tapIndex: -1 }
    : findPostSweepObTapIndices(ltf, idmLevel, obLow, obHigh, direction, idmAvailableTs);
  const idmSweepConfirmed = sweepIndex >= 0;
  // Enforce the distinct-candle chronology even at the state transition boundary.
  const obTapped = tapIndex >= 0 && idmSweepConfirmed && sweepIndex < tapIndex;

  // Execution is CHoCH-led only. A SCOB or an unrelated FVG cannot substitute
  // for the post-tap structural reversal and its displacement-linked imbalance.
  const chochConfirmation = obTapped
    ? findPostTapChochConfirmation(ltf, tapIndex, direction, mode === "strict", sweepIndex)
    : null;
  const chochIndex = chochConfirmation?.index ?? -1;
  const executionObCandidate = chochIndex >= 0
    ? selectLtfExecutionOb(ltf, tapIndex, chochIndex, direction)
    : null;
  const candidateExecutionEntry = executionObCandidate
    ? deriveProximalExecutionEntry(direction, executionObCandidate.obHigh, executionObCandidate.obLow)
    : null;
  const executionObWithinHalfR = !!executionObCandidate && primaryEntry != null && primaryStop != null &&
    candidateExecutionEntry != null &&
    isLtfExecutionObWithinHalfR(primaryEntry, candidateExecutionEntry, primaryStop);
  const executionOb = executionObWithinHalfR ? executionObCandidate : null;
  const executionEntry = executionOb ? candidateExecutionEntry : null;
  const executionSweepExtreme = sweepIndex >= 0
    ? (direction === "LONG" ? ltf[sweepIndex].low : ltf[sweepIndex].high)
    : null;
  const ltfConfirmation: "CHOCH" | null = executionOb && executionEntry != null ? "CHOCH" : null;
  const ltfConfirmed = ltfConfirmation != null;

  // Premium/discount is an execution-stage check. Do not use the primary POI
  // edge as a substitute entry when the post-tap execution OB is still missing.
  const authoritativeEntry = executionEntry ?? deriveProximalExecutionEntry(direction, obHigh, obLow);
  const authoritativePd = authoritativeEntry == null
    ? "UNAVAILABLE"
    : direction === "LONG"
      ? authoritativeEntry < equilibrium ? "DISCOUNT" : authoritativeEntry > equilibrium ? "PREMIUM" : "EQUILIBRIUM"
      : authoritativeEntry > equilibrium ? "PREMIUM" : authoritativeEntry < equilibrium ? "DISCOUNT" : "EQUILIBRIUM";

  const tp2 = selectedExternal.price;
  // Entry may switch to the post-tap LTF OB, but SL remains beyond this same
  // HTF protected pivot. Recompute risk using the selected executable entry.
  const hasValidLtfExecution = executionOb != null && executionEntry != null;
  const executionRisk = deriveInstitutionalExecutionRisk(
    direction, executionEntry, protectedPivot.price, tp2, primaryBuffer,
  );
  const activeEntry = hasValidLtfExecution ? executionEntry : primaryEntry;
  const activeStopLoss = hasValidLtfExecution ? executionRisk.stopLoss : primaryStop;
  const riskSource: "HTF_PROTECTED" | null = activeEntry == null || activeStopLoss == null
    ? null
    : "HTF_PROTECTED";
  const activeRisk = activeEntry != null && activeStopLoss != null
    ? Math.abs(activeEntry - activeStopLoss)
    : 0;
  const rr = hasValidLtfExecution ? executionRisk.rr
    : activeRisk > 0 ? Math.abs(tp2 - activeEntry!) / activeRisk : 0;
  const stopLoss = activeStopLoss;
  const tp1 = activeEntry == null ? null : activeEntry + (tp2 - activeEntry) * 0.5;
  const reasons: string[] = [];
  const stageRejection = firstInstitutionalStageRejection({
    idmCandidateFound: idmLevel != null,
    idmSweepFound: idmSweepConfirmed,
    primaryObTapFound: obTapped,
    chochEvaluated: obTapped,
    chochConfirmed: chochIndex >= 0,
    executionObFound: executionOb != null,
  });
  if (stageRejection) reasons.push(stageRejection);
  if (executionObCandidate && !executionObWithinHalfR) {
    reasons.push("LTF Execution OB placement is more than 0.5R from the original Primary OB entry (R measured to the protected-level stop).");
  }
  if (authoritativeEntry != null && authoritativePd !== (direction === "LONG" ? "DISCOUNT" : "PREMIUM")) reasons.push("Proximal LTF execution entry is not in the required premium/discount array.");
  if (executionRisk.stopFailure) {
    const stopFailureReasons: Record<ProtectedStopLossFailure, string> = {
      MISSING_OR_NONFINITE_STOP_INPUT: "HTF protected-level stop unavailable: protected level or entry is missing or non-finite.",
      INVALID_STOP_BUFFER: "Invalid HTF protected-level stop buffer: buffer is negative or non-finite.",
      BUFFERED_STOP_NONPOSITIVE: "Buffered HTF protected-level stop is non-positive.",
      STOP_NOT_BEYOND_ENTRY: direction === "LONG"
        ? "Invalid LONG execution stop: buffered SL is not below the proximal LTF entry."
        : "Invalid SHORT execution stop: buffered SL is not above the proximal LTF entry.",
    };
    reasons.push(stopFailureReasons[executionRisk.stopFailure]);
  }
  if (stopLoss != null && !(rr >= MIN_INSTITUTIONAL_RR)) reasons.push(`External-liquidity target offers less than ${MIN_INSTITUTIONAL_RR.toFixed(1)}R.`);
  const validStructure = true;
  return {
    validStructure,
    protectedLevel: protectedPivot.price,
    protectedIndex: protectedPivot.index,
    protectedTs: htf[protectedPivot.index].ts,
    protectedSweptLevel: protectedSweptLevel ?? null,
    protectedSweepIndex: protectedPivot.index,
    externalLiquidity: selectedExternal.price,
    externalIndex: selectedExternal.index,
    externalTs: htf[selectedExternal.index].ts,
    equilibrium, premiumDiscount: authoritativePd, obHigh, obLow, obTs: ob.ts, idmLevel, idmSwept: idmSweepConfirmed, obTapped,
    ltfConfirmed, ltfConfirmation,
    ltfChochType: executionOb ? (chochConfirmation?.type ?? null) : null,
    executionObHigh: executionOb?.obHigh ?? null,
    executionObLow: executionOb?.obLow ?? null,
    executionObTs: executionOb?.obTs ?? null,
    executionFvgHigh: executionOb?.fvgHigh ?? null,
    executionFvgLow: executionOb?.fvgLow ?? null,
    executionFvgTs: executionOb?.fvgTs ?? null,
    executionEntry,
    activeEntry,
    activeStopLoss,
    riskSource,
    executionSweepExtreme,
    rr, tp1, tp2, stopLoss,
    authorized: reasons.length === 0, reasons,
  };
}
