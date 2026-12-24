import type { AnalysisResult, Candle, Direction, Mode, POI, TimeframeMatrix, ChecklistRule, OrderBlock, FairValueGap, LiquidityPool } from "./types";
import { atr } from "./atr";
import { buildLiquidityPools, distancePct, findSwings, unsweptHtfPoolsBeyondSL } from "./liquidity";
import { detectCHoCH, detectLatestCHoCH } from "./choch";
import { buildPOI } from "./pois";
import { fibLevel, fibZone, validFibEntry } from "./fib";
import { runPDArrayEngine, type PDEngineResult } from "./pdArrayEngine";
import { resolveMatrixPD } from "./pdMatrixResolver";
import { scoreConfluence, hasHorizontalSR, hasPostTapCRTRecovery } from "./confluence";
import { calculateRR } from "./rr";
import { buildTimeframeViews, TF_MINUTES } from "./matrix";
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

  const { highs, lows } = findSwings(candles);
  const opposingPivots = direction === "LONG" ? highs : lows;
  // The BOS reference must already have been a confirmed swing when the OB formed.
  const priorPivots = opposingPivots.filter((index) => index + 3 <= obIndex);
  const priorPivot = priorPivots.at(-1);
  let displacementIndex = obIndex;
  if (priorPivot != null) {
    const bosLevel = direction === "LONG" ? candles[priorPivot].high : candles[priorPivot].low;
    // Match the institutional OB confirmation: directional body close beyond the
    // prior swing, followed by a second close that holds beyond that same level.
    for (let i = obIndex + 1; i + 1 < candles.length; i++) {
      const first = candles[i];
      const followThrough = candles[i + 1].close;
      const confirmedBos = direction === "LONG"
        ? first.close > first.open && first.close > bosLevel && followThrough > bosLevel
        : first.close < first.open && first.close < bosLevel && followThrough < bosLevel;
      if (confirmedBos) {
        displacementIndex = i;
        break;
      }
    }
  }

  // The first post-displacement OB interaction fixes the pullback window.
  const tapIndex = candles.findIndex((c, i) =>
    i > displacementIndex && c.low <= ob.high && c.high >= ob.low);
  if (tapIndex < 0) return null;

  const eligible: number[] = [];
  for (let i = 1; i < opposingPivots.length; i++) {
    const index = opposingPivots[i];
    if (index <= displacementIndex || index + 2 >= tapIndex) continue;
    const previousIndex = opposingPivots[i - 1];
    const isProtectedPullbackOrigin = direction === "LONG"
      ? candles[index].high > candles[previousIndex].high
      : candles[index].low < candles[previousIndex].low;
    if (isProtectedPullbackOrigin) eligible.push(index);
  }
  if (!eligible.length) return null;
  const pivotIndex = eligible[eligible.length - 1];
  const price = direction === "LONG" ? candles[pivotIndex].high : candles[pivotIndex].low;
  return Number.isFinite(price) && price > 0
    ? { price, ts: candles[pivotIndex].ts }
    : null;
}

/**
 * Select the nearest opposing internal FVG boundary for TP1.
 *
 * Candles must be chronological and closed. LONG positions target the near
 * edge of a bearish FVG; SHORT positions target the near edge of a bullish
 * FVG. A candidate must sit strictly between entry and the structural TP2.
 */
export function opposingInternalFvgTarget(
  candles: Candle[],
  entry: number,
  tp2: number,
  direction: Direction,
): number | null {
  if (!Number.isFinite(entry) || !Number.isFinite(tp2) ||
      (direction === "LONG" ? tp2 <= entry : tp2 >= entry)) return null;

  let nearest: number | null = null;
  for (let i = 2; i < candles.length; i++) {
    const first = candles[i - 2];
    const third = candles[i];
    const candidate = direction === "LONG"
      ? (third.high < first.low ? third.high : NaN)
      : (third.low > first.high ? first.high : NaN);
    const valid = Number.isFinite(candidate) &&
      (direction === "LONG"
        ? candidate > entry && candidate < tp2
        : candidate < entry && candidate > tp2);
    if (!valid) continue;
    if (nearest == null || (direction === "LONG" ? candidate < nearest : candidate > nearest)) {
      nearest = candidate;
    }
  }
  return nearest;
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

/** Nearest LTF swing level with at least two separate wick-test/rejection events. */
function nearestRespectedLtfSr(candles: Candle[], entry: number, direction: Direction, tolerance: number): { price: number; touches: number } | null {
  if (candles.length < 8 || !(tolerance > 0) || !Number.isFinite(tolerance)) return null;
  const windowStart = Math.max(0, candles.length - 100);
  const window = candles.slice(windowStart);
  const swings = findSwings(window);
  const indices = direction === "LONG" ? swings.lows : swings.highs;
  const candidates = indices
    .map((index) => ({ index, price: direction === "LONG" ? window[index].low : window[index].high }))
    .filter(({ price }) => Number.isFinite(price) && price > 0 &&
      (direction === "LONG" ? price < entry : price > entry));
  const qualified: Array<{ price: number; touches: number; distance: number }> = [];
  for (const candidate of candidates) {
    let touches = 0;
    let inTouchEpisode = false;
    for (let i = candidate.index + 1; i < window.length; i++) {
      const candle = window[i];
      const intersects = candle.low <= candidate.price + tolerance && candle.high >= candidate.price - tolerance;
      const rejected = direction === "LONG" ? candle.close > candidate.price : candle.close < candidate.price;
      if (!intersects) {
        inTouchEpisode = false;
        continue;
      }
      if (!inTouchEpisode && rejected) touches++;
      inTouchEpisode = true;
    }
    if (touches >= 2) qualified.push({ ...candidate, touches, distance: Math.abs(entry - candidate.price) });
  }
  qualified.sort((a, b) => a.distance - b.distance);
  return qualified.length ? { price: qualified[0].price, touches: qualified[0].touches } : null;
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
  /** Cache capacity can be raised for one bounded multi-pass backtest snapshot. */
  maxEntries?: number;
}

export function createPipelineStructureCache(maxEntries = MAX_PIPELINE_CACHE_ENTRIES): PipelineStructureCache {
  return { structures: new Map(), pdArrays: new Map(), maxEntries: Math.max(MAX_PIPELINE_CACHE_ENTRIES, Math.floor(maxEntries)) };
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

const HIERARCHY_BY_MATRIX: Record<TimeframeMatrix["name"], HierarchyType> = {
  A: "SCALP_30M_15M_5M",
  B: "INTRADAY_4H_1H_5M",
  C: "INTRADAY_4H_1H_5M",
  D: "SWING_1D_1H_15M",
};

/** 14-day relative volume approximated from the LTF stream: last 24h volume vs. the daily average of the prior window (≤14 days). */
function relativeVolume14d(candles: Candle[]): number {
  if (candles.length < 20) return 1;
  const lastTs = candles[candles.length - 1].ts;
  const dayMs = 86_400_000;
  const start = lastTs - 15 * dayMs;
  let recent = 0;
  let prior = 0;
  let firstPriorTs = Infinity;
  for (let i = candles.length - 1; i >= 0; i--) {
    const c = candles[i];
    if (c.ts < start) break;
    const v = Number.isFinite(c.volume) ? c.volume : 0;
    if (c.ts > lastTs - dayMs) recent += v;
    else { prior += v; firstPriorTs = c.ts; }
  }
  if (!Number.isFinite(firstPriorTs) || prior <= 0) {
    // Not enough history for a daily comparison: last 20 bars vs. series average.
    const n = candles.length;
    let all = 0; let last = 0;
    for (let i = 0; i < n; i++) { all += candles[i].volume || 0; if (i >= n - 20) last += candles[i].volume || 0; }
    const avg = all / n;
    return avg > 0 ? last / 20 / avg : 1;
  }
  const priorDays = Math.max(1 / 24, (lastTs - dayMs - firstPriorTs) / dayMs);
  const recentDays = Math.min(1, (lastTs - Math.max(firstPriorTs, lastTs - dayMs)) / dayMs) || 1;
  return recent / recentDays / (prior / priorDays);
}

function applyBtcModifier(res: AnalysisResult, input: ProcessInput): AnalysisResult {
  const btc = input.btc;
  if (!btc) return res;
  const hierarchy = HIERARCHY_BY_MATRIX[input.matrix.name];
  const state = buildBTCMacroState(hierarchy, {
    macro: btc.macro.slice(-500),
    inter: btc.inter.slice(-300),
    micro: btc.micro.slice(-300),
  });
  if (!state) return res;
  const out = applyTwoTierBtcConfluence(state, {
    pair: input.symbol,
    tradeDirection: res.direction,
    baseConfluenceScore: res.confluence.total,
    rvol14d: relativeVolume14d(input.ltfCandles),
  });
  const total = out.finalAdjustedScore;
  // BTC is a supplemental score modifier; it cannot replace or veto the Core SMC gate.
  const triggered = res.confluence.triggered;
  return {
    ...res,
    confluence: { ...res.confluence, total, triggered },
    setupQuality: classifySetupQuality({ modules: res.confluence.modules, poiStatus: res.poi.status, ltfTrigger: res.ltfTrigger ?? "NONE", setupState: res.setupState, score: total, threshold: res.confluence.threshold, confluenceQualified: res.confluence.triggered }),
    winRateProjection: 0,
    criticalFilterFailed: !res.confluence.triggered,
    tradeStatus: triggered ? "Execution Triggered" : "Waiting For Entry",
    btcConfluence: out,
  };
}

function profileStage<T>(input: ProcessInput, name: string, run: () => T): T {
  if (!input.profile) return run();
  const started = performance.now();
  try { return run(); }
  finally { input.profile[name] = (input.profile[name] ?? 0) + performance.now() - started; }
}

export function processSMCStream(input: ProcessInput): AnalysisResult {
  const res = profileStage(input, "pipelineCore", () => processCore(input));
  return input.btc ? profileStage(input, "btcModifier", () => applyBtcModifier(res, input)) : res;
}

function buildInstitutionalPOI(candles: Candle[], direction: Direction, protectedLevel?: StructuralLevel): POI {
  const label = direction === "LONG" ? "Protected Low" : "Protected High";
  const instOBs = detectInstitutionalOBs(candles, direction);
  // When external protection is confirmed, select the OB that actually contains
  // that protected wick. Do not silently substitute a newer, unrelated internal OB.
  const anchor = protectedLevel?.price;
  const tolerance = anchor != null && anchor > 0
    ? Math.pow(10, Math.floor(Math.log10(anchor)) - 4) * 2
    : 0;
  const validCandidates = instOBs.filter((o) => o.isValid && !o.isSpent);
  const anchoredCandidates = anchor != null
    ? validCandidates.filter((o) => o.low <= anchor + tolerance && o.high >= anchor - tolerance)
    : validCandidates;
  const validOB = anchoredCandidates.at(-1);
  if (protectedLevel && !validOB) {
    return { ob: { high: 0, low: 0, mid: 0, direction, ts: 0 }, status: "PENDING", label };
  }
  if (validOB) {
    const ob: OrderBlock = {
      high: validOB.high,
      low: validOB.low,
      mid: validOB.midpoint,
      direction,
      ts: validOB.candle.ts,
    };
    const fvg: FairValueGap = {
      high: validOB.fvg.top,
      low: validOB.fvg.bottom,
      mid: validOB.fvg.midpoint,
      direction,
      ts: validOB.candle.ts,
    };
    // IDM is intentionally not precomputed on HTF. evaluateSetup1 derives
    // the instructional internal pivot independently on each native MTF/LTF feed.
    return {
      ob,
      fvg,
      status: "VALID_PROTECTED",
      label,
    };
  }
  return buildPOI(candles, direction);
}

/** Select a fresh, unspent institutional POI whose origin belongs to Trade 2's re-entry leg. */
function buildContinuationInstitutionalPOI(
  candles: Candle[],
  direction: Direction,
  rangeStartTs: number,
): POI | null {
  const validOB = detectInstitutionalOBs(candles, direction)
    .filter((ob) => ob.isValid && !ob.isSpent && ob.candle.ts >= rangeStartTs)
    .at(-1);
  if (!validOB) return null;
  return {
    ob: {
      high: validOB.high,
      low: validOB.low,
      mid: validOB.midpoint,
      direction,
      ts: validOB.candle.ts,
    },
    fvg: {
      high: validOB.fvg.top,
      low: validOB.fvg.bottom,
      mid: validOB.fvg.midpoint,
      direction,
      ts: validOB.candle.ts,
    },
    status: "VALID_PROTECTED",
    label: "Trade 2 Re-entry OB",
  };
}

function runPipeline(input: ProcessInput): AnalysisResult {
  const { symbol, matrix, mode, ltfCandles } = input;
  // Disjoint phase buckets expose work not covered by individual function timers.
  // These buckets are cumulative across every runPipeline invocation in a backtest.
  let phaseStarted = input.profile ? performance.now() : 0;
  const markProfilePhase = (name: string) => {
    if (!input.profile) return;
    const now = performance.now();
    input.profile[name] = (input.profile[name] ?? 0) + now - phaseStarted;
    phaseStarted = now;
  };
  // Backtests supply native provider candles for every required timeframe. Do not
  // build synthetic timeframe views when both native streams are usable: besides wasted
  // CPU, this prevents an unnecessary alternate candle history from entering the pipeline.
  // Five bars are the minimum complete radius-2 swing window; do not require
  // an arbitrary 30-bar buffer before using provider-native timeframe history.
  const hasNativeMtf = (input.mtfCandles?.length ?? 0) >= 5;
  const hasNativeHtf = (input.htfCandles?.length ?? 0) >= 5;
  const aggregated = !hasNativeMtf || !hasNativeHtf
    ? profileStage(input, "timeframeViews", () => buildTimeframeViews(matrix, ltfCandles))
    : undefined;
  const views = {
    ltf: ltfCandles,
    mtf: hasNativeMtf ? input.mtfCandles! : aggregated!.mtf,
    htf: hasNativeHtf ? input.htfCandles! : aggregated!.htf,
  };
  const last = ltfCandles.at(-1)!;
  const atr14 = profileStage(input, "ltfATR", () => atr(ltfCandles, 14));

  const structureKey = `${matrix.name}|${mode}|${views.mtf.at(-1)?.ts ?? 0}|${views.htf.at(-1)?.ts ?? 0}`;
  let structure = input.structureCache?.structures.get(structureKey);
  if (!structure) {
    const extLevels = profileStage(input, "protectedLevelValidation", () => validateExternalProtectedLevels(views.htf));
    structure = {
      bias: profileStage(input, "biasResolution", () => resolveBias(views.htf, views.mtf, mode, { mtf: matrix.mtf, htf: matrix.htf })),
      extLevels,
      // One POI source for every matrix: its own native HTF, anchored to its
      // own protected external wick whenever that level is confirmed.
      extremePois: {
        LONG: profileStage(input, "institutionalOBDetection", () => buildInstitutionalPOI(views.htf, "LONG", extLevels.protectedLow)),
        SHORT: profileStage(input, "institutionalOBDetection", () => buildInstitutionalPOI(views.htf, "SHORT", extLevels.protectedHigh)),
      },
      extremeOrigin: "HTF",
      // Keep all five POI families in the same HTF structural snapshot. Failed
      // opposite-direction institutional OBs are supplied only as Breaker origins.
      structuralCandidates: {
        LONG: profileStage(input, "structuralPoiCandidates", () => detectStructuralPOICandidates(
          views.htf, "LONG",
          detectInstitutionalOBs(views.htf, "SHORT").filter((ob) => !ob.isValid),
        )),
        SHORT: profileStage(input, "structuralPoiCandidates", () => detectStructuralPOICandidates(
          views.htf, "SHORT",
          detectInstitutionalOBs(views.htf, "LONG").filter((ob) => !ob.isValid),
        )),
      },
    };
    if (input.structureCache) setBounded(input.structureCache.structures, structureKey, structure, input.structureCache.maxEntries);
  }

  // ---- STEP 1: HTF bias (+ counter-trend exception handler) ----------------
  const bias = structure.bias;
  // The selected matrix bias is the sole directional source for this strategy.
  const direction = bias.direction;
  const nativeHtf = hasNativeHtf ? input.htfCandles! : [];
  const continuationRangeCandidate = resolveContinuationReentryDealingRangeBounds(nativeHtf, direction);
  const continuationPoi = continuationRangeCandidate
    ? buildContinuationInstitutionalPOI(nativeHtf, direction, continuationRangeCandidate.startTs)
    : null;
  const useContinuationTrade2 = continuationRangeCandidate != null && continuationPoi != null;
  const marketRegime = classifyMarketRegime({ htfCandles: views.htf, mtfCandles: views.mtf, htfBias: bias.htfBias, mtfBias: bias.mtfBias ?? "RANGING" });

  // ---- Checklist timeframe: 1H by default; 80/20 HTF extreme → 4H (B) / 1D (C) ----
  const tfMap: Record<string, Candle[]> = {
    [matrix.mtf]: views.mtf,
    [matrix.htf]: views.htf,
  };
  const pdArrayFor = (timeframe: string, candles: Candle[]): PDEngineResult | null => {
    const key = `${structureKey}|${timeframe}`;
    if (input.structureCache?.pdArrays.has(key)) return input.structureCache.pdArrays.get(key) ?? null;
    const result = profileStage(input, "pdArrayEngine", () => runPDArrayEngine(candles));
    if (input.structureCache) setBounded(input.structureCache.pdArrays, key, result, input.structureCache.maxEntries);
    return result;
  };
  const matrixPd = profileStage(input, "matrixPDResolution", () => resolveMatrixPD(matrix.name, last.close, tfMap, pdArrayFor));
  // Resolve Bióti's existing broader macro dealing range before Setup 1
  // so inducement swings are classified against the same PD reference as entries.
  const fibSource = views.htf.length > 0 ? views.htf : ltfCandles;
  // Keep the complete available HTF history for external high/low resolution.
  const fibWindow = fibSource;
  const pd = matrixPd?.pd ?? profileStage(input, "pdArrayEngine", () => runPDArrayEngine(fibSource));
  const pdOk = !!pd && Number.isFinite(pd.state.highestHigh) && Number.isFinite(pd.state.lowestLow)
    && pd.state.highestHigh > pd.state.lowestLow;
  const macroHigh = matrixPd ? matrixPd.resolution.externalHigh : pdOk ? pd!.state.highestHigh : Math.max(...fibWindow.map((c) => c.high));
  const macroLow = matrixPd ? matrixPd.resolution.externalLow : pdOk ? pd!.state.lowestLow : Math.min(...fibWindow.map((c) => c.low));
  const setup1MacroRange = { high: macroHigh, low: macroLow };
  const extRange = (c?: Candle[]) => {
    if (!c || c.length < 30) return undefined;
    const r = pdArrayFor(matrix.htf, c);
    return r ? { high: r.state.highestHigh, low: r.state.lowestLow } : undefined;
  };
  // HTF is the fixed checklist and dealing-range reference for every matrix; no 80/20 switching.
  const checklistTf = matrix.htf;
  const ckRaw = tfMap[checklistTf];
  // Fallback keeps the previous LTF behaviour when the native TF buffer is too thin.
  const ck = ckRaw && ckRaw.length >= 30 ? ckRaw : ltfCandles;
  const ckAtr = profileStage(input, "checklistATR", () => atr(ck, 14));

  const pools = profileStage(input, "liquidityPools", () => buildLiquidityPools(ck));
  markProfilePhase("phase.structureAndMarketPrep");

    // ---- STEP 2: One protected POI source — matrix HTF only ----------------
  // No MTF decisional POI is constructed, selected, or used as a fallback.
  const extremeOrigin = "HTF" as const;
  // Trade 2 must use a fresh institutional OB formed inside its own re-entry leg.
  // If no such OB exists, keep the original Trade 1 POI/range path instead.
  const extremePoi = useContinuationTrade2 ? continuationPoi! : structure.extremePois[direction];

  const tfCandles: Record<string, Candle[]> = { [matrix.ltf]: ltfCandles, [matrix.mtf]: views.mtf };
  const feedsFor = (t: POITrack) => idmTrackingTimeframes(matrix, t).map((tf) => ({ tf, candles: tfCandles[tf] ?? [] }));

  // Setup 1 is bound to the newest activated structural POI. Select that POI
  // before lifecycle evaluation: evaluating every historical candidate and then
  // discarding all but the newest repeated the expensive IDM scan unnecessarily.
  // Setup 2 deliberately retains its existing protected-level / OB-specific lifecycle.
  const extLevels = structure.extLevels;
  const protectedAnchor = direction === "LONG" ? extLevels.protectedLow : extLevels.protectedHigh;
  const anchorTolerance = protectedAnchor
    ? Math.pow(10, Math.floor(Math.log10(protectedAnchor.price)) - 4) * 2
    : 0;
  const setup1Candidates = protectedAnchor
    ? structure.structuralCandidates[direction].filter((candidate) =>
        candidate.kind === "ORDER_BLOCK" &&
        candidate.low <= protectedAnchor.price + anchorTolerance &&
        candidate.high >= protectedAnchor.price - anchorTolerance,
      )
    : structure.structuralCandidates[direction];
  const selectedSetup1Candidate = [...setup1Candidates]
    .sort((a, b) => {
      const aTs = a.kind === "MITIGATION_BLOCK" ? a.block.retestedAtTs : a.ts;
      const bTs = b.kind === "MITIGATION_BLOCK" ? b.block.retestedAtTs : b.ts;
      return bTs - aTs;
    })[0];
  const selectedSetup1ActivationTs = selectedSetup1Candidate
    ? selectedSetup1Candidate.kind === "MITIGATION_BLOCK"
      ? selectedSetup1Candidate.block.retestedAtTs
      : selectedSetup1Candidate.ts
    : undefined;
  const setup1Poi: POI = selectedSetup1Candidate && selectedSetup1ActivationTs != null
    ? {
        ob: {
          high: selectedSetup1Candidate.high,
          low: selectedSetup1Candidate.low,
          mid: (selectedSetup1Candidate.high + selectedSetup1Candidate.low) / 2,
          direction,
          ts: selectedSetup1ActivationTs,
        },
        status: "VALID_PROTECTED",
        label: direction === "LONG" ? "Protected Low" : "Protected High",
      }
    : extremePoi;
  const extS1 = profileStage(input, "setup1Evaluation", () =>
    evaluateSetup1(feedsFor("EXTREME"), setup1Poi, direction, setup1MacroRange),
  );
  // Evaluate Setup 2 independently; a complete external raid lifecycle takes precedence.
  const extS2 = profileStage(input, "setup2Evaluation", () => evaluateSetup2(ltfCandles, views.htf, null, extLevels, direction));

  // Protected High / Low of the HTF dealing range
  const levels = extLevels;

  // Setup 2 wins only when the external HTF raid and a genuine, non-invalidated
  // directional HTF OB confirmed before that raid are both present. Otherwise Setup 1
  // remains the fallback and retains its existing qualification rules.
  let poiTrack: POITrack = "EXTREME";
  let poi: POI = { ...setup1Poi, ob: { ...setup1Poi.ob } };
  let poiOrigin = extremeOrigin;
  const poiTolerance = atr14 * 0.5;
  let setupModel: SetupModel = "NONE";
  let setupState: SetupState = "TRACKING";
  let setupDetail = "waiting for a qualifying Setup 1 or Setup 2 lifecycle";
  let raidExtreme: number | undefined;
  let raidTs: number | undefined;
  let raidCandle: Candle | undefined;
  // Keep the selected Setup 1 evaluation available for result assembly below.
  // Setup 2 may take precedence, but Setup 1 remains the fallback diagnostic source.
  let setup1 = extS1;

  if (!useContinuationTrade2 && extS2.state === "AWAITING_LTF_CHOCH" && extS2.protectedLevel != null &&
      extS2.raidExtreme != null && extS2.raidTs != null) {
    const zone = profileStage(input, "latestZone", () => latestZoneBefore(views.htf, direction, extS2.raidTs!));
    if (zone) {
      setupModel = "SETUP_2_LIQUIDITY_RAID";
      setupState = extS2.state;
      setupDetail = extS2.detail;
      raidExtreme = extS2.raidExtreme;
      raidTs = extS2.raidTs;
      raidCandle = extS2.raidCandle;
      poi = {
        ob: { high: zone.high, low: zone.low, mid: zone.mid, direction, ts: zone.ts },
        status: "VALID_PROTECTED",
        label: direction === "LONG" ? "Protected Low" : "Protected High",
        inducementPrice: extS2.protectedLevel,
      };
      poiOrigin = extremeOrigin;
    } else {
      setupDetail = "valid external HTF raid found, but no non-invalidated directional HTF OB was confirmed before the raid";
    }
  } else {
    setupDetail = extS2.detail;
  }

  if (setupModel === "NONE") {
    // Setup 1 uses the independently selected valid structural POI candidate.
    setup1 = extS1;
    setupModel = setup1.state === "AWAITING_LTF_CONFIRMATION" ? "SETUP_1_INDUCED_OB" : "NONE";
    setupState = setup1.state;
    setupDetail = useContinuationTrade2
      ? `Trade 2 · fresh re-entry POI · ${setup1.detail}`
      : setup1.detail;
  }

  const setupReady = setupState === "AWAITING_LTF_CONFIRMATION" || setupState === "AWAITING_LTF_CHOCH";
  markProfilePhase("phase.poiAndSetupRouting");

  // ---- STEP 3: liquidity raid — SAME detector in both modes ---------------
  const sweep = profileStage(input, "liquiditySweep", () => detectLiquiditySweep(ck, direction, {
    obHigh: poi.ob.high,
    obLow: poi.ob.low,
    poiCreatedTs: poi.ob.ts,
    protectedLevel: direction === "LONG" ? structure.extLevels.protectedLow?.price : structure.extLevels.protectedHigh?.price,
  }));
  // The active setup lifecycle starts at the qualifying inducement sweep / liquidity raid.
  const poiLifecycleStartTs = setupModel === "SETUP_1_INDUCED_OB"
    ? (setup1.sweepTs ?? Infinity)
    : setupModel === "SETUP_2_LIQUIDITY_RAID"
      ? (raidTs ?? Infinity)
      : Infinity;
  const poiChochContext = {
    poiHigh: poi.ob.high,
    poiLow: poi.ob.low,
    afterTs: poiLifecycleStartTs,
  };
  const choch = profileStage(input, "chochDirectional", () =>
    detectCHoCH(ltfCandles, direction, mode, poiChochContext));
  // SCOB is an entry trigger, never a substitute for POI-anchored CHoCH.
  // Every setup must complete the same directional, post-sweep POI confirmation.
  // Direction-aware gate: an opposing CHoCH printed AFTER the bias-direction one, while the
  // bias itself has not flipped, cancels the CHoCH tick.
  const latestChoch = profileStage(input, "chochLatestBothDirections", () =>
    detectLatestCHoCH(ltfCandles, mode, poiChochContext));
  const opposingChochLive =
    latestChoch.valid &&
    latestChoch.direction !== direction &&
    !(bias.biasBosTs != null && latestChoch.ts != null && bias.biasBosTs > latestChoch.ts);

  // A CHoCH only counts when the LTF confirms it WHILE price is working a valid
  // HTF/MTF Point of Interest — an LTF shift in open space is noise.
  const htfPoiValid = poi.status === "VALID_PROTECTED" &&
    poi.ob.direction === direction &&
    Number.isFinite(poi.ob.ts) &&
    Number.isFinite(poi.ob.high) && Number.isFinite(poi.ob.low) &&
    poi.ob.high > poi.ob.low &&
    (poiOrigin === "HTF" || poiOrigin === "MTF");
  // The active protected POI owns both the IDM lifecycle and the stop anchor.
  // Only a real LTF candle overlapping this exact POI after the IDM sweep / raid
  // can authorize execution; a stale HTF protected swing is never a substitute.
  // POI interaction may precede the confirming CHoCH; only retain recent taps within 30 bars.
  const tapFrom = Math.max(0, ltfCandles.length - 30);
  const poiTapIndex = profileStage(input, "poiTapSearch", () => tappedPOIIndex(ltfCandles, poi, poiTolerance, tapFrom));
  const tapped = poiTapIndex >= 0;
  // Executable reach: price must still be within striking distance of the limit entry,
  // otherwise the setup is historical, not tradable. Same rule live and in the backtest.
  const entryReach = Math.abs(poi.ob.mid - last.close);
  const poiInReach = profileStage(input, "poiReachChecks", () => isPoiInReach(poi.ob.mid, last.close, atr14, input.requirePoiReach !== false));
  const priceAtPOI = tapped || poiInReach;
  // Price MUST sweep inducement (setupReady) before qualifying LTF CHoCH
  const setup2PoiCandles = setupModel === "SETUP_2_LIQUIDITY_RAID" && raidTs != null
    ? ltfCandles.filter((c) => c.ts > raidTs && (choch.ts == null || c.ts <= choch.ts))
    : ltfCandles;
  const setup2PoiTapIndex = tappedPOIIndex(
    setup2PoiCandles, poi, poiTolerance, Math.max(0, setup2PoiCandles.length - 30),
  );
  const setup2PoiTapTs = setup2PoiTapIndex >= 0 ? setup2PoiCandles[setup2PoiTapIndex].ts : undefined;
  const setup2ChronologyValid = setupModel !== "SETUP_2_LIQUIDITY_RAID" ||
    setup2ConfirmationFollowsRaid(raidTs, choch.ts, setup2PoiTapTs);
  const setup2PoiInvalidated = setupModel === "SETUP_2_LIQUIDITY_RAID" && raidTs != null &&
    setup2PoiWasInvalidated(ltfCandles, poi.ob.high, poi.ob.low, direction, raidTs);
  if (setup2PoiInvalidated) {
    setupState = "INVALIDATED";
    setupDetail = "Setup 2 POI invalidated: candle body closed beyond the POI after the qualifying raid";
  }
  const chochQualified = choch.valid && !opposingChochLive && htfPoiValid && priceAtPOI &&
    setupReady && setup2ChronologyValid && !setup2PoiInvalidated;

      // Institutional Execution Model & Trap Filter Evaluation (Diagrams 3, 4, 7, 8, 10, 11)
  const ltfExec = profileStage(input, "ltfExecution", () => evaluateLTFExecution(
    ltfCandles,
    direction,
    poi.ob.high,
    poi.ob.low,
    atr14,
    choch.valid ? choch.preRaidLevel : undefined
  ));

  // Trap filters: reject Fake SCOBs (no sweep) and weak Wick Breaks (no body close)
  const fakeScob = ltfExec.trapDetected === "FAKE_SCOB";
  const wickBreakOnly = ltfExec.trapDetected === "WICK_BREAK_ONLY";

    // ---- Dual-confirmation LTF race: Body-Closed CHoCH + Displacement FVG || Strict 4-Bar SCOB ----
  const scob = profileStage(input, "scobEvaluation", () => evaluateScob(
    ltfCandles, direction, input.formingCandle, { high: poi.ob.high, low: poi.ob.low },
  ));
  // Bound the tap candle to the actual confirmation event; a later POI revisit
  // must never be used retroactively as the stop anchor for an earlier trigger.
  const lastPoiTapBeforeChoch = htfPoiValid && Number.isFinite(poiLifecycleStartTs)
    ? lastPoiTapCandle(ltfCandles, poi, poiLifecycleStartTs, choch.ts ?? Infinity)
    : undefined;
  const lastPoiTapBeforeScob = htfPoiValid && Number.isFinite(poiLifecycleStartTs)
    ? lastPoiTapCandle(ltfCandles, poi, poiLifecycleStartTs, scob.candle3?.ts ?? Infinity)
    : undefined;
  const scobPoiCandles = setupModel === "SETUP_2_LIQUIDITY_RAID" && raidTs != null
    ? ltfCandles.filter((c) => c.ts > raidTs && (scob.candle3 == null || c.ts <= scob.candle3.ts))
    : ltfCandles;
  const scobPoiFrom = Math.max(0, scobPoiCandles.length - 6);
  const scobPoiTapIndex = tappedPOIIndex(scobPoiCandles, poi, poiTolerance, scobPoiFrom);
  const scobPoiTapTs = scobPoiTapIndex >= 0 ? scobPoiCandles[scobPoiTapIndex].ts : undefined;
  const scobChronologyValid = setupModel !== "SETUP_2_LIQUIDITY_RAID" ||
    setup2ConfirmationFollowsRaid(raidTs, scob.candle3?.ts, scobPoiTapTs);
  const scobAtPoi =
    htfPoiValid && setupReady && scobChronologyValid && !setup2PoiInvalidated &&
    scobPoiTapIndex >= 0;
  const scobFired = scobAtPoi && (scob.phase === "PRE_ENTRY" || scob.phase === "TRIGGERED") && !fakeScob;

  // A real, post-sweep/post-raid LTF overlap with the active POI is mandatory.
  const conservativeObTappedForChoch = !setup2PoiInvalidated && lastPoiTapBeforeChoch != null &&
    Number.isFinite(direction === "LONG" ? lastPoiTapBeforeChoch.low : lastPoiTapBeforeChoch.high);
  const conservativeObTappedForScob = !setup2PoiInvalidated && lastPoiTapBeforeScob != null &&
    Number.isFinite(direction === "LONG" ? lastPoiTapBeforeScob.low : lastPoiTapBeforeScob.high);

  // Deactivate naked CHoCH: only CHoCH with Displacement FVG or Strict 4-Bar SCOB can trigger execution.
  // In strict mode, CHoCH must also satisfy chochQualified (HH -> HL body closes).
  let ltfTrigger: "CHOCH" | "SCOB" | "NONE" = "NONE";
  // CHoCH is a mandatory structural authorization for EVERY execution model.
  // SCOB is only an entry trigger; it cannot bypass a missing, invalid, opposing,
  // or POI-disconnected body-close CHoCH.
  if (setupReady && conservativeObTappedForChoch && chochQualified && setup2ChronologyValid && !setup2PoiInvalidated &&
      ltfExec.triggered && ltfExec.model === "CHOCH_FVG" && htfPoiValid && priceAtPOI) {
    ltfTrigger = "CHOCH";
  } else if (setupReady && conservativeObTappedForScob && chochQualified && !setup2PoiInvalidated &&
      (scobFired || (ltfExec.triggered && ltfExec.model === "SCOB" && htfPoiValid && priceAtPOI && setup2ChronologyValid))) {
    ltfTrigger = "SCOB";
  }
  const ltfConfirmed = ltfTrigger !== "NONE";
  markProfilePhase("phase.ltfConfirmation");

  const scobEntry = ltfTrigger === "SCOB" ? scob.entry : undefined;
  // Only anchor to LTF displacement zone when inducement has been swept and confirmation fired
  const ltfDisplacementZone = (setupReady && ltfConfirmed) ? profileStage(input, "latestZone", () => latestZone(ltfCandles.slice(tapFrom), direction)) : undefined;
    const ltfEntries = resolveLtfEntryLevels({
    trigger: ltfTrigger,
    poi,
    zone: ltfDisplacementZone,
    scobEntry,
    chochPreRaidLevel: choch.preRaidLevel,
    ltfExecEntry: ltfExec.triggered && ltfExec.entryPrice > 0 ? ltfExec.entryPrice : undefined,
    lastClose: last.close,
  });
  const entryA = ltfEntries.aggressive;
  const entryB = ltfEntries.conservative;

  // ---- Stop loss: SafeAnchor ± matrix-routed ATR buffer ± spread buffer -----
  const spread = estimatedSpread(last.close, symbol, input.assetType);
  const rb = profileStage(input, "riskBuffer", () => riskBuffer(matrix, ltfCandles, views.mtf, spread));

  // Stop anchor: nearest confirmed LTF support/resistance swing that price has
  // tested and rejected at least twice. Touches are distinct episodes, not
  // consecutive candles, and the level must sit on the protective side of entry.
  const ltfSr = nearestRespectedLtfSr(ltfCandles, entryB, direction, atr14 * 0.25);
  const protectedStopRecord = direction === "LONG" ? levels.protectedLow : levels.protectedHigh;
  const protectedStopLevel = protectedStopRecord?.price;
  const protectedSweepMatchesLevel = sweep.swept &&
    sweep.price != null && Number.isFinite(sweep.price) &&
    sweep.level != null && Number.isFinite(sweep.level) &&
    protectedStopRecord != null &&
    Math.abs(sweep.level - protectedStopRecord.price) <= Math.max(1e-8, Math.abs(protectedStopRecord.price) * 1e-8);
  const sweepWickIsBeyondOb = sweep.swept && sweep.price != null && Number.isFinite(sweep.price) &&
    (direction === "LONG" ? sweep.price < poi.ob.low : sweep.price > poi.ob.high);
  const useSweepWickAsStopAnchor = protectedSweepMatchesLevel || sweepWickIsBeyondOb;
  const safeAnchorSource = useSweepWickAsStopAnchor
    ? "OB_RELATIVE_LIQUIDITY_SWEEP" as const
    : ltfSr ? "LTF_RESPECTED_SR" as const : "NO_QUALIFIED_LTF_SR" as const;
  // A raid of the matrix's protected external level is authoritative even when
  // its wick lands inside the OB zone. The SL must clear that exact wick price.
  // Keep the existing matrix ATR + spread buffer beyond the swept wick.
  const safeAnchor = useSweepWickAsStopAnchor
    ? sweep.price!
    : ltfSr?.price ?? (direction === "LONG" ? poi.ob.low : poi.ob.high);

  // Apply the existing matrix-routed ATR + spread buffer beyond the selected
  // sweep wick (or fallback structural anchor), while keeping the stop beyond entry.
  let stopLoss = direction === "LONG" ? safeAnchor - rb.total : safeAnchor + rb.total;
  if (direction === "LONG") stopLoss = Math.min(stopLoss, entryB - rb.total);
  else stopLoss = Math.max(stopLoss, entryB + rb.total);

  const stopAudit = {
    anchorPrice: safeAnchor,
    anchorSource: safeAnchorSource,
    atrBuffer: rb.atrBuffer,
    spreadBuffer: Math.max(0, rb.total - rb.atrBuffer),
    totalBuffer: rb.total,
    protectedLevel: protectedStopLevel != null && Number.isFinite(protectedStopLevel) && protectedStopLevel > 0
      ? protectedStopLevel
      : undefined,
    protectedLevelTs: protectedStopRecord?.ts,
    protectedLevelIndex: protectedStopRecord?.index,
    protectedLevelAgeBars: protectedStopRecord && Number.isInteger(protectedStopRecord.index)
      ? Math.max(0, views.htf.length - 1 - protectedStopRecord.index)
      : undefined,
    protectedLevelTimeframe: protectedStopRecord ? matrix.htf : undefined,
    poiOriginTs: poi.ob.ts,
    protectedLevelAfterPoi: protectedStopRecord ? protectedStopRecord.ts >= poi.ob.ts : undefined,
    protectedLevelDistanceFromPoi: protectedStopLevel != null && Number.isFinite(protectedStopLevel)
      ? Math.abs(protectedStopLevel - poi.ob.mid)
      : undefined,
    protectedLevelDistanceFromEntry: protectedStopLevel != null && Number.isFinite(protectedStopLevel)
      ? Math.abs(protectedStopLevel - entryB)
      : undefined,
    stopBeyondProtectedLevel: isStopBeyondProtectedLevel(direction, stopLoss, protectedStopLevel),
    stopDistanceFromProtectedLevel: protectedStopLevel != null && Number.isFinite(protectedStopLevel) && protectedStopLevel > 0
      ? Math.abs(stopLoss - protectedStopLevel)
      : undefined,
  };

  // BSL = nearest un-swept buy-side pool ABOVE current price (institutional magnet above).
  // SSL = nearest un-swept sell-side pool BELOW current price (institutional magnet below).
  const bslPool = pools
    .filter((p) => p.side === "BSL" && !p.swept && p.price > last.close)
    .sort((a, b) => a.price - b.price)[0];
  const sslPool = pools
    .filter((p) => p.side === "SSL" && !p.swept && p.price < last.close)
    .sort((a, b) => b.price - a.price)[0];
  const bsl = bslPool?.price ?? last.close * 1.005;
  const ssl = sslPool?.price ?? last.close * 0.995;

  // Stop-side protective pools are sourced from the matrix HTF, not the decisional checklist timeframe.
  const unsweptBeyond = profileStage(input, "htfStopLiquidity", () => unsweptHtfPoolsBeyondSL(views.htf, stopLoss, direction));
  const unsweptCount = unsweptBeyond.length;

  // ---- Premium / discount & Dealing Range: anchored to the current SL position ----
  // Reuse the broader macro dealing range resolved before Setup 1 evaluation.
  // The matrix HTF's confirmed protected external high/low are the primary
  // dealing-range anchors. Pair them only in directional chronological order;
  // the full-history HTF extrema remain an explicitly labelled macro fallback.
  // Internal BOS legs and Trade 2 re-entry legs never replace the external range.
  const externalRange = resolveDealingRangeBounds(
    direction, last.close,
    levels.protectedHigh, levels.protectedLow,
    macroHigh, macroLow,
  );
  const observedRange = externalRange ??
    resolveObservedDealingRangeBounds(last.close, fibSource, NaN, NaN);
  const activeRange = observedRange;
  if (!activeRange) {
    throw new DealingRangeUnavailableError();
  }
  let swingHigh = activeRange.high;
  let swingLow = activeRange.low;
  let pdSource = activeRange.source;


  // Recalculate dealing range with the finalized active boundaries so OTE and Equilibrium are 100% accurate
  const dealingRange = calculateDealingRange(swingHigh, swingLow, last.close, direction);

  const marketFib = fibLevel(last.close, swingHigh, swingLow);
  const marketZone = fibZone(marketFib);
  const entryFib = fibLevel(entryB, swingHigh, swingLow);
  const entryZone = fibZone(entryFib);
  const fibValid = entryB > 0 && Number.isFinite(entryB) && validFibEntry(entryB, swingHigh, swingLow, direction);
  // Premium/discount eligibility belongs to the executable limit entry, not
  // the current market close. A SHORT limit at discount (or LONG at premium)
  // must not inherit the opposite classification from current price.
  // fibValid validates the executable limit entry; marketZone independently
  // validates where price is trading now. Passing entryZone here would silently
  // skip the live-market half of the PD rule.
  const premiumDiscountAligned = isPremiumDiscountAligned(direction, fibValid, marketZone);

    // ---- TP2: protected pullback-origin swing (matrix HTF) -------------------
  // LONG TP2 is the confirmed HH that started the pullback into the selected OB;
  // SHORT TP2 is the confirmed LL. The external range extreme is never substituted.
  const riskAmount = Math.abs(entryB - stopLoss);
  const targetStructure = views.htf;
  const targetTimeframe = matrix.htf;
  const pullbackTarget = pullbackOriginTarget(targetStructure, poi.ob, direction);
  const pullbackTargetIsDirectional = pullbackTarget != null &&
    (direction === "LONG" ? pullbackTarget.price > entryB : pullbackTarget.price < entryB);
  const fallbackTp2 = direction === "LONG"
    ? entryB + Math.max(riskAmount * 3, atr14 * 3)
    : entryB - Math.max(riskAmount * 3, atr14 * 3);
  // A fallback is diagnostic only. The hard checklist gate below prevents it
  // from becoming an executable trade when no confirmed pullback-origin swing exists.
  const tp2 = pullbackTargetIsDirectional ? pullbackTarget!.price : fallbackTp2;
  const tp2Source = pullbackTargetIsDirectional
    ? "PULLBACK_ORIGIN_SWING" as const
    : "ATR_FALLBACK" as const;
  const tp2RR = riskAmount > 0 && pullbackTargetIsDirectional
    ? Math.abs(tp2 - entryB) / riskAmount
    : 0;
  const internalFvgTp1 = pullbackTargetIsDirectional
    ? opposingInternalFvgTarget(ltfCandles, entryB, tp2, direction)
    : null;
  const twoRTarget = direction === "LONG"
    ? entryB + riskAmount * 2
    : entryB - riskAmount * 2;
  const tp1 = internalFvgTp1 ?? twoRTarget;
  const tp1Source = internalFvgTp1 != null
    ? "OPPOSING_INTERNAL_FVG" as const
    : "TWO_R_FALLBACK" as const;
  const targetPools = profileStage(input, "targetLiquidityPools", () => buildLiquidityPools(targetStructure));
  const targetAudit = {
    tp1Source,
    tp2Source,
    targetTimeframe,
    targetLiquidityTs: pullbackTargetIsDirectional ? pullbackTarget!.ts : undefined,
    targetLiquidityPrice: pullbackTargetIsDirectional ? pullbackTarget!.price : undefined,
    availableOpposingPools: targetPools.filter((pool) =>
      pool.side === (direction === "LONG" ? "BSL" : "SSL") && !pool.swept &&
      (direction === "LONG" ? pool.price > entryB : pool.price < entryB),
    ).length,
  };
  markProfilePhase("phase.riskAndTargets");

  const volMA5 = ck.slice(-6, -1).reduce((a, c) => a + c.volume, 0) / 5;
  const volumeOK = ck[ck.length - 1].volume >= volMA5 * (input.volumeMultiplier ?? 1);

  // Candle timestamps represent bar opens; classify the signal at its confirmed close time.
  const killzone = detectKillzone(last.ts + TF_MINUTES[matrix.ltf] * 60_000);

    // Keep distance as a diagnostic only; it does not qualify or reject a setup.
  const strikingLevel = tapped ? entryB : poi.ob.mid;
  const liveEntryReach = Math.abs(strikingLevel - last.close);
  const liveInReach = isPoiInReach(strikingLevel, last.close, atr14, input.requirePoiReach !== false);

  // Every rule below is IDENTICAL in strict and frequency mode — only CHoCH differs.
  const loadingZonePassed = profileStage(input, "loadingZoneGate", () => passesLoadingZoneGate(
    setupReady,
    tapped,
    liveInReach,
    input.requirePoiReach !== false,
  ));
  const checklist: ChecklistRule[] = [
        {
      key: "htf_bias",
      label: "HTF Bias Alignment",
      passed: passesMtfAlignment(direction, bias.mtfBias, bias.directionalMandate, input.requireMtfAlignment) &&
        (bias.counterTrendAllowed ||
          (bias.htfBias !== "RANGING" ? bias.htfBias === direction : true)),
      detail: !bias.directionalMandate
        ? `No confirmed directional structure on ${matrix.htf} or ${matrix.mtf} — direction remains neutral; waiting for body-close BOS`
        : input.requireMtfAlignment === true && bias.mtfBias !== direction
        ? `MTF ${matrix.mtf} alignment is enabled: ${bias.mtfBias} does not agree with ${direction}`
        : bias.counterTrendAllowed
        ? `${bias.htfBias} ${matrix.htf} · counter-trend ${direction} permitted; MTF alignment ${input.requireMtfAlignment === true ? "required" : "optional"}`
        : bias.htfBias === "RANGING"
        ? `${bias.htfReason} — directional structure confirmed; MTF alignment ${input.requireMtfAlignment === true ? "required" : "optional"}`
        : `${bias.htfReason} → HTF ${direction} authorized; MTF alignment ${input.requireMtfAlignment === true ? "required" : "optional"}`,
    },
    {
      key: "liq_sweep",
      label: direction === "LONG" ? "Liquidity Sweep (SSL raid)" : "Liquidity Sweep (BSL raid)",
      passed: sweep.swept,
      detail: sweep.swept ? sweep.message : "Whales haven't raided the honey pot yet",
    },
    {
      key: "choch",
      label: `CHoCH+FVG / 4-Bar SCOB (LTF @ ${poiOrigin} POI · ${mode})`,
      passed: ltfConfirmed,
      detail: ltfTrigger === "SCOB"
        ? `4-Bar SCOB ${scob.phase === "PRE_ENTRY" ? "Pre-Entry" : "triggered"} · ${scob.reason}`
        : ltfTrigger === "CHOCH"
        ? ltfExec.detail
        : !setupReady
        ? "Waiting for Inducement sweep before tracking LTF confirmation"
        : wickBreakOnly
        ? ltfExec.detail
        : !choch.valid
        ? choch.message
        : opposingChochLive
        ? `LTF CHoCH printed against the ${direction} bias — bias has not flipped yet`
        : !htfPoiValid
        ? "LTF CHoCH printed, but no valid HTF/MTF POI to anchor it"
        : !tapped
        ? "LTF CHoCH printed away from the HTF POI — waiting for a tap"
        : !poiInReach
        ? `Price has left the POI — entry is ${(entryReach / (atr14 || 1)).toFixed(1)}× ATR away (max 3×)`
        : choch.message,
    },
        {
      key: "loading_zone",
      label: `Loading Zone + Inducement (${poiTrack} ${poiOrigin} POI)`,
      passed: poi.status === "VALID_PROTECTED" && loadingZonePassed &&
        (setupModel !== "SETUP_1_INDUCED_OB" || setup1.state === "AWAITING_LTF_CONFIRMATION"),
      detail: poi.status !== "VALID_PROTECTED"
        ? "no protected zone"
        : !loadingZonePassed && !liveInReach && input.requirePoiReach !== false
        ? "Price departed beyond POI striking distance"
        : setupModel === "SETUP_1_INDUCED_OB" && setup1.state !== "AWAITING_LTF_CONFIRMATION"
        ? `Setup 1 lifecycle incomplete · ${setup1.detail}`
        : `${setupModel === "NONE" ? "Setup pending" : setupModel === "SETUP_1_INDUCED_OB" ? "Setup 1 · Induced OB" : "Setup 2 · Liquidity Raid"} · ${setupState} · ${setupDetail}`,
    },
    {
      key: "premium_discount",
      label: direction === "LONG" ? "Discount entry (< 0.50 fib)" : "Premium entry (> 0.50 fib)",
      passed: premiumDiscountAligned,
      detail: `Market ${(marketFib * 100).toFixed(0)}% (${marketZone}) · Entry ${(entryFib * 100).toFixed(0)}% · ${poiTrack} ${pdSource}${dealingRange.inOTE ? " · OTE (61.8%–78.6%)" : ""}${pdOk ? ` · PD ${matrixPd?.resolution.activeTimeframe ?? "range"}${matrixPd?.resolution.isOverridden ? " (80/20 override)" : ""} · ${pd!.state.activeArrays.length} arrays` : ""}`,
    },
    {
      key: "tp2_pullback_origin",
      label: "TP2 protected pullback-origin swing (minimum 1:3 RR)",
      passed: pullbackTargetIsDirectional && tp2RR >= 3,
      detail: pullbackTargetIsDirectional
        ? `Confirmed ${direction === "LONG" ? "HH" : "LL"} at ${tp2.toPrecision(7)} · ${tp2RR.toFixed(2)}R${tp2RR >= 3 ? "" : " · below 3.00R minimum"}`
        : "No confirmed protected pullback-origin swing before the selected OB retest; trade blocked",
    },
    {
      key: "killzone",
      label: "Institutional UTC killzone",
      passed: killzone.active,
      detail: killzone.active
        ? `${killzone.name} active · London 07:00–10:00 / New York 12:00–15:00 UTC`
        : "New entries are blocked outside London 07:00–10:00 and New York 12:00–15:00 UTC",
    },
    { key: "unswept_pools", label: "Un-swept pools beyond SL", passed: unsweptBeyond.length === 0, detail: unsweptBeyond.length === 0 ? "HTF clear" : `HTF: ${unsweptBeyond.length} pool(s) — protective close if hit after entry` },
  ];

      // The un-swept-pools rule is advisory: a 5/6 pass where the ONLY failure is un-swept
  // liquidity beyond SL still validates the core engine and books the full 35 points.
  const coreSMCValid =
    ltfConfirmed && checklist.every((r) => r.passed || r.key === "unswept_pools");

  const crtActive = htfPoiValid && poiTapIndex >= 0 &&
    profileStage(input, "crtRecovery", () => hasPostTapCRTRecovery(ltfCandles, direction, poiTapIndex, 5));
  // Independent predictor: AFTER the CHoCH body close, price must pull back and retest the
  // broken flip level (wick within 0.25·ATR) while closing on the breakout side.
  const brActive = (() => {
    const lvl = choch.preRaidLevel;
    if (!choch.valid || choch.index == null || lvl == null || !(atr14 > 0)) return false;
    const tol = atr14 * 0.25;
    for (let i = choch.index + 1; i < ltfCandles.length; i++) {
      const c = ltfCandles[i];
      if (direction === "LONG" ? c.low <= lvl + tol && c.close > lvl : c.high >= lvl - tol && c.close < lvl) return true;
    }
    return false;
  })();
  // Volume-backed S&D: the POI's own displacement candle (nearest the OB origin timestamp on
  // the checklist feed) must carry ≥1.2× the preceding 20-bar volume — the zone was built by
  // institutional flow, not by drift. Falls back to the last closed candle when the origin
  // candle isn't on the checklist feed.
    const sdVolumeBacked = (() => {
    if (poi.status !== "VALID_PROTECTED" || ck.length < 11) return false;
    let origin: Candle | undefined;
    let originIdx = -1;
    if (Number.isFinite(poi.ob.ts)) {
      // ck is time-sorted: binary-search the OB origin timestamp.
      let lo = 0;
      let hi = ck.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (ck[mid].ts < poi.ob.ts) lo = mid + 1;
        else hi = mid;
      }
      const aIdx = Math.max(0, lo - 1);
      const bIdx = Math.min(ck.length - 1, lo);
      const a = ck[aIdx];
      const b = ck[bIdx];
      const pickB = !a || (b && Math.abs(b.ts - poi.ob.ts) < Math.abs(a.ts - poi.ob.ts));
      origin = pickB ? b : a;
      originIdx = pickB ? bIdx : aIdx;
      const interval = ck.length > 1 ? ck[ck.length - 1].ts - ck[ck.length - 2].ts : Infinity;
      if (!origin || Math.abs(origin.ts - poi.ob.ts) > interval * 1.5) {
        origin = undefined;
        originIdx = -1;
      }
    }
    const candle = origin ?? ck[ck.length - 1];
    // Measure against contemporaneous 20MA at formation time rather than current chart tail
    const win = originIdx > 0
      ? ck.slice(Math.max(0, originIdx - 20), originIdx)
      : ck.slice(-21, -1);
    const volMA = win.length > 0 ? win.reduce((a, c) => a + c.volume, 0) / win.length : 0;
    if (!(volMA > 0)) return false;
    const mult = input.volumeMultiplier ?? 1;
    return candle.volume >= volMA * 1.2 * mult;
  })();
  // Macro Horizontal S&R: a direction-aware macro boundary (support BELOW a long entry,
  // resistance ABOVE a short entry — the POI leg extreme or the nearest un-swept pool) that
  // price has actually respected ≥2 times within ±0.25·ATR.
  const horizontalSR = profileStage(input, "horizontalSR", () => (() => {
    if (!(ckAtr > 0)) return false;
    const tol = ckAtr * 0.25;
    const candidates = direction === "LONG"
      ? [swingLow, ssl].filter((p) => Number.isFinite(p) && p < entryB)
      : [swingHigh, bsl].filter((p) => Number.isFinite(p) && p > entryB);
    const protectedLevel = direction === "LONG" ? levels.protectedLow?.price : levels.protectedHigh?.price;
    return hasHorizontalSR(ck.slice(-100), candidates, protectedLevel, tol);
  })());
  const confluence = profileStage(input, "confluenceScoring", () => scoreConfluence({
    coreSMCValid,
    sdVolumeBacked,
    crtVelocity: crtActive,
    breakoutRetest: brActive,
    horizontalSR,
  }));
  markProfilePhase("phase.checklistAndConfluence");

  const rrProfile = calculateRR({
    entry: entryB,
    direction,
    crtActive,
    brActive,
    crtWickExtreme: direction === "LONG" ? Math.min(...ltfCandles.slice(-3).map((c) => c.low)) : Math.max(...ltfCandles.slice(-3).map((c) => c.high)),
    structuralSwing: direction === "LONG" ? poi.ob.low : poi.ob.high,
  });
  // The executed plan always uses the ATR-buffered SL and the swing-based TP2.
  const risk = Math.abs(entryB - stopLoss);
  const rr = {
    ...rrProfile,
    entry: entryB,
    stopLoss,
    tp1,
    tp2,
    rr: tp2RR,
  };

  const failureReasons: string[] = [];
  if (!checklist[0].passed) failureReasons.push(`${matrix.htf} is ranging — the whales haven't picked a side. We wait.`);
  if (!checklist[1].passed) failureReasons.push("The whales haven't raided the honey pot yet. We are staying in the boat.");
  if (!checklist[2].passed) failureReasons.push("CHoCH did not break the pre-raid level");
  if (!premiumDiscountAligned) failureReasons.push(direction === "LONG" ? "Entry and live market must align with discount" : "Entry and live market must align with premium");
  if (!pullbackTargetIsDirectional || tp2RR < 3) failureReasons.push("No confirmed protected pullback-origin TP2 with at least 1:3 reward-to-risk");
  if (!killzone.active) failureReasons.push("Outside institutional UTC killzones");
  if (!volumeOK) failureReasons.push("Volume below average");
  if (unsweptBeyond.length > 0) failureReasons.push(`${unsweptBeyond.length} un-swept pool(s) beyond SL — manage risk if hit after entry`);

  const criticalFilterFailed = !coreSMCValid;
  const setupQuality = classifySetupQuality({
    modules: confluence.modules,
    poiStatus: poi.status,
    ltfTrigger,
    setupState,
    score: confluence.total,
    threshold: confluence.threshold,
    confluenceQualified: confluence.triggered,
  });
  markProfilePhase("phase.resultAssembly");

  return {
    symbol,
    matrix,
    mode,
    direction,
    currentPrice: last.close,
    atr14,
    entryAggressive: entryA,
    entryConservative: entryB,
    stopLoss,
    stopAudit,
    inducement: (() => {
      const idmPrice = setupModel === "SETUP_1_INDUCED_OB"
        ? setup1.idm
        : poi.inducementPrice;
      if (idmPrice == null || !Number.isFinite(idmPrice) || idmPrice <= 0) {
        return { price: 0, state: "no IDM" as const };
      }
      const idmSweptForActiveLifecycle = setupModel === "SETUP_1_INDUCED_OB"
        ? setup1.sweepTs != null
        : setupModel === "SETUP_2_LIQUIDITY_RAID"
          ? sweep.swept
          : false;
      return {
        price: idmPrice,
        state: idmSweptForActiveLifecycle ? "swept" as const : "pending" as const,
      };
    })(),
    tp1,
    tp2,
    targetAudit,
    bsl,
    ssl,
    bslDistancePct: distancePct(last.close, bsl),
    sslDistancePct: distancePct(last.close, ssl),
    unsweptPools: unsweptCount,
    killzone,
    htfBias: bias.htfBias,
    biasReason: bias.htfReason,
    biasTimeframe: bias.biasTimeframe,
    counterTrendAllowed: bias.counterTrendAllowed,
    counterTrendReason: bias.counterTrendReason,
    fibLevel: marketFib,
    fibZone: marketZone,
    dealingRange,
    checklist,
    confluence,
    rr,
    setupQuality,
    marketRegime,
    // Score-derived win-rate projections are not statistically valid; keep the legacy
    // field at zero until an empirical, prior-outcome-only estimate is available.
    winRateProjection: 0,
    criticalFilterFailed,
    failureReasons,
    tradeStatus: confluence.triggered && !(ltfTrigger === "SCOB" && scob.phase === "PRE_ENTRY") ? "Execution Triggered" : "Waiting For Entry",
    choch,
    poi,
    poiTrack,
    poiOrigin,
    liquiditySweep: {
      ...sweep,
      timeframe: ck === ltfCandles ? matrix.ltf : checklistTf,
      ts: sweep.index != null ? ck[sweep.index]?.ts : undefined,
      candle: sweep.index != null && ck[sweep.index] ? {
        ts: ck[sweep.index].ts, open: ck[sweep.index].open, high: ck[sweep.index].high,
        low: ck[sweep.index].low, close: ck[sweep.index].close,
      } : undefined,
    },
    mtfBias: bias.mtfBias,
    setupModel,
    setupState,
    setup1Lifecycle: setupModel === "SETUP_1_INDUCED_OB" ? {
      idm: setup1.idm,
      idmTf: setup1.idmTf,
      idmTs: setup1.idmTs,
      sweepTs: setup1.sweepTs,
      poiTapTs: setup1.poiTapTs,
    } : undefined,
    ltfTrigger,
    scob: {
      phase: ltfTrigger === "SCOB" ? scob.phase : scob.phase === "CANCELLED" && scobAtPoi ? "CANCELLED" : "NONE",
      reason: scob.reason,
      entry: scob.entry,
      anchor: scob.anchor,
      candle1Ts: scob.candle1?.ts,
      candles: ([scob.candle1, scob.candle2, scob.candle3, scob.candle4].filter(Boolean) as Candle[]).map((c, i) => ({
        label: (["C1", "C2", "C3", "C4"] as const)[i], ts: c.ts, open: c.open, high: c.high, low: c.low, close: c.close,
      })),
    },
    setup2: setupModel === "SETUP_2_LIQUIDITY_RAID" ? {
      protectedLevel: direction === "LONG" ? levels.protectedLow?.price : levels.protectedHigh?.price,
      protectedLevelTs: direction === "LONG" ? levels.protectedLow?.ts : levels.protectedHigh?.ts,
      raidTs,
      raidExtreme,
      raidCandle: raidCandle ? {
        ts: raidCandle.ts, open: raidCandle.open, high: raidCandle.high,
        low: raidCandle.low, close: raidCandle.close,
      } : undefined,
    } : undefined,
    protectedLow: levels.protectedLow?.price,
    protectedHigh: levels.protectedHigh?.price,
    spread,
    slRoute: rb.route,
    stopAtr14: rb.atrReference,
    stopAtrTimeframe: rb.atrTimeframe,
  };
}

/** Public SMC entry point: evaluate only the selected matrix and its native rules. */
function processCore(input: ProcessInput): AnalysisResult {
  return runPipeline(input);
}
