import type { AnalysisResult, Candle, Direction, Mode, POI, TimeframeMatrix, ChecklistRule, OrderBlock, FairValueGap, LiquidityPool } from "./types";
import { atr } from "./atr";
import { buildLiquidityPools, distancePct, findSwings, unsweptHtfPoolsBeyondSL } from "./liquidity";
import { detectCHoCH, detectLatestCHoCH } from "./choch";
import { buildPOI } from "./pois";
import { fibLevel, fibZone, validFibEntry } from "./fib";
import { runPDArrayEngine, type PDEngineResult } from "./pdArrayEngine";
import { resolveMatrixPD } from "./pdMatrixResolver";
import { scoreConfluence, hasHorizontalSR, hasPostTapCRTRecovery, hasStructuralBreakoutRetest, isVolumeBackedSupplyDemandWick } from "./confluence";
import { calculateRR } from "./rr";
import { buildTimeframeViews } from "./matrix";
import { resolveBias, structuralBias, type BiasResult } from "./bias";
import { detectLiquiditySweep } from "./sweep";
import { applyTwoTierBtcConfluence, buildBTCMacroState, type HierarchyType } from "./twoTierBtcConfluence";
import type { BTCCandles } from "./btc-context";
import {
  evaluateScob, evaluateSetup1, evaluateSetup2, lastPoiTapCandle, estimatedSpread, isStopBeyondProtectedLevel, latestZone, latestZoneBefore, pushedThrough, riskBuffer,
  setup2ConfirmationFollowsRaid, setup2PoiWasInvalidated, type POITrack, type ProtectedLevels, type StructuralLevel, type SetupModel, type SetupState,
} from "./institutional";
import { detectInstitutionalOBs } from "./institutional-zones";
import { detectStructuralPOICandidates, type StructuralPOICandidate } from "./pois";
import { validateExternalProtectedLevels } from "./external-liquidity";
import { calculateDealingRange, DealingRangeUnavailableError, resolveContinuationReentryDealingRangeBounds, resolveDealingRangeBounds, resolveObservedDealingRangeBounds, validateInducementBridge } from "./institutional-dealing-range";
import { evaluateLTFExecution } from "./institutional-execution";
import { idmTrackingTimeframes } from "./matrix";
import type { SMCZone } from "./zones";
import { classifySetupQuality } from "./setup-quality";
import { classifyMarketRegime } from "./market-regime";
import { passesMtfAlignment } from "./mtf-alignment";
import { processInstitutionalSMCAnalysis } from "./institutional-analysis-v2";
import type { InstitutionalSMCResult } from "./institutional-engine-v2";

export function detectKillzone(ts: number): AnalysisResult["killzone"] {
  const d = new Date(ts);
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (mins >= 7 * 60 && mins < 10 * 60) return { name: "LONDON", active: true };
  if (mins >= 12 * 60 && mins < 15 * 60) return { name: "NEW YORK", active: true };
  return { name: "OFF", active: false };
}

/** Select the nearest valid opposing liquidity objective without reaching through it. */
export function nearestDirectionalTarget(
  candidates: number[],
  entry: number,
  direction: Direction,
  minimumDistance = 0,
): number | null {
  const valid = candidates.filter((price) =>
    Number.isFinite(price) && price > 0 &&
    (direction === "LONG" ? price >= entry + minimumDistance : price <= entry - minimumDistance),
  );
  if (!valid.length) return null;
  return direction === "LONG" ? Math.min(...valid) : Math.max(...valid);
}

/**
 * TP2 is the confirmed swing that started the pullback into the selected OB:
 * LONG -> last confirmed HH after bullish displacement and before first OB tap;
 * SHORT -> last confirmed LL after bearish displacement and before first OB tap.
 * The OB's own native HTF history is used; external dealing-range extremes are
 * deliberately excluded from this target calculation.
 */
export function pullbackOriginTarget(
  candles: Candle[],
  ob: OrderBlock,
  direction: Direction,
): { price: number; ts: number } | null {
  if (candles.length < 5 || !(ob.high > ob.low) || !Number.isFinite(ob.ts)) return null;
  const obIndex = candles.findIndex((c) => c.ts === ob.ts);
  if (obIndex < 0) return null;
  const obModels = detectInstitutionalOBs(candles, direction);
  const model = obModels.find((candidate) => candidate.candle.ts === ob.ts);
  const displacementIndex = model?.bosCandleIndex ?? obIndex;
  const tapIndex = candles.findIndex((c, i) =>
    i > displacementIndex && c.low <= ob.high && c.high >= ob.low);
  if (tapIndex < 0) return null;

  const { highs, lows } = findSwings(candles);
  const pivots = direction === "LONG" ? highs : lows;
  const eligible = pivots.filter((index) =>
    index > displacementIndex && index + 2 < tapIndex);
  if (!eligible.length) return null;
  const pivotIndex = eligible[eligible.length - 1];
  const price = direction === "LONG" ? candles[pivotIndex].high : candles[pivotIndex].low;
  return Number.isFinite(price) && price > 0
    ? { price, ts: candles[pivotIndex].ts }
    : null;
}

/** Prefer the nearest unswept opposing liquidity pool; only use structural levels when no pool exists. */
export function selectDirectionalTp2(
  pools: LiquidityPool[],
  structuralCandidates: Array<{ price: number; source: "DEALING_RANGE" | "STRUCTURAL_SWING" }>,
  entry: number,
  direction: Direction,
): { price: number; source: "UNSWEPT_LIQUIDITY" | "DEALING_RANGE" | "STRUCTURAL_SWING"; liquidityTs?: number } | null {
  if (!(entry > 0) || !Number.isFinite(entry)) return null;
  const targetSide = direction === "LONG" ? "BSL" : "SSL";
  const isBeyondEntry = (price: number) => direction === "LONG" ? price > entry : price < entry;

  // TP2 is the external dealing-range objective when that boundary is valid
  // and lies beyond entry. Internal equal highs/lows remain useful liquidity
  // diagnostics, but must not pull the runner target back inside the external
  // range. If no valid external boundary exists, fall back to unswept pools.
  const externalTarget = structuralCandidates
    .filter((candidate) => candidate.source === "DEALING_RANGE" &&
      Number.isFinite(candidate.price) && candidate.price > 0 && isBeyondEntry(candidate.price))
    .sort((a, b) => direction === "LONG" ? a.price - b.price : b.price - a.price)[0];
  if (externalTarget) return { price: externalTarget.price, source: "DEALING_RANGE" };

  const liquidity = pools
    .filter((pool) => pool.side === targetSide && !pool.swept && Number.isFinite(pool.price) && pool.price > 0 && isBeyondEntry(pool.price))
    .sort((a, b) => direction === "LONG" ? a.price - b.price : b.price - a.price);
  if (liquidity.length) {
    return { price: liquidity[0].price, source: "UNSWEPT_LIQUIDITY", liquidityTs: liquidity[0].ts };
  }
  const structural = structuralCandidates
    .filter((candidate) => Number.isFinite(candidate.price) && candidate.price > 0 && isBeyondEntry(candidate.price))
    .sort((a, b) => direction === "LONG" ? a.price - b.price : b.price - a.price);
  return structural.length ? { price: structural[0].price, source: structural[0].source } : null;
}

/** TP2 is the far external boundary: HIGH for LONG, LOW for SHORT. */
export function externalDealingRangeTp2(
  range: { high: number; low: number },
  entry: number,
  direction: Direction,
): number | null {
  const target = direction === "LONG" ? range.high : range.low;
  if (!Number.isFinite(target) || target <= 0 || !Number.isFinite(entry) ||
      (direction === "LONG" ? target <= entry : target >= entry)) return null;
  return target;
}

/**
 * Select the nearest opposing internal FVG midpoint between entry and TP2.
 * Only completed three-candle imbalances are considered.
 */
export function opposingInternalFvgTarget(candles: Candle[], entry: number, tp2: number, direction: Direction): number | null {
  const candidates: number[] = [];
  for (let i = 2; i < candles.length; i++) {
    const older = candles[i - 2], newer = candles[i];
    const midpoint = direction === "LONG"
      ? (newer.high < older.low ? (newer.high + older.low) / 2 : NaN)
      : (newer.low > older.high ? (older.high + newer.low) / 2 : NaN);
    if (Number.isFinite(midpoint) &&
        (direction === "LONG" ? midpoint > entry && midpoint < tp2 : midpoint < entry && midpoint > tp2)) candidates.push(midpoint);
  }
  if (!candidates.length) return null;
  return direction === "LONG" ? Math.min(...candidates) : Math.max(...candidates);
}

/** Nearest confirmed opposing swing high/low used as the TP2 magnet. */
function majorSwingTarget(candles: Candle[], entry: number, direction: Direction): number | null {
  const window = candles.slice(-Math.min(candles.length, 200));
  const { highs, lows } = findSwings(window);
  const lastClose = candles[candles.length - 1]?.close ?? entry;
  const boundary = direction === "LONG" ? Math.max(entry, lastClose) : Math.min(entry, lastClose);
  const candidates = direction === "LONG"
    ? highs.map((i) => window[i].high).filter((price) => price > boundary)
    : lows.map((i) => window[i].low).filter((price) => price < boundary);
  return direction === "LONG" ? (candidates.length ? Math.min(...candidates) : null)
    : (candidates.length ? Math.max(...candidates) : null);
}

/**
 * Did price actually WORK the POI?
 *
 * A POI tap is a wick interaction, not a closing price. Requiring the latest close to sit
 * inside an HTF order block is effectively never true (the HTF zone is only touched for a
 * handful of LTF candles), which silently killed every CHoCH confirmation. We therefore
 * test whether ANY candle in the confirmation window traded through the zone.
 */
function tappedPOIIndex(candles: Candle[], poi: POI, tolerance: number, fromIndex: number): number {
  if (poi.ob.high <= 0 && poi.ob.low <= 0) return -1;
  const lo = poi.ob.low - tolerance;
  const hi = poi.ob.high + tolerance;
  const start = Math.max(0, Math.min(fromIndex, candles.length - 1));
  let latestTap = -1;
  for (let i = start; i < candles.length; i++) {
    const c = candles[i];
    if (c.high >= lo && c.low <= hi) latestTap = i;
  }
  return latestTap;
}

function tappedPOI(candles: Candle[], poi: POI, tolerance: number, fromIndex: number): boolean {
  return tappedPOIIndex(candles, poi, tolerance, fromIndex) >= 0;
}

export interface ProcessInput {
  symbol: string;
  matrix: TimeframeMatrix;
  mode: Mode;
  ltfCandles: Candle[];
  /** Native MTF candles from the data provider. Falls back to aggregation when absent. */
  mtfCandles?: Candle[];
  /** Native HTF candles from the data provider. Falls back to aggregation when absent. */
  htfCandles?: Candle[];
  volumeMultiplier?: number;
  /** MTF agreement is optional; false/omitted preserves directional structure without requiring MTF confirmation. */
  requireMtfAlignment?: boolean;
  /** Legacy compatibility flag. POI distance no longer rejects setups. */
  requirePoiReach?: boolean;
  /** BTC candles (micro=LTF, inter=MTF, macro=HTF of this matrix), CLOSED up to the same cutoff. Altcoins only. */
  btc?: BTCCandles;
  /** Still-forming LTF bar (Candle 4 live ticks for the 4-Candle SCOB). Never used for structure. */
  formingCandle?: Candle;
  /** Asset class — drives the estimated bid/ask spread buffer. */
  assetType?: string;
  /** Shared only within a backtest run; memoizes closed MTF/HTF structure calculations. */
  structureCache?: PipelineStructureCache | undefined;
  /** Optional aggregate profiler; populated only by explicit backtest diagnostics. */
  profile?: Record<string, number>;
}

export interface PipelineStructuralSnapshot {
  bias: BiasResult;
  extremePois: Record<Direction, POI>;
  extremeOrigin: "HTF";
  structuralCandidates: Record<Direction, StructuralPOICandidate[]>;
  extLevels: ProtectedLevels;
}

const MAX_PIPELINE_CACHE_ENTRIES = 256;

export interface PipelineStructureCache {
  structures: Map<string, PipelineStructuralSnapshot>;
  pdArrays: Map<string, PDEngineResult | null>;
  /** Reusable confirmed HTF institutional structure, keyed by matrix and closed HTF tail. */
  institutionalStructures?: Map<string, InstitutionalSMCResult>;
  /** Cache capacity can be raised for one bounded multi-pass backtest snapshot. */
  maxEntries?: number;
}

export function createPipelineStructureCache(maxEntries = MAX_PIPELINE_CACHE_ENTRIES): PipelineStructureCache {
  return { structures: new Map(), pdArrays: new Map(), institutionalStructures: new Map(), maxEntries: Math.max(MAX_PIPELINE_CACHE_ENTRIES, Math.floor(maxEntries)) };
}

function setBounded<K, V>(cache: Map<K, V>, key: K, value: V, maxEntries = MAX_PIPELINE_CACHE_ENTRIES): void {
  cache.set(key, value);
  if (cache.size > maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

/** POI distance is diagnostic only; it must never reject an otherwise valid setup. */
export function isPoiInReach(_entry: number, _price: number, _atr14: number, _requirePoiReach = true): boolean {
  return true;
}

export function passesLoadingZoneGate(
  setupReady: boolean,
  tapped: boolean,
  poiInReach: boolean,
  requirePoiReach = true,
): boolean {
  // Distance from the POI is not an eligibility rule. Keep setup readiness and
  // the existing tap/reach interface for callers, but never reject on ATR distance.
  return setupReady && (tapped || poiInReach || !requirePoiReach);
}

export function isPremiumDiscountAligned(
  direction: Direction,
  fibValid: boolean,
  marketZone?: ReturnType<typeof fibZone>,
): boolean {
  if (!fibValid) return false;
  if (!marketZone) return fibValid;
  // Rule 5: Cannot buy if live market is in PREMIUM, cannot sell if live market is in DISCOUNT
  return direction === "LONG" ? marketZone !== "PREMIUM" : marketZone !== "DISCOUNT";
}

export interface LtfEntryLevelsInput {
  trigger: "CHOCH" | "SCOB" | "NONE";
  poi: POI;
  zone: SMCZone | null;
  scobEntry?: number | undefined;
  chochPreRaidLevel?: number | undefined;
  ltfExecEntry?: number | undefined;
  lastClose: number;
}

export function resolveLtfEntryLevels(input: LtfEntryLevelsInput): { conservative: number; aggressive: number } {
  // Entry B rests on the OB edge nearest the protective stop:
  // LONG stops sit below demand (use OB low); SHORT stops sit above supply (use OB high).
  const obBoundary = input.poi.ob.direction === "LONG" ? input.poi.ob.low : input.poi.ob.high;
  
  if (input.trigger === "SCOB") {
    // 4-Candle SCOB: Entry anchored to Candle 2 boundary
    const entry = input.scobEntry ?? obBoundary;
    return { conservative: entry, aggressive: entry };
  }
  
        if (input.trigger === "CHOCH") {
    // Institutional FVG Consequent Encroachment / Breaker retest limit entry
    if (input.ltfExecEntry != null && Number.isFinite(input.ltfExecEntry) && input.ltfExecEntry > 0) {
      return {
        conservative: input.ltfExecEntry,
        aggressive: input.ltfExecEntry,
      };
    }
    // LTF CHoCH: Anchor entry to LTF displacement zone / FVG formed during CHoCH
    if (input.zone) {
      const fvgMid = (input.zone.fvg.high + input.zone.fvg.low) / 2;
      return {
        conservative: input.zone.mid,
        aggressive: fvgMid,
      };
    }
    // Fall back to broken pivot flip line (retest entry) before distant HTF POI
    if (input.chochPreRaidLevel != null && Number.isFinite(input.chochPreRaidLevel)) {
      return {
        conservative: input.chochPreRaidLevel,
        aggressive: (input.chochPreRaidLevel + input.lastClose) / 2,
      };
    }
    return {
      conservative: obBoundary,
      aggressive: input.poi.fvg?.mid ?? input.poi.ob.mid,
    };
    }
  
  // Pending / Tracking: fall back to POI boundaries
  return {
    conservative: obBoundary,
    aggressive: input.poi.fvg?.mid ?? input.poi.ob.mid,
  };
}

function profileStage<T>(input: ProcessInput, name: string, run: () => T): T {
  if (!input.profile) return run();
  const started = performance.now();
  try { return run(); }
  finally { input.profile[name] = (input.profile[name] ?? 0) + performance.now() - started; }
}

export function processSMCStream(input: ProcessInput): AnalysisResult {
  // All live analysis, scanner and backtest callers now share the replacement
  // institutional engine. The legacy pipeline is not consulted for decisions.
  return profileStage(input, "institutionalSMC", () => processInstitutionalSMCAnalysis(input));
}

