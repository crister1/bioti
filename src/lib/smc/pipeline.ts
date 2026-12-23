import type { AnalysisResult, Candle, Direction, Mode, POI, TimeframeMatrix, ChecklistRule, OrderBlock, FairValueGap, LiquidityPool } from "./types";
import { atr } from "./atr";
import { buildLiquidityPools, distancePct, findSwings, unsweptPoolsBeyondSL } from "./liquidity";
import { detectCHoCH, detectLatestCHoCH } from "./choch";
import { buildPOI } from "./pois";
import { fibLevel, fibZone, validFibEntry } from "./fib";
import { runPDArrayEngine, type PDEngineResult } from "./pdArrayEngine";
import { resolveMatrixPD, getChecklistTargetTimeframe } from "./pdMatrixResolver";
import { scoreConfluence, hasHorizontalSR, hasPostTapCRTRecovery } from "./confluence";
import { calculateRR } from "./rr";
import { buildTimeframeViews } from "./matrix";
import { resolveBias, structuralBias, type BiasResult } from "./bias";
import { detectLiquiditySweep } from "./sweep";
import { applyTwoTierBtcConfluence, buildBTCMacroState, type HierarchyType } from "./twoTierBtcConfluence";
import type { BTCCandles } from "./btc-context";
import {
  evaluateScob, evaluateSetup1, evaluateSetup2, lastPoiTapCandle, estimatedSpread, isStopBeyondProtectedLevel, latestZone, latestZoneBefore, pushedThrough, riskBuffer,
  setup2ConfirmationFollowsRaid, setup2PoiWasInvalidated, type POITrack, type ProtectedLevels, type SetupModel, type SetupState,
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

function detectKillzone(ts: number): AnalysisResult["killzone"] {
  const d = new Date(ts);
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (mins >= 7 * 60 && mins < 11 * 60) return { name: "LONDON", active: true };
  if (mins >= 12 * 60 && mins < 16 * 60) {
    if (mins >= 15 * 60) return { name: "SILVER BULLET", active: true };
    return { name: "NEW YORK", active: true };
  }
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

/** Nearest confirmed opposing swing high/low used as the TP2 magnet. */
function majorSwingTarget(
  candles: Candle[],
  entry: number,
  direction: Direction,
  swings: { highs: number[]; lows: number[] } = findSwings(candles.slice(-Math.min(candles.length, 200))),
): number | null {
  const window = candles.slice(-Math.min(candles.length, 200));
  const { highs, lows } = swings;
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
  marketRegime: ReturnType<typeof classifyMarketRegime>;
  continuationRanges: Record<Direction, ReturnType<typeof resolveContinuationReentryDealingRangeBounds>>;
  continuationPois: Record<Direction, POI | null>;
}

export interface PipelineStructureCache {
  structures: Map<string, PipelineStructuralSnapshot>;
  pdArrays: Map<string, PDEngineResult | null>;
  liquidityPools: Map<string, LiquidityPool[]>;
  swingIndices: Map<string, { highs: number[]; lows: number[] }>;
  checklistAtr: Map<string, number>;
  liquiditySweeps: Map<string, ReturnType<typeof detectLiquiditySweep>>;
}

export function createPipelineStructureCache(): PipelineStructureCache {
  return {
    structures: new Map(),
    pdArrays: new Map(),
    liquidityPools: new Map(),
    swingIndices: new Map(),
    checklistAtr: new Map(),
    liquiditySweeps: new Map(),
  };
}

const MAX_PIPELINE_CACHE_ENTRIES = 256;
function setBounded<K, V>(cache: Map<K, V>, key: K, value: V): void {
  cache.set(key, value);
  if (cache.size > MAX_PIPELINE_CACHE_ENTRIES) {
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
    setupQuality: classifySetupQuality({ modules: res.confluence.modules, poiStatus: res.poi.status, ltfTrigger: res.ltfTrigger ?? "NONE", setupState: res.setupState, score: total, threshold: res.confluence.threshold }),
    winRateProjection: Math.min(95, 40 + total * 0.55),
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

function buildInstitutionalPOI(candles: Candle[], direction: Direction): POI {
  const label = direction === "LONG" ? "Protected Low" : "Protected High";
  const instOBs = detectInstitutionalOBs(candles, direction);
  // Pick the most recent valid institutional OB; taps do not consume it, boundary invalidation does.
  const validOB = instOBs.filter((o) => o.isValid && !o.isSpent).at(-1);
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
  const hasNativeMtf = (input.mtfCandles?.length ?? 0) >= 30;
  const hasNativeHtf = (input.htfCandles?.length ?? 0) >= 30;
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
    const cachedBias = profileStage(input, "biasResolution", () =>
      resolveBias(views.htf, views.mtf, mode, { mtf: matrix.mtf, htf: matrix.htf }),
    );
    const continuationCandles = hasNativeHtf ? views.htf : [];
    const continuationRanges: Record<Direction, ReturnType<typeof resolveContinuationReentryDealingRangeBounds>> = {
      LONG: resolveContinuationReentryDealingRangeBounds(continuationCandles, "LONG"),
      SHORT: resolveContinuationReentryDealingRangeBounds(continuationCandles, "SHORT"),
    };
    structure = {
      bias: cachedBias,
      extremePois: {
        LONG: profileStage(input, "institutionalOBDetection", () => buildInstitutionalPOI(views.htf, "LONG")),
        SHORT: profileStage(input, "institutionalOBDetection", () => buildInstitutionalPOI(views.htf, "SHORT")),
      },
      extremeOrigin: "HTF",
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
      extLevels: profileStage(input, "protectedLevelValidation", () =>
        views.htf.length >= 30 ? validateExternalProtectedLevels(views.htf) : { engineered: [] },
      ),
      marketRegime: classifyMarketRegime({
        htfCandles: views.htf,
        mtfCandles: views.mtf,
        htfBias: cachedBias.htfBias,
        mtfBias: cachedBias.mtfBias ?? "RANGING",
      }),
      continuationRanges,
      continuationPois: {
        LONG: continuationRanges.LONG
          ? buildContinuationInstitutionalPOI(continuationCandles, "LONG", continuationRanges.LONG.startTs)
          : null,
        SHORT: continuationRanges.SHORT
          ? buildContinuationInstitutionalPOI(continuationCandles, "SHORT", continuationRanges.SHORT.startTs)
          : null,
      },
    };
    if (input.structureCache) setBounded(input.structureCache.structures, structureKey, structure);
  }

  // ---- STEP 1: HTF bias (+ counter-trend exception handler) ----------------
  const bias = structure.bias;
  // The selected matrix bias is the sole directional source for this strategy.
  const direction = bias.direction;
  const continuationRangeCandidate = structure.continuationRanges[direction];
  const continuationPoi = structure.continuationPois[direction];
  const useContinuationTrade2 = continuationRangeCandidate != null && continuationPoi != null;
  const marketRegime = structure.marketRegime;

  // ---- Checklist timeframe: 1H by default; 80/20 HTF extreme → 4H (B) / 1D (C) ----
  const tfMap: Record<string, Candle[]> = {
    [matrix.mtf]: views.mtf,
    [matrix.htf]: views.htf,
  };
  const pdArrayFor = (timeframe: string, candles: Candle[]): PDEngineResult | null => {
    const key = `${structureKey}|${timeframe}`;
    if (input.structureCache?.pdArrays.has(key)) return input.structureCache.pdArrays.get(key) ?? null;
    const result = profileStage(input, "pdArrayEngine", () => runPDArrayEngine(candles.slice(-500)));
    if (input.structureCache) setBounded(input.structureCache.pdArrays, key, result);
    return result;
  };
  const matrixPd = profileStage(input, "matrixPDResolution", () => resolveMatrixPD(matrix.name, last.close, tfMap, pdArrayFor));
  const extRange = (c?: Candle[]) => {
    if (!c || c.length < 30) return undefined;
    const r = pdArrayFor(matrix.htf, c);
    return r ? { high: r.state.highestHigh, low: r.state.lowestLow } : undefined;
  };
  // Matrix-native checklist TF: MTF by default, HTF at the 80/20 extreme of the HTF range.
  const checklistTf = profileStage(input, "checklistTimeframeSelection", () => getChecklistTargetTimeframe(matrix.name, last.close, { htfRange: extRange(views.htf) }));
  const ckRaw = tfMap[checklistTf];
  // Fallback keeps the previous LTF behaviour when the native TF buffer is too thin.
  const hasNativeChecklist = !!ckRaw && ckRaw.length >= 30;
  const ck = hasNativeChecklist ? ckRaw! : ltfCandles;
  const checklistAtrKey = hasNativeChecklist ? `${structureKey}|checklistAtr|${checklistTf}` : undefined;
  const cachedChecklistAtr = checklistAtrKey ? input.structureCache?.checklistAtr.get(checklistAtrKey) : undefined;
  const ckAtr = cachedChecklistAtr ?? profileStage(input, "checklistATR", () => atr(ck, 14));
  if (checklistAtrKey && cachedChecklistAtr === undefined && input.structureCache) {
    setBounded(input.structureCache.checklistAtr, checklistAtrKey, ckAtr);
  }

  const checklistPoolKey = ckRaw && ckRaw.length >= 30 ? `${structureKey}|checklistPools|${checklistTf}` : undefined;
  const cachedChecklistPools = checklistPoolKey ? input.structureCache?.liquidityPools.get(checklistPoolKey) : undefined;
  const pools = cachedChecklistPools ?? profileStage(input, "liquidityPools", () => buildLiquidityPools(ck));
  if (checklistPoolKey && !cachedChecklistPools && input.structureCache) {
    setBounded(input.structureCache.liquidityPools, checklistPoolKey, pools);
  }
  markProfilePhase("phase.structureAndMarketPrep");

    // ---- STEP 2: One protected POI source — matrix HTF only ----------------
  // No MTF decisional POI is constructed, selected, or used as a fallback.
  const extremeOrigin = "HTF" as const;
  // Trade 2 must use a fresh institutional OB formed inside its own re-entry leg.
  // If no such OB exists, keep the original Trade 1 POI/range path instead.
  const extremePoi = useContinuationTrade2 ? continuationPoi! : structure.extremePois[direction];

  const tfCandles: Record<string, Candle[]> = { [matrix.ltf]: ltfCandles, [matrix.mtf]: views.mtf };
  const feedsFor = (t: POITrack) => idmTrackingTimeframes(matrix, t).map((tf) => ({ tf, candles: tfCandles[tf] ?? [] }));

  // Evaluate every valid HTF POI family independently for Setup 1. Setup 2
  // deliberately retains its existing protected-level / OB-specific lifecycle.
  const extLevels = structure.extLevels;
  const setup1Candidates = structure.structuralCandidates[direction]
    .map((candidate) => {
      const activationTs = candidate.kind === "MITIGATION_BLOCK"
        ? candidate.block.retestedAtTs
        : candidate.ts;
      const candidatePoi: POI = {
        ob: {
          high: candidate.high,
          low: candidate.low,
          mid: (candidate.high + candidate.low) / 2,
          direction,
          ts: activationTs,
        },
        status: "VALID_PROTECTED",
        label: direction === "LONG" ? "Protected Low" : "Protected High",
      };
      return {
        candidate,
        activationTs,
        poi: candidatePoi,
        evaluation: evaluateSetup1(feedsFor("EXTREME"), candidatePoi, direction),
      };
    })
    .sort((a, b) => b.activationTs - a.activationTs);
  // Prefer the newest candidate that independently completes Setup 1. If none
  // completes, retain the original institutional POI path and its diagnostics.
  const selectedSetup1Candidate = setup1Candidates.find(
    (item) => item.evaluation.state === "AWAITING_LTF_CONFIRMATION",
  );
  const extS1 = profileStage(input, "setup1Evaluation", () =>
    selectedSetup1Candidate?.evaluation ?? evaluateSetup1(feedsFor("EXTREME"), extremePoi, direction),
  );
  const setup1Poi = selectedSetup1Candidate?.poi ?? extremePoi;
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
  const sweepKey = hasNativeChecklist ? `${structureKey}|liquiditySweep|${checklistTf}|${direction}` : undefined;
  const cachedSweep = sweepKey ? input.structureCache?.liquiditySweeps.get(sweepKey) : undefined;
  const sweep = cachedSweep ?? profileStage(input, "liquiditySweep", () => detectLiquiditySweep(ck, direction));
  if (sweepKey && !cachedSweep && input.structureCache) {
    setBounded(input.structureCache.liquiditySweeps, sweepKey, sweep);
  }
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
  // Setup 1 SCOB can substitute for CHoCH only when confirmed LTF structure aligns with the POI.
  const ltfStructuralBias = profileStage(input, "ltfStructuralBias", () => structuralBias(ltfCandles, matrix.ltf));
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
  } else if (setupReady && conservativeObTappedForScob && !setup2PoiInvalidated &&
      (chochQualified || (setupModel === "SETUP_1_INDUCED_OB" && ltfStructuralBias.dir === poi.ob.direction)) &&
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

  // Anchor the stop to the actual LTF trigger reaction candle, not the
  // distant HTF POI perimeter or an unrelated earlier POI tap. CHoCH uses its
  // body-close confirmation candle; SCOB uses its C2 sweep/reaction candle.
  const triggerReactionCandle = ltfTrigger === "CHOCH"
    ? (choch.index != null ? ltfCandles[choch.index] : undefined)
    : ltfTrigger === "SCOB"
      ? scob.candle2
      : undefined;
  const ltfReactionExtreme = triggerReactionCandle
    ? (direction === "LONG" ? triggerReactionCandle.low : triggerReactionCandle.high)
    : undefined;
  const hasLtfReactionAnchor = ltfReactionExtreme != null &&
    Number.isFinite(ltfReactionExtreme) && ltfReactionExtreme > 0;
  const safeAnchorSource = hasLtfReactionAnchor
    ? "LTF_POI_REACTION_EXTREME" as const
    : "NO_ACTIVE_POI_TAP" as const;
  // A missing trigger candle must never silently move the stop back to the
  // HTF POI perimeter. The trigger/POI gates should make this unreachable.
  const safeAnchor = hasLtfReactionAnchor
    ? ltfReactionExtreme!
    : direction === "LONG" ? poi.ob.low : poi.ob.high;

  // The ATR + spread buffer is applied outside the exact last-tap wick extreme.
  // Keep only directional separation from the selected entry; do not widen the
  // stop to an unrelated historical protected swing or the far POI boundary.
  const protectedStopRecord = direction === "LONG" ? levels.protectedLow : levels.protectedHigh;
  const protectedStopLevel = protectedStopRecord?.price;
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
  const htfPoolKey = `${structureKey}|htfStopPools`;
  const cachedHtfPools = input.structureCache?.liquidityPools.get(htfPoolKey);
  const htfPools = cachedHtfPools ?? profileStage(input, "htfStopLiquidityBuild", () => buildLiquidityPools(views.htf));
  if (!cachedHtfPools && input.structureCache) {
    setBounded(input.structureCache.liquidityPools, htfPoolKey, htfPools);
  }
  const unsweptBeyond = profileStage(input, "htfStopLiquidityFilter", () =>
    unsweptPoolsBeyondSL(htfPools, stopLoss, direction),
  );
  const unsweptCount = unsweptBeyond.length;

  // ---- Premium / discount & Dealing Range: anchored to the current SL position ----
  const fibSource = views.mtf.length >= 30 ? views.mtf : ltfCandles;
  const fibWindow = fibSource.slice(-50);
  const pd = matrixPd?.pd ?? profileStage(input, "pdArrayEngine", () => runPDArrayEngine(fibSource.slice(-500)));
  const pdOk = !!pd && Number.isFinite(pd.state.highestHigh) && Number.isFinite(pd.state.lowestLow)
    && pd.state.highestHigh > pd.state.lowestLow;
  const macroHigh = matrixPd ? matrixPd.resolution.externalHigh : pdOk ? pd!.state.highestHigh : Math.max(...fibWindow.map((c) => c.high));
  const macroLow = matrixPd ? matrixPd.resolution.externalLow : pdOk ? pd!.state.lowestLow : Math.min(...fibWindow.map((c) => c.low));
  // Protected pivots are paired directionally; unrelated or out-of-order levels
  // must not silently become a dealing range.
  const protectedHighLevel = structure.extLevels.protectedHigh;
  const protectedLowLevel = structure.extLevels.protectedLow;
  const resolvedRange = resolveDealingRangeBounds(
    direction,
    last.close,
    protectedHighLevel,
    protectedLowLevel,
    macroHigh,
    macroLow,
  );
  // If protected/macro bounds are unusable, derive the fallback strictly from
  // real candle highs/lows. Prefer the MTF window only when it contains price;
  // otherwise use the LTF window, which includes the current closed candle.
  const observedRange =
    resolveObservedDealingRangeBounds(last.close, fibWindow, macroHigh, macroLow) ??
    resolveObservedDealingRangeBounds(last.close, ltfCandles.slice(-50), NaN, NaN);
  // Trade 2 gets its own HTF re-entry range: the complete candle high/low envelope
  // from the preceding directional BOS through the current continuation leg.
  // Trade 1 retains the existing protected/macro/observed dealing-range resolution.
  const continuationRange = useContinuationTrade2 ? continuationRangeCandidate : null;
  const activeRange = continuationRange ?? resolvedRange ?? observedRange;
  if (!activeRange) {
    throw new DealingRangeUnavailableError();
  }
  let swingHigh = activeRange.high;
  let swingLow = activeRange.low;
  let pdSource = activeRange.source;

  if ((poiTrack as POITrack) === "DECISIONAL") {
    const decisionalRange = resolveObservedDealingRangeBounds(last.close, fibWindow, NaN, NaN);
    if (decisionalRange) {
      swingHigh = decisionalRange.high;
      swingLow = decisionalRange.low;
      pdSource = "MTF decisional dealing range";
    }
  }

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
  const premiumDiscountAligned = isPremiumDiscountAligned(direction, fibValid, entryZone);

    // ---- Targets: Decisional → MTF swing / local leg · Extreme → External Dealing Range / Pools -----
  const tpSource = (poiTrack as POITrack) === "DECISIONAL" ? views.mtf : views.htf;
  const riskAmount = Math.abs(entryB - stopLoss);
  const hasNativeTargetHistory = tpSource.length >= 30;
  const targetStructure = hasNativeTargetHistory ? tpSource : views.mtf;
  const targetTimeframe = hasNativeTargetHistory
    ? ((poiTrack as POITrack) === "DECISIONAL" ? matrix.mtf : matrix.htf)
    : matrix.mtf;
  const targetSwingKey = `${structureKey}|targetSwings|${targetTimeframe}`;
  const cachedTargetSwings = input.structureCache?.swingIndices.get(targetSwingKey);
  const targetSwings = cachedTargetSwings ?? profileStage(input, "targetSwingDetection", () =>
    findSwings(targetStructure.slice(-Math.min(targetStructure.length, 200))));
  if (!cachedTargetSwings && input.structureCache) {
    setBounded(input.structureCache.swingIndices, targetSwingKey, targetSwings);
  }
  const swingTarget = profileStage(input, "majorSwingTarget", () =>
    majorSwingTarget(targetStructure, entryB, direction, targetSwings));
  // Build pools on the target's own native structure timeframe (MTF for DECISIONAL,
  // HTF for EXTREME), not on the unrelated checklist timeframe.
  const targetPoolKey = `${structureKey}|targetPools|${targetTimeframe}`;
  const cachedTargetPools = input.structureCache?.liquidityPools.get(targetPoolKey);
  const targetPools = cachedTargetPools ?? profileStage(input, "targetLiquidityPools", () => buildLiquidityPools(targetStructure));
  if (!cachedTargetPools && input.structureCache) {
    setBounded(input.structureCache.liquidityPools, targetPoolKey, targetPools);
  }
  const structuralCandidates = direction === "LONG"
    ? [
        { price: macroHigh, source: "DEALING_RANGE" as const },
        { price: swingHigh, source: "STRUCTURAL_SWING" as const },
        { price: swingTarget ?? NaN, source: "STRUCTURAL_SWING" as const },
      ]
    : [
        { price: macroLow, source: "DEALING_RANGE" as const },
        { price: swingLow, source: "STRUCTURAL_SWING" as const },
        { price: swingTarget ?? NaN, source: "STRUCTURAL_SWING" as const },
      ];
  // Never skip a nearer unswept opposing pool just because it is closer than a
  // reward threshold. The backtester should reject inadequate reward, not reach
  // through real liquidity to manufacture a larger R multiple.
  const selectedTarget = selectDirectionalTp2(targetPools, structuralCandidates, entryB, direction);
  const fallbackDistance = Math.max(riskAmount * 2, atr14 * 3);
  const tp2 = selectedTarget?.price ??
    (direction === "LONG" ? entryB + fallbackDistance : entryB - fallbackDistance);
  const tp2Source = selectedTarget?.source ?? "ATR_FALLBACK";
  // Preserve the existing internal TP1 scale-out, capped at 1.5R.
  const tp1 = direction === "LONG"
    ? Math.min(entryB + (tp2 - entryB) * 0.6, entryB + riskAmount * 1.5)
    : Math.max(entryB - (entryB - tp2) * 0.6, entryB - riskAmount * 1.5);
  const targetAudit = {
    tp1Source: "INTERNAL_SCALE" as const,
    tp2Source,
    targetTimeframe,
    targetLiquidityTs: selectedTarget?.liquidityTs,
    targetLiquidityPrice: selectedTarget?.source === "UNSWEPT_LIQUIDITY" ? selectedTarget.price : undefined,
    availableOpposingPools: targetPools.filter((pool) =>
      pool.side === (direction === "LONG" ? "BSL" : "SSL") && !pool.swept &&
      (direction === "LONG" ? pool.price > entryB : pool.price < entryB),
    ).length,
  };
  markProfilePhase("phase.riskAndTargets");

  const volMA5 = ck.slice(-6, -1).reduce((a, c) => a + c.volume, 0) / 5;
  const volumeOK = ck[ck.length - 1].volume >= volMA5 * (input.volumeMultiplier ?? 1);

  const killzone = detectKillzone(last.ts);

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
      passed: bias.counterTrendAllowed ||
        (bias.htfBias !== "RANGING" ? bias.htfBias === direction : bias.mtfBias === direction),
      detail: bias.counterTrendAllowed
        ? `${bias.htfBias} ${matrix.htf} · counter-trend ${direction} unlocked from ${matrix.mtf}`
        : bias.htfBias === "RANGING"
        ? bias.mtfBias === direction
          ? `${bias.htfReason} — trading ${matrix.mtf} internal range ${direction}`
          : `${bias.htfReason} — no directional mandate`
        : `${bias.htfReason} → HTF ${direction} authorized (MTF alignment optional)`,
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
      passed: poi.status === "VALID_PROTECTED" && loadingZonePassed,
      detail: poi.status !== "VALID_PROTECTED"
        ? "no protected zone"
        : !loadingZonePassed && !liveInReach && input.requirePoiReach !== false
        ? "Price departed beyond POI striking distance"
        : `${setupModel === "NONE" ? "Setup pending" : setupModel === "SETUP_1_INDUCED_OB" ? "Setup 1 · Induced OB" : "Setup 2 · Liquidity Raid"} · ${setupState} · ${setupDetail}`,
    },
    {
      key: "premium_discount",
      label: direction === "LONG" ? "Discount entry (< 0.50 fib)" : "Premium entry (> 0.50 fib)",
      passed: premiumDiscountAligned,
      detail: `Market ${(marketFib * 100).toFixed(0)}% (${marketZone}) · Entry ${(entryFib * 100).toFixed(0)}% · ${poiTrack} ${pdSource}${dealingRange.inOTE ? " · OTE (61.8%–78.6%)" : ""}${pdOk ? ` · PD ${matrixPd?.resolution.activeTimeframe ?? "range"}${matrixPd?.resolution.isOverridden ? " (80/20 override)" : ""} · ${pd!.state.activeArrays.length} arrays` : ""}`,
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
    rr: risk > 0 ? Math.abs(tp2 - entryB) / risk : 0,
  };

  const failureReasons: string[] = [];
  if (!checklist[0].passed) failureReasons.push(`${matrix.htf} is ranging — the whales haven't picked a side. We wait.`);
  if (!checklist[1].passed) failureReasons.push("The whales haven't raided the honey pot yet. We are staying in the boat.");
  if (!checklist[2].passed) failureReasons.push("CHoCH did not break the pre-raid level");
  if (!premiumDiscountAligned) failureReasons.push(direction === "LONG" ? "Entry and live market must align with discount" : "Entry and live market must align with premium");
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
    inducement: {
      price: setupModel === "SETUP_1_INDUCED_OB" && setup1.idm ? setup1.idm : (poi.inducementPrice ?? 0),
      state: (setupModel === "SETUP_1_INDUCED_OB" ? setup1.state === "AWAITING_LTF_CONFIRMATION" : sweep.swept) ? "swept" : "pending",
    },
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
    winRateProjection: Math.min(95, 40 + confluence.total * 0.55),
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
