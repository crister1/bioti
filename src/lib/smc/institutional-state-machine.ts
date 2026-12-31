import type { Candle, Direction, Timeframe } from "./types";
import { timeframeDurationMs } from "./matrix";
import { evaluateScob, idmSwept, pipSize } from "./institutional";
import { findBestInducementForPOI } from "./idm";

export interface InstitutionalEngineResult {
  validStructure: boolean;
  protectedLevel: number | null;
  externalLiquidity: number | null;
  equilibrium: number | null;
  premiumDiscount: "DISCOUNT" | "PREMIUM" | "EQUILIBRIUM" | "UNAVAILABLE";
  obHigh: number | null;
  obLow: number | null;
  obTs: number | null;
  idmLevel: number | null;
  idmSwept: boolean;
  obTapped: boolean;
  ltfConfirmed: boolean;
  ltfConfirmation: "CHOCH" | "SCOB" | null;
  scobEntry: number | null;
  scobAnchor: number | null;
  scobCandle1Ts: number | null;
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
 * Place the stop beyond BOTH the protected liquidity extreme and the primary
 * order-block boundary. Returns null when the resulting stop is on the wrong
 * side of entry or any required price is invalid.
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

export function deriveProtectedStopLoss(
  direction: Direction,
  entry: number,
  protectedLevel: number,
  obHigh: number,
  obLow: number,
  buffer: number,
): number | null {
  if (![entry, protectedLevel, obHigh, obLow, buffer].every(Number.isFinite) ||
      entry <= 0 || protectedLevel <= 0 || obLow <= 0 || obHigh <= obLow || buffer < 0) return null;
  const anchor = direction === "LONG"
    ? Math.min(protectedLevel, obLow)
    : Math.max(protectedLevel, obHigh);
  const stop = direction === "LONG" ? anchor - buffer : anchor + buffer;
  if (!Number.isFinite(stop) || stop <= 0) return null;
  return direction === "LONG"
    ? stop < entry ? stop : null
    : stop > entry ? stop : null;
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
  suffixMinLow: number[],
  suffixMaxHigh: number[],
): number {
  // A 2-right pivot is only confirmed after candidateIndex + 2 closes.
  // The first candle that can confirm BOS without same-bar ordering ambiguity is +3.
  for (let j = candidateIndex + 3; j < candles.length; j++) {
    const candle = candles[j];
    // Protected-origin integrity is wick-based, matching validateProtectedLevels.
    // BOS itself remains a directional body-close event.
    const originViolated = direction === "LONG"
      ? candle.low < protectedPrice
      : candle.high > protectedPrice;
    if (originViolated) return -1;
    const close = candle.close;
    const closedBreak = direction === "LONG" ? close > breakPrice : close < breakPrice;
    if (!closedBreak) continue;
    const laterInvalidated = direction === "LONG"
      ? suffixMinLow[j + 1] < protectedPrice
      : suffixMaxHigh[j + 1] > protectedPrice;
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
        c.high > candles[i + 1].high && c.high > candles[i + 2].high) {
      out.push({ index: i, price: c.high, side: "HIGH" });
    }
    if (c.low < candles[i - 1].low && c.low < candles[i - 2].low &&
        c.low < candles[i + 1].low && c.low < candles[i + 2].low) {
      out.push({ index: i, price: c.low, side: "LOW" });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

function lastIndex<T>(items: T[], predicate: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i--) if (predicate(items[i])) return i;
  return -1;
}

/**
 * External dealing-range liquidity is the farthest confirmed opposing swing
 * beyond the protected level, not simply the most recently formed swing.
 */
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
    // A liquidity level already raided after its pivot formed is no longer a
    // valid forward target at this evaluation cutoff.
    const alreadySwept = direction === "LONG"
      ? suffixMaxHigh[pivot.index + 1] > pivot.price
      : suffixMinLow[pivot.index + 1] < pivot.price;
    if (alreadySwept) continue;
    if (!selected || (direction === "LONG"
      ? pivot.price > selected.price
      : pivot.price < selected.price)) selected = pivot;
  }
  return selected;
}


export type InstitutionalLtfConfirmation = "CHOCH" | "SCOB";

/**
 * Strict four-stage CHoCH. All swing points are 2-left/2-right confirmed,
 * and each pivot is only usable after its two right-hand candles have closed.
 * LONG: LL -> LH -> body close below LL -> bullish body close above LH.
 * SHORT: HH -> HL -> body close above HH -> bearish body close below HL.
 */
export function hasStrictFourStageChoch(
  candles: Candle[], tapIndex: number, direction: Direction,
): boolean {
  if (!Number.isInteger(tapIndex) || tapIndex < 0 || tapIndex >= candles.length - 1) return false;
  const pivots = confirmedPivots(candles).filter(p => p.index > tapIndex);
  const lows = pivots.filter(p => p.side === "LOW");
  const highs = pivots.filter(p => p.side === "HIGH");

  if (direction === "LONG") {
    for (let a = 1; a < lows.length; a++) {
      const ll = lows[a];
      const priorLow = [...lows.slice(0, a)].reverse().find(p => p.index + 2 < ll.index);
      if (!priorLow || !(ll.price < priorLow.price)) continue;
      const priorHigh = [...highs].filter(p => p.index < ll.index && p.index + 2 < ll.index).at(-1);
      if (!priorHigh) continue;
      const lh = highs.find(p => p.index > ll.index && p.index + 2 < candles.length && p.price < priorHigh.price);
      if (!lh) continue;
      const breakdown = candles.findIndex((c, i) => i > lh.index + 2 && c.close < ll.price && c.close < c.open);
      if (breakdown < 0) continue;
      const reversal = candles.findIndex((c, i) => i > breakdown && c.close > lh.price && c.close > c.open);
      if (reversal < 0) continue;
      // Invalidate only on a later, confirmed bearish structure break. A pivot
      // is usable at candle i only after its two right-hand candles have closed.
      const invalidated = candles.some((c, i) => {
        if (i <= reversal || c.close >= c.open) return false;
        const latestProtectedLow = lows.filter(p => p.index > reversal && p.index + 2 < i).at(-1);
        return !!latestProtectedLow && c.close < latestProtectedLow.price;
      });
      if (!invalidated) return true;
    }
    return false;
  }

  for (let a = 1; a < highs.length; a++) {
    const hh = highs[a];
    const priorHigh = [...highs.slice(0, a)].reverse().find(p => p.index + 2 < hh.index);
    if (!priorHigh || !(hh.price > priorHigh.price)) continue;
    const priorLow = [...lows].filter(p => p.index < hh.index && p.index + 2 < hh.index).at(-1);
    if (!priorLow) continue;
    const hl = lows.find(p => p.index > hh.index && p.index + 2 < candles.length && p.price > priorLow.price);
    if (!hl) continue;
    const breakout = candles.findIndex((c, i) => i > hl.index + 2 && c.close > hh.price && c.close > c.open);
    if (breakout < 0) continue;
    const reversal = candles.findIndex((c, i) => i > breakout && c.close < hl.price && c.close < c.open);
    if (reversal < 0) continue;
    const invalidated = candles.some((c, i) => {
      if (i <= reversal || c.close <= c.open) return false;
      const latestProtectedHigh = highs.filter(p => p.index > reversal && p.index + 2 < i).at(-1);
      return !!latestProtectedHigh && c.close > latestProtectedHigh.price;
    });
    if (!invalidated) return true;
  }
  return false;
}

/** Only a confirmed directional CHoCH or SCOB formed strictly after the POI tap qualifies. */
export function detectPostTapLtfConfirmation(
  candles: Candle[], tapIndex: number, direction: Direction, strictMode = false,
): InstitutionalLtfConfirmation | null {
  if (!Number.isInteger(tapIndex) || tapIndex < 0 || tapIndex >= candles.length - 1) return null;
  if (strictMode ? hasStrictFourStageChoch(candles, tapIndex, direction) : (() => {
    const opposite = direction === "LONG" ? "HIGH" : "LOW";
    const pivots = confirmedPivots(candles).filter(p => p.side === opposite && p.index > tapIndex);
    for (let i = tapIndex + 1; i < candles.length; i++) {
      const ref = pivots.filter(p => p.index + 2 < i).at(-1);
      if (ref && (direction === "LONG"
        ? candles[i].close > ref.price && candles[i].close > candles[i].open
        : candles[i].close < ref.price && candles[i].close < candles[i].open)) return true;
    }
    return false;
  })()) return "CHOCH";
  // PRE_ENTRY is an unfilled candidate, never execution authorization.
  // Only a completed three-candle sequence whose Candle 3 mitigates Candle 1 qualifies.
  for (let i = tapIndex + 3; i < candles.length; i++) {
    const scob = evaluateScob(candles.slice(i - 2, i + 1), direction);
    if (scob.phase === "TRIGGERED") return "SCOB";
  }
  return null;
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
    validStructure: false, protectedLevel: null, externalLiquidity: null, equilibrium: null,
    premiumDiscount: "UNAVAILABLE", obHigh: null, obLow: null, obTs: null, idmLevel: null,
    idmSwept: false, obTapped: false, ltfConfirmed: false, ltfConfirmation: null,
    scobEntry: null, scobAnchor: null, scobCandle1Ts: null, rr: 0,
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

  const sweepTolerance = 0.1 * pipSize(htf[htf.length - 1].close);
  for (const candidate of [...sweeps].reverse()) {
    let previousPool: Pivot | undefined;
    for (const p of sweeps) {
      // A prior pivot is an eligible pool once it formed before the candidate;
      // both pivots are confirmed by the time the candidate's +2 right bars close.
      if (p.index >= candidate.index) continue;
      const sweptByCandidate = direction === "LONG"
        ? candidate.price <= p.price - sweepTolerance
        : candidate.price >= p.price + sweepTolerance;
      if (!sweptByCandidate) continue;
      // The reference pool must still be unswept immediately before this raid.
      const sweptEarlier = htf.slice(p.index + 1, candidate.index).some(c =>
        direction === "LONG" ? c.low <= p.price - sweepTolerance : c.high >= p.price + sweepTolerance);
      if (sweptEarlier) continue;
      // Match validateProtectedLevels: close back inside within the three-bar rejection window.
      const rejectionEnd = Math.min(htf.length, candidate.index + 4);
      const rejected = htf.slice(candidate.index, rejectionEnd).some(c =>
        direction === "LONG" ? c.close > p.price : c.close < p.price);
      if (!rejected) continue;
      // The canonical validator prioritizes the most extreme still-unswept pool.
      if (!previousPool || (direction === "LONG"
        ? p.price < previousPool.price
        : p.price > previousPool.price)) previousPool = p;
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
      suffixMinLow, suffixMaxHigh,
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
    // Rule 6 invalidates on a close beyond the 50% body midpoint, matching pois.ts.
    const obMid = (candidateOb.open + candidateOb.close) / 2;
    const candidateObInvalidated = direction === "LONG"
      ? suffixMinClose[candidateObIndex + 1] < obMid
      : suffixMaxClose[candidateObIndex + 1] > obMid;
    if (candidateObInvalidated) {
      candidateFailure ??= "The primary order block was invalidated by a candle-body close.";
      continue;
    }

    protectedPivot = candidate;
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

  const equilibrium = protectedPivot.price + 0.5 * (selectedExternal.price - protectedPivot.price);
  // Classify the proposed execution price, not the latest market close. The pipeline
  // reports current-price PD separately; authorization must match the actual entry.
  const entry = Number.isFinite(entryHint) && (entryHint as number) > 0 ? entryHint! : (direction === "LONG" ? obHigh : obLow);
  const price = entry;
  const pd = direction === "LONG"
    ? price < equilibrium ? "DISCOUNT" : price > equilibrium ? "PREMIUM" : "EQUILIBRIUM"
    : price > equilibrium ? "PREMIUM" : price < equilibrium ? "DISCOUNT" : "EQUILIBRIUM";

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
  let tapIndex = -1;
  let sweepIndex = -1;
  if (idmLevel != null) {
    const sweepPip = pipSize(ltf[ltf.length - 1]?.close ?? idmLevel);
    for (let i = 0; i < ltf.length; i++) {
      if (ltf[i].ts < idmAvailableTs) continue;
      const wickExtreme = direction === "LONG" ? ltf[i].low : ltf[i].high;
      if (sweepIndex < 0) {
        if (idmSwept(idmLevel, wickExtreme, direction, sweepPip)) sweepIndex = i;
        // Earlier taps and the sweep candle itself cannot activate the primary POI.
        continue;
      }
      if (i > sweepIndex && ltf[i].high >= obLow && ltf[i].low <= obHigh) {
        tapIndex = i;
        break;
      }
    }
  }
  const idmSweepConfirmed = sweepIndex >= 0;
  const obTapped = tapIndex >= 0 && idmSweepConfirmed && sweepIndex < tapIndex;

  // Only a post-tap, closed-candle CHoCH or SCOB can confirm the setup.
  const ltfConfirmation = obTapped ? detectPostTapLtfConfirmation(ltf, tapIndex, direction, mode === "strict") : null;
  const ltfConfirmed = ltfConfirmation != null;
  const confirmedScob = ltfConfirmation === "SCOB"
    ? (() => {
        for (let i = tapIndex + 3; i < ltf.length; i++) {
          const candidate = evaluateScob(ltf.slice(i - 2, i + 1), direction);
          if (candidate.phase === "TRIGGERED") return candidate;
        }
        return null;
      })()
    : null;

  const bufferPercent = deriveAdaptiveInstitutionalBufferPercent(htf);
  const buffer = protectedPivot.price * bufferPercent;
  const stopLoss = deriveProtectedStopLoss(direction, entry, protectedPivot.price, obHigh, obLow, buffer);
  const tp2 = selectedExternal.price;
  const tp1 = entry + (tp2 - entry) * 0.5;
  const risk = stopLoss != null ? Math.abs(entry - stopLoss) : 0;
  const rr = risk > 0 ? Math.abs(tp2 - entry) / risk : 0;
  const reasons: string[] = [];
  if (pd !== (direction === "LONG" ? "DISCOUNT" : "PREMIUM")) reasons.push("Entry is not in the required premium/discount array.");
  if (!idmSweepConfirmed) reasons.push("The inducement level has not been swept before the OB tap.");
  if (!obTapped) reasons.push("The OB has not been tapped after the IDM sweep.");
  if (!ltfConfirmed) reasons.push("No post-tap LTF CHoCH or Single Candle Order Block (SCOB) confirmation.");
  if (stopLoss == null) reasons.push(direction === "LONG"
    ? "Invalid LONG stop: SL must be below both the primary OB low and swept protected liquidity."
    : "Invalid SHORT stop: SL must be above both the primary OB high and swept protected liquidity.");
  if (!(rr >= 2)) reasons.push("External-liquidity target offers less than 2.0R.");
  const validStructure = true;
  return {
    validStructure, protectedLevel: protectedPivot.price, externalLiquidity: selectedExternal.price,
    equilibrium, premiumDiscount: pd, obHigh, obLow, obTs: ob.ts, idmLevel, idmSwept: idmSweepConfirmed, obTapped,
    ltfConfirmed, ltfConfirmation,
    scobEntry: confirmedScob?.entry ?? null,
    scobAnchor: confirmedScob?.anchor ?? null,
    scobCandle1Ts: confirmedScob?.candle1?.ts ?? null,
    rr, tp1, tp2, stopLoss,
    authorized: reasons.length === 0, reasons,
  };
}
