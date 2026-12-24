import type { AnalysisResult, Candle, Mode, TimeframeMatrix } from "./types";
import { createPipelineStructureCache, processSMCStream, type PipelineStructureCache } from "./pipeline";
import { CONFLUENCE_THRESHOLD } from "./confluence";
import { createConfluenceDiagnostics, isCoreSMCShadowCandidate, recordConfluenceEvaluation } from "./backtest-confluence-diagnostics";
import { ROUND_TRIP_FEE, estimatedSpread, setup2ConfirmationFollowsRaid } from "./institutional";
import { DealingRangeUnavailableError } from "./institutional-dealing-range";
import { buildEmpiricalCalibrationReport, type EmpiricalCalibrationReport } from "./empirical-calibration";

export type ExitReason = "SL" | "TP1" | "TP2" | "BE_AFTER_TP1" | "TIMEOUT";

export interface BacktestTrade {
  ts: number;
  /** Signal cutoff and actual outcome-resolution timestamps for leakage-safe calibration. */
  signalTs?: number;
  resolvedTs?: number;
  direction: "LONG" | "SHORT";
  /** Always the order-block mean threshold — the engine never fills anywhere else. */
  entry: number;
  sl: number;
  tp1: number;
  tp: number;
  exit: number;
  outcome: "WIN" | "LOSS";
  /** Which level actually resolved the trade. */
  exitReason: ExitReason;
  /** True when price traded through TP1 at any point, even if the trade ended elsewhere. */
  tp1Touched: boolean;
  /** True when the trade was closed AT TP1 (M5 / M30 fast-target rule). */
  hitTP1: boolean;
  /** Always false: trades are no longer force-closed by a holding timeout. */
  timedOut: boolean;
  /** True when TP1 was banked but the remaining runner had no later SL/TP2 resolution in the available data. */
  runnerOpen?: boolean;
    /** True when the OB was never re-tapped after the CHoCH but price ran straight to target. */
  unfilledRunner: boolean;
  r: number;
  pnlR?: number;
  barsHeld?: number;
  ltfModel?: "SCOB" | "CHOCH_FVG" | "NONE";
  htfBias?: string;
  marketRegime?: AnalysisResult["marketRegime"];
  biasTimeframe?: string;
  poiTrack?: string;
  poiStatus?: string;
  confluence?: number;
  atrAtEntry?: number;
  entryDistanceAtr?: number;
  /** Stop distance in the matrix-routed ATR used to construct the stop. */
  stopDistanceAtr?: number;
  /** Same stop distance expressed in LTF ATR for cross-timeframe diagnostics. */
  stopDistanceLtfAtr?: number;
  stopAtrTimeframe?: import("./types").Timeframe;
  grossTargetR?: number;
  targetDistanceAtr?: number;
  frictionR?: number;
  tp1PartialR?: number;
  realizedGrossR?: number;
}

/** Stable identity for a qualified setup lifecycle. A new POI or new sweep creates a new identity. */
export function setupLifecycleKey(input: {
  direction: "LONG" | "SHORT";
  setup2: boolean;
  poiTs: number;
  poiHigh: number;
  poiLow: number;
  sweepTs?: number;
  sweepTimeframe?: string;
  sweepLevel?: number;
  setup2ProtectedLevelTs?: number;
  setup2RaidTs?: number;
  setup1IdmTs?: number;
  setup1SweepTs?: number;
  setup1IdmTf?: string;
}): string {
  const price = (value: number | undefined) => value == null ? "na" : value.toPrecision(10);
  if (input.setup2) {
    return `${input.direction}|SETUP2|${input.setup2ProtectedLevelTs ?? "na"}|${input.setup2RaidTs ?? "na"}`;
  }
  return [
    input.direction, "SETUP1",
    input.poiTs, price(input.poiHigh), price(input.poiLow),
    input.setup1IdmTf ?? input.sweepTimeframe ?? "na",
    input.setup1IdmTs ?? "na",
    input.setup1SweepTs ?? input.sweepTs ?? "na",
    price(input.sweepLevel),
  ].join("|");
}

export interface BacktestSetupDiagnostic {
  ts: number;
  direction: "LONG" | "SHORT";
  trigger: "SCOB" | "CHOCH";
  poiTs: number;
  confluence: number;
  setupQuality?: AnalysisResult["setupQuality"];
  entry: number;
  sl: number;
  tp1: number;
  tp: number;
  entryDistanceAtr?: number;
  stopDistanceAtr?: number;
  grossTargetR?: number;
  targetDistanceAtr?: number;
  targetAudit?: AnalysisResult["targetAudit"];
  frictionR?: number;
  status: "PENDING" | "REJECTED_INVALID_RISK" | "REJECTED_ENTRY_DISTANCE" | "REJECTED_STOP_GEOMETRY" | "REJECTED_TARGET_REWARD" | "REJECTED_FRICTION" | "REJECTED_DIRECTIONAL_GEOMETRY" | "NO_FILL" | "UNFILLED_RUNNER" | "SETUP2_INVALIDATED" | "TRADED";
  detail?: string;
  fillTs?: number;
  exitReason?: ExitReason;
  /** Signal-generation context captured at the exact historical evaluation cutoff. */
  htfBias?: string;
  mtfBias?: string;
  biasTimeframe?: string;
  biasReason?: string;
  counterTrendAllowed?: boolean;
  counterTrendReason?: string;
  poiTrack?: string;
  poiOrigin?: string;
  poiLabel?: string;
  setupModel?: string;
  setupState?: string;
  sweep?: { swept: boolean; timeframe?: string; level?: number; price?: number; index?: number; preRaidMinor?: number; message: string; candle?: { ts: number; open: number; high: number; low: number; close: number } };
  choch?: { valid: boolean; direction?: string; ts?: number; preRaidLevel?: number; validationType: string; message: string };
  scob?: {
    phase: string;
    reason: string;
    candle1Ts?: number;
    candles?: Array<{ label: "C1" | "C2" | "C3" | "C4"; ts: number; open: number; high: number; low: number; close: number }>;
  };
  /** Setup 1 lifecycle evidence; diagnostic only, never used to gate an order. */
  setup1Lifecycle?: {
    poiAgeBars: number;
    poiKey: string;
    inducementTs?: number;
    inducementLevel?: number;
    sweepTs?: number;
    poiTapTs?: number;
    sweepTimeframe?: string;
    sweepKey?: string;
    stopBeyondProtectedLevel?: boolean;
  };
  /** Exact protected-level/raid chronology used by Setup 2 at this signal cutoff. */
  setup2?: { protectedLevel?: number; protectedLevelTs?: number; raidTs?: number; raidExtreme?: number; raidCandle?: { ts: number; open: number; high: number; low: number; close: number } };
  checklist?: { key: string; label: string; passed: boolean; detail: string }[];
  confluenceModules?: { key: string; label: string; points: number; max: number; passed: boolean; detail: string }[];
  stopAtrTimeframe?: string;
  stopAudit?: {
    anchorPrice: number;
    anchorSource: string;
    atrBuffer: number;
    spreadBuffer: number;
    totalBuffer: number;
    protectedLevel?: number;
    protectedLevelTs?: number;
    protectedLevelIndex?: number;
    protectedLevelAgeBars?: number;
    protectedLevelTimeframe?: string;
    poiOriginTs?: number;
    protectedLevelAfterPoi?: boolean;
    protectedLevelDistanceFromPoi?: number;
    protectedLevelDistanceFromEntry?: number;
    stopBeyondProtectedLevel: boolean | null;
    stopDistanceFromProtectedLevel?: number;
  };
  atrAtSignal?: number;
  exit?: number;
  realizedR?: number;
  barsHeld?: number;
  tp1Touched?: boolean;
}

export interface BacktestResult {
  trades: BacktestTrade[];
  winRate: number;
  profitFactor: number;
  totalTrades: number;
  avgR: number;
  equityCurve: { ts: number; equity: number }[];
  /** Candles scored by the full checklist. */
  signalsScored: number;
  /** Historical candles skipped because no observed dealing range could be established. */
  skippedDealingRangeCandles?: number;
  /** Scored candles that passed the Core SMC 35-point gate and execution gates. */
  qualifiedSignals: number;
  /** Qualified signals rejected before entry (score, geometry or non-finite risk). */
  filteredSetups: number;
  /** Qualified setups whose OB limit entry was never traded through. */
  noFillSetups: number;
  slHits: number;
  /** Trades closed AT TP1 (M5 / M30 timeframes). */
  tp1Hits: number;
  /** Trades that traded through TP1 at any point during the hold. */
  tp1Touches: number;
  tp2Hits: number;
    /** Trades force-closed at market after the holding window expired. */
  timedOutTrades: number;
  /** Setups that never re-tapped the OB yet reached target without hitting SL (counted as wins). */
  unfilledRunners: number;
  winningTrades?: number;
  losingTrades?: number;
  rejectedHtfBias?: number;
  rejectedDuplicateSetup?: number;
  rejectedInvalidRisk?: number;
  rejectedDirectionalGeometry?: number;
  rejectedPoi?: number;
  rejectedPrematureLtf?: number;
  rejectedEntryDistance?: number;
  rejectedStopGeometry?: number;
  rejectedTargetReward?: number;
  rejectedFriction?: number;
  rejectedConfluence?: number;
  rejectedPoiTap?: number;
  confluenceScoreSum?: number;
  confluenceScoreMax?: number;
  confluenceModules?: Record<string, { passed: number; failed: number; points: number }>;
  /** Per-module, score-distribution and checklist failure counts across every scored candle. */
  confluenceDiagnostics?: ReturnType<typeof createConfluenceDiagnostics>;
  /** Counterfactual Strict-mode outcomes for below-threshold candles where Core SMC passed. */
  coreSMCShadow?: {
    candidateEvaluations: number;
    qualifiedSetups: number;
    trades: number;
    wins: number;
    losses: number;
    noFills: number;
    winRate: number;
    netR: number;
    avgR: number;
  };
  /** First 50 unique qualified setups with their exact execution-stage outcome. */
  setupDiagnostics?: BacktestSetupDiagnostic[];
  /** Walk-forward empirical calibration; absent/insufficient means no probability is published. */
  empiricalCalibration?: EmpiricalCalibrationReport;
  /** Aggregate milliseconds spent in profiled SMC stages across all evaluated candles. */
  smcProfile?: Record<string, number>;
}

export interface BacktestOptions {
  symbol: string;
  matrix: TimeframeMatrix;
  mode: Mode;
  candles: Candle[];
  /** Native MTF candles so each historical step is scored with live-equivalent inputs. */
  mtfCandles?: Candle[];
  /** Native HTF candles so each historical step is scored with live-equivalent inputs. */
  htfCandles?: Candle[];
  window?: number;
  step?: number;
  /** BTC candles for the Two-Tier BTC modifier (altcoins only); sliced to each step's cutoff. */
  btc?: import("./btc-context").BTCCandles;
  /** Candles allowed for the OB limit entry to fill before the setup is abandoned. */
  fillWindow?: number;
  /** @deprecated Trades are no longer force-closed by a holding window. */
  holdWindow?: number;
  /** Asset class for the spread estimate. */
  assetType?: string;
  maxEntryDistanceAtr?: number;
  minStopDistanceAtr?: number;
  minNetTargetR?: number;
  maxFrictionShareOfTarget?: number;
  tp1ScaleOutPct?: number;
  requirePoiReach?: boolean;
  /** Optional strict MTF agreement filter; omitted means MTF mismatch does not block. */
  requireMtfAlignment?: boolean;
  /** Shared structural cache for identical historical snapshots across comparison passes. */
  structureCache?: PipelineStructureCache;
  /** Diagnostic-only run: evaluate sub-threshold candles only when Core SMC passed. Never used by live execution. */
  shadowCoreSMCOnly?: boolean;
  /** Diagnostic-only run qualifying solely on the 35-point Core SMC module. */
  coreSMCOnly?: boolean;
}

/** Median bar interval of a series, used to know when a higher-timeframe bar has CLOSED. */
export function barInterval(candles: Candle[]): number {
  if (candles.length < 3) return 0;
  const diffs: number[] = [];
  for (let i = 1; i < Math.min(candles.length, 50); i++) diffs.push(candles[i].ts - candles[i - 1].ts);
  diffs.sort((a, b) => a - b);
  return diffs[diffs.length >> 1] ?? 0;
}

/**
 * Higher-timeframe candles that had fully CLOSED at `cutoff`.
 * Timestamp-only filtering leaked the still-forming bar (a 1D bar opened this morning) into
 * the historical bias — that is look-ahead. Binary search keeps this O(log n) per step.
 */
export function closedUpTo(candles: Candle[] | undefined, cutoff: number, knownInterval?: number): Candle[] | undefined {
  if (!candles?.length) return undefined;
  const interval = knownInterval ?? barInterval(candles);
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    // A bar is usable only once its close time (open + interval) is at or before the cutoff.
    if (candles[mid].ts + interval <= cutoff + 1) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? candles.slice(0, lo) : undefined;
}

/**
 * Monotonic closed-prefix cursor for historical backtests. Supporting feeds are
 * timestamp-sorted and each backtest cutoff only moves forward, so append newly
 * closed candles once instead of binary-searching and copying the entire prefix
 * on every evaluation. The returned prefix is consumed synchronously by the
 * pipeline; callers must not retain or mutate it.
 */
function createClosedPrefixCursor(candles: Candle[] | undefined, interval: number) {
  let next = 0;
  const prefix: Candle[] = [];
  return (cutoff: number): Candle[] | undefined => {
    if (!candles?.length) return undefined;
    while (next < candles.length && candles[next].ts + interval <= cutoff + 1) {
      prefix.push(candles[next]);
      next++;
    }
    return prefix.length ? prefix : undefined;
  };
}

export function runBacktest(opts: BacktestOptions): BacktestResult {
  const { matrix, mode, symbol } = opts;
  // Drop the still-forming LTF bar: structure must only ever see CLOSED candles.
  const candles = closedUpTo(opts.candles, Date.now()) ?? opts.candles;
  // Compute each supporting stream's bar interval once. Re-sorting the same first 49
  // timestamp deltas on every historical step was redundant CPU work, especially on M5.
  const mtfInterval = opts.mtfCandles ? barInterval(opts.mtfCandles) : 0;
  const htfInterval = opts.htfCandles ? barInterval(opts.htfCandles) : 0;
  const ltfInterval = barInterval(candles);
  const btcMacroInterval = opts.btc ? barInterval(opts.btc.macro) : 0;
  const btcInterInterval = opts.btc ? barInterval(opts.btc.inter) : 0;
  const btcMicroInterval = opts.btc ? barInterval(opts.btc.micro) : 0;
  // Every historical cutoff advances monotonically. Maintain one append-only
  // closed prefix per supporting stream to avoid repeatedly copying all prior
  // MTF/HTF/BTC candles at every LTF evaluation.
  const closedMtfAt = createClosedPrefixCursor(opts.mtfCandles, mtfInterval);
  const closedHtfAt = createClosedPrefixCursor(opts.htfCandles, htfInterval);
  const closedBtcMacroAt = createClosedPrefixCursor(opts.btc?.macro, btcMacroInterval);
  const closedBtcInterAt = createClosedPrefixCursor(opts.btc?.inter, btcInterInterval);
  const closedBtcMicroAt = createClosedPrefixCursor(opts.btc?.micro, btcMicroInterval);
  // Evaluate EVERY closed candle: a step > 1 skips most qualified setups outright.
  const window = opts.window ?? 200;
  const step = opts.step ?? 1;
  const fillWindow = opts.fillWindow ?? 30;
  const trades: BacktestTrade[] = [];
  const setupDiagnostics: BacktestSetupDiagnostic[] = [];
  const structureCache = opts.structureCache ?? createPipelineStructureCache(4096);
  const smcProfile: Record<string, number> = {};
  const equityCurve: { ts: number; equity: number }[] = [];
  let equity = 0;
  let scored = 0;
  let skippedDealingRangeCandles = 0;
  let qualified = 0;
  let filtered = 0;
  let noFill = 0;
  let timedOut = 0;
  let unfilledRunners = 0;
  let rejectedHtfBias = 0;
  let rejectedDuplicateSetup = 0;
  let rejectedInvalidRisk = 0;
  let rejectedDirectionalGeometry = 0;
  let rejectedPoi = 0;
  let rejectedPrematureLtf = 0;
  let rejectedEntryDistance = 0;
  let rejectedStopGeometry = 0;
  let rejectedTargetReward = 0;
  let rejectedFriction = 0;
  let rejectedConfluence = 0;
  let rejectedPoiTap = 0;
  let confluenceScoreSum = 0;
  let confluenceScoreMax = 0;
  const confluenceModules: Record<string, { passed: number; failed: number; points: number }> = {};
  const confluenceDiagnostics = createConfluenceDiagnostics();
  // One position at a time: the slot is released only after SL/TP2 resolves the filled trade.
  let busyUntil = -1;
  // The same setup re-prints on every candle until price reaches it. Count each distinct
  // direction/entry/stop combination once so the counters describe setups, not candles.
  const seenSetups = new Set<string>();
  // An HTF POI/OB can authorize one completed setup lifecycle only.
  const consumedPoiKeys = new Set<string>();
  // Entry distance remains reported, but does not reject historical fills.
  const maxEntryDistanceAtr = opts.maxEntryDistanceAtr ?? Infinity;
  const minStopDistanceAtr = opts.minStopDistanceAtr ?? 0.5;
  const minNetTargetR = opts.minNetTargetR ?? 1;
  const maxFrictionShareOfTarget = opts.maxFrictionShareOfTarget ?? 0.15;
  const tp1ScaleOutPct = Math.min(0.9, Math.max(0.1, opts.tp1ScaleOutPct ?? 0.5));
  // Matrix A/B execute on M5: the fast tier banks the full position at TP1.
  // M15 matrices retain the configured TP1 partial and manage the runner to TP2/SL.
  const bankAtTp1 = matrix.ltf === "M5";
  /**
   * Friction model: LONG fills at the ask (entry + spread/2) and exits at the bid (exit − spread/2),
   * SHORT mirrored; plus a flat 4 bps round-trip fee on notional. Returned in R.
   */
  const frictionR = (entry: number, risk: number, spread: number) => (spread + entry * ROUND_TRIP_FEE) / risk;

  for (let i = window; i < candles.length - 5; i += step) {
    if (i <= busyUntil) continue;
    const slice = candles.slice(i - window, i);
    const cutoff = slice[slice.length - 1].ts;
    let res: ReturnType<typeof processSMCStream>;
    try {
      res = processSMCStream({
        symbol,
        matrix,
        mode,
        ltfCandles: slice,
        mtfCandles: closedMtfAt(cutoff),
        htfCandles: closedHtfAt(cutoff),
        btc: opts.btc
          ? (() => {
              const macro = closedBtcMacroAt(cutoff);
              const inter = closedBtcInterAt(cutoff);
              const micro = closedBtcMicroAt(cutoff);
              return macro && micro && macro.length >= 30 && micro.length >= 30
                ? { macro, inter: inter ?? [], micro }
                : undefined;
            })()
          : undefined,
        // Reachability is proven by the fill loop below, not by a screen-distance filter.
        // Historical reachability is evaluated by the forward fill simulation below.
        // Keep the live scanner's proximity gate intact; only this backtest input opts out.
        requirePoiReach: opts.requirePoiReach ?? false,
        requireMtfAlignment: opts.requireMtfAlignment,
        assetType: opts.assetType,
        structureCache,
        profile: smcProfile,
      });
    } catch (error) {
      // This is an expected data-coverage condition, not a broken strategy calculation.
      // Skip only this historical cutoff and keep evaluating the remaining real candles.
      if (error instanceof DealingRangeUnavailableError) {
        skippedDealingRangeCandles++;
        continue;
      }
      throw error;
    }
    // Count only successful pipeline evaluations; unavailable ranges are skipped, not scored.
    scored++;
    confluenceScoreSum += res.confluence.total;
    confluenceScoreMax = Math.max(confluenceScoreMax, res.confluence.total);
    for (const module of res.confluence.modules ?? []) {
      const stat = confluenceModules[module.key] ?? { passed: 0, failed: 0, points: 0 };
      if (module.passed) stat.passed++;
      else stat.failed++;
      stat.points += module.points;
      confluenceModules[module.key] = stat;
    }
    recordConfluenceEvaluation(confluenceDiagnostics, res.confluence.total, res.confluence.modules ?? [], res.checklist ?? [], CONFLUENCE_THRESHOLD);
    if (opts.coreSMCOnly) {
      if (!res.confluence.modules?.some((module) => module.key === "CORE_SMC" && module.passed)) { rejectedConfluence++; continue; }
    } else if (opts.shadowCoreSMCOnly) {
      // The shadow pass isolates only sub-70 candidates whose Core SMC module passed.
      if (!isCoreSMCShadowCandidate(res.confluence.total, res.confluence.modules ?? [], CONFLUENCE_THRESHOLD)) { rejectedConfluence++; continue; }
    } else if (!res.confluence.modules?.some((module) => module.key === "CORE_SMC" && module.passed)) {
      rejectedConfluence++;
      continue;
    }
    if (!res.checklist.find((rule) => rule.key === "htf_bias")?.passed) { rejectedHtfBias++; continue; }
    if (res.poi.status !== "VALID_PROTECTED") { rejectedPoi++; continue; }
    if (res.ltfTrigger === "NONE") { rejectedPrematureLtf++; continue; }
    const confirmationTs = res.ltfTrigger === "CHOCH" ? res.choch.ts : res.scob?.candle1Ts;
    const setup2Active = res.setupModel === "SETUP_2_LIQUIDITY_RAID";
    const setup2RaidTs = res.setup2?.raidTs;
    const poiTapIndex = slice.findIndex((c) =>
      c.ts >= res.poi.ob.ts &&
      (!setup2Active || (setup2RaidTs != null && c.ts > setup2RaidTs)) &&
      c.high >= res.poi.ob.low && c.low <= res.poi.ob.high &&
      (confirmationTs == null || c.ts <= confirmationTs)
    );
    const setup2ConfirmationChronologyValid = !setup2Active ||
      setup2ConfirmationFollowsRaid(
        setup2RaidTs, confirmationTs,
        poiTapIndex >= 0 ? slice[poiTapIndex].ts : undefined,
      );
    const poiTapBeforeConfirmation = setup2ConfirmationChronologyValid && poiTapIndex >= 0;
    if (!poiTapBeforeConfirmation) { rejectedPoiTap++; continue; }
    const entry = res.entryConservative;
    const sl = res.stopLoss;
    const tp = res.tp2;
    const tp1 = res.tp1;
    // Keyed on the originating order block, not the price: the ATR-buffered stop drifts a few
    // ticks every candle, so a price key would let the same zone be counted dozens of times.
    const scobPre = res.ltfTrigger === "SCOB" && res.scob?.phase === "PRE_ENTRY";
    const setupKey = setupLifecycleKey({
      direction: res.direction,
      setup2: setup2Active,
      poiTs: res.poi.ob.ts,
      poiHigh: res.poi.ob.high,
      poiLow: res.poi.ob.low,
      sweepTs: res.liquiditySweep?.ts,
      sweepTimeframe: res.liquiditySweep?.timeframe,
      sweepLevel: setup2Active ? res.liquiditySweep?.level : res.setup1Lifecycle?.idm,
      setup1IdmTs: res.setup1Lifecycle?.idmTs,
      setup1SweepTs: res.setup1Lifecycle?.sweepTs,
      setup1IdmTf: res.setup1Lifecycle?.idmTf,
      setup2ProtectedLevelTs: res.setup2?.protectedLevelTs,
      setup2RaidTs,
    });
    const poiLifecycleKey = `${res.direction}|${res.poi.ob.ts}|${res.poi.ob.high.toPrecision(10)}|${res.poi.ob.low.toPrecision(10)}`;
    if (seenSetups.has(setupKey) || consumedPoiKeys.has(poiLifecycleKey)) { rejectedDuplicateSetup++; continue; }
    qualified++;
    // Capture ATR before building the diagnostic; referencing a later const here
    // triggers a runtime temporal-dead-zone ReferenceError on qualified setups.
    const atrAtSignal = res.atr14;
    const dir = res.direction;
    const diagnostic: BacktestSetupDiagnostic = {
      ts: cutoff,
      direction: res.direction,
      trigger: res.ltfTrigger === "SCOB" ? "SCOB" : "CHOCH",
      poiTs: res.poi.ob.ts,
      confluence: res.confluence.total,
      setupQuality: res.setupQuality ? { ...res.setupQuality, reasons: [...res.setupQuality.reasons] } : undefined,
      marketRegime: res.marketRegime ? { ...res.marketRegime } : undefined,
      entry, sl, tp1, tp,
      status: "PENDING",
      htfBias: res.htfBias,
      mtfBias: res.mtfBias,
      biasTimeframe: res.biasTimeframe,
      biasReason: res.biasReason,
      counterTrendAllowed: res.counterTrendAllowed,
      counterTrendReason: res.counterTrendReason,
      poiTrack: res.poiTrack,
      poiOrigin: res.poiOrigin,
      poiLabel: res.poi.label,
      setupModel: res.setupModel,
      setupState: res.setupState,
      sweep: res.liquiditySweep,
      choch: {
        valid: res.choch.valid,
        direction: res.choch.direction,
        ts: res.choch.ts,
        preRaidLevel: res.choch.preRaidLevel,
        validationType: res.choch.validationType,
        message: res.choch.message,
      },
      scob: res.scob ? {
        phase: res.scob.phase,
        reason: res.scob.reason,
        candle1Ts: res.scob.candle1Ts,
        candles: res.scob.candles?.map((c) => ({ ...c })),
      } : undefined,
      setup2: res.setup2 ? { ...res.setup2, raidCandle: res.setup2.raidCandle ? { ...res.setup2.raidCandle } : undefined } : undefined,
      setup1Lifecycle: !setup2Active ? {
        poiAgeBars: Math.max(0, slice.length - 1 - slice.findIndex((c) => c.ts >= res.poi.ob.ts)),
        poiKey: `${res.direction}|${res.poi.ob.ts}|${res.poi.ob.high.toPrecision(8)}|${res.poi.ob.low.toPrecision(8)}`,
        inducementTs: res.setup1Lifecycle?.idmTs,
        inducementLevel: res.setup1Lifecycle?.idm,
        sweepTs: res.setup1Lifecycle?.sweepTs,
        poiTapTs: res.setup1Lifecycle?.poiTapTs,
        sweepTimeframe: res.setup1Lifecycle?.idmTf,
        sweepKey: res.setup1Lifecycle?.sweepTs != null
          ? `${res.direction}|${res.setup1Lifecycle.idmTf}|${res.setup1Lifecycle.idmTs}|${res.setup1Lifecycle.sweepTs}|${res.setup1Lifecycle.idm?.toPrecision(8)}`
          : undefined,
        stopBeyondProtectedLevel: dir === "LONG"
          ? res.protectedLow != null && sl < res.protectedLow
          : res.protectedHigh != null && sl > res.protectedHigh,
      } : undefined,
      checklist: res.checklist.map(({ key, label, passed, detail }) => ({ key, label, passed, detail })),
      confluenceModules: res.confluence.modules.map(({ key, label, points, max, passed, detail }) => ({ key, label, points, max, passed, detail })),
      stopAtrTimeframe: res.stopAtrTimeframe,
      stopAudit: res.stopAudit ? { ...res.stopAudit } : undefined,
      targetAudit: res.targetAudit ? { ...res.targetAudit } : undefined,
      atrAtSignal,
    };
    if (setupDiagnostics.length < 50) setupDiagnostics.push(diagnostic);
    const risk = Math.abs(entry - sl);
    if (risk <= 0 || !isFinite(risk) || !isFinite(entry) || !isFinite(tp)) {
      diagnostic.status = "REJECTED_INVALID_RISK";
      diagnostic.detail = "Entry, stop, target or risk is non-finite/invalid";
      rejectedInvalidRisk++;
      filtered++;
      continue;
    }
    const entryDistanceAtr = atrAtSignal > 0 ? Math.abs(entry - slice[slice.length - 1].close) / atrAtSignal : Infinity;
    const stopAtrAtSignal = res.stopAtr14 && res.stopAtr14 > 0 ? res.stopAtr14 : atrAtSignal;
    const stopDistanceAtr = stopAtrAtSignal > 0 ? risk / stopAtrAtSignal : Infinity;
    const stopDistanceLtfAtr = atrAtSignal > 0 ? risk / atrAtSignal : Infinity;
    diagnostic.entryDistanceAtr = entryDistanceAtr;
    if (Number.isFinite(maxEntryDistanceAtr) && entryDistanceAtr > maxEntryDistanceAtr) {
      diagnostic.status = "REJECTED_ENTRY_DISTANCE";
      diagnostic.detail = `Entry is ${entryDistanceAtr.toFixed(2)} ATR away (limit ${maxEntryDistanceAtr})`;
      rejectedEntryDistance++;
      continue;
    }
    diagnostic.stopDistanceAtr = stopDistanceAtr;
    diagnostic.stopDistanceLtfAtr = stopDistanceLtfAtr;
    diagnostic.stopAtrTimeframe = res.stopAtrTimeframe ?? matrix.ltf;
    if (stopDistanceAtr < minStopDistanceAtr) {
      diagnostic.status = "REJECTED_STOP_GEOMETRY";
      diagnostic.detail = `Stop distance ${stopDistanceAtr.toFixed(2)} ${diagnostic.stopAtrTimeframe} ATR (LTF equivalent ${stopDistanceLtfAtr.toFixed(2)} ATR; minimum ${minStopDistanceAtr})`;
      rejectedStopGeometry++;
      continue;
    }
    const spread = res.spread ?? estimatedSpread(entry, symbol, opts.assetType);
    const fric = frictionR(entry, risk, spread);
    // M5 fast tier exits the full position at TP1; validate the target it actually
    // trades, not the unreachable TP2 runner level. Other tiers validate TP2.
    const executionTarget = bankAtTp1 ? tp1 : tp;
    const grossTargetR = Math.abs(executionTarget - entry) / risk;
    const targetDistanceAtr = atrAtSignal > 0 ? Math.abs(executionTarget - entry) / atrAtSignal : Infinity;
    const netTargetR = grossTargetR - fric;
    diagnostic.grossTargetR = grossTargetR;
    diagnostic.targetDistanceAtr = targetDistanceAtr;
    if (netTargetR < minNetTargetR) {
      diagnostic.status = "REJECTED_TARGET_REWARD";
      diagnostic.detail = `Net target ${netTargetR.toFixed(2)}R (minimum ${minNetTargetR}R) / target distance ${targetDistanceAtr.toFixed(2)} ATR`;
      rejectedTargetReward++;
      continue;
    }
    diagnostic.frictionR = fric;
    if (grossTargetR > 0 && fric / grossTargetR > maxFrictionShareOfTarget) {
      diagnostic.status = "REJECTED_FRICTION";
      diagnostic.detail = `Friction consumes ${(fric / grossTargetR * 100).toFixed(1)}% of gross target`;
      rejectedFriction++;
      continue;
    }
    // Directional sanity: the stop must sit on the correct side of the entry.
    if (dir === "LONG" ? sl >= entry || tp <= entry : sl <= entry || tp >= entry) {
      diagnostic.status = "REJECTED_DIRECTIONAL_GEOMETRY";
      diagnostic.detail = "Stop/target is on the wrong side of entry";
      rejectedDirectionalGeometry++;
      filtered++;
      continue;
    }

        // The order has now passed all execution gates. Consume this POI/sweep lifecycle
    // even if the limit never fills; a later SCOB/CHoCH cannot submit a duplicate order.
    seenSetups.add(setupKey);

    // ---- Limit fill: candle i is the first candle after the signal cutoff ----------
    let fillIdx = -1;
    let runnerIdx = -1;
    let preFillStopIdx = -1;
    // Setup 2 remains active until TP2 is reached unfilled or a candle body closes
    // completely beyond its POI. It does not inherit the generic 30-bar fill expiry.
    const fillLimit = setup2Active ? candles.length - i : scobPre ? 1 : fillWindow;
    const tp2Reached = (c: Candle) => dir === "LONG" ? c.high >= tp : c.low <= tp;
    let setup2InvalidatedIdx = -1;

    // Candle i is the first fully forward candle after the signal cutoff.
    for (let j = i; j < Math.min(i + fillLimit, candles.length); j++) {
      const c = candles[j];
      if (setup2Active && (dir === "LONG" ? c.close < res.poi.ob.low : c.close > res.poi.ob.high)) {
        setup2InvalidatedIdx = j;
        break;
      }
      // Before the OB limit fills, only a candle BODY CLOSE beyond the stop
      // invalidates the pending order as NO_FILL. A wick through the stop is not
      // enough: if price also reaches the entry, the limit order is considered filled.
      // LONG invalidation is a close below SL; SHORT invalidation is a close above SL.
      if (dir === "LONG" ? c.close < sl : c.close > sl) {
        preFillStopIdx = j;
        break;
      }
      if (tp2Reached(c)) { runnerIdx = j; break; }
      if (c.low <= entry && c.high >= entry) { fillIdx = j; break; }
    }

    if (fillIdx < 0 && preFillStopIdx >= 0) {
      diagnostic.status = "NO_FILL";
      diagnostic.detail = "A candle closed beyond the stop after confirmation but before the OB limit entry filled; no trade was opened";
      noFill++;
      seenSetups.add(setupKey);
      consumedPoiKeys.add(poiLifecycleKey);
      busyUntil = preFillStopIdx;
      continue;
    }

    if (fillIdx < 0 && setup2InvalidatedIdx >= 0) {
      diagnostic.status = "SETUP2_INVALIDATED";
      diagnostic.detail = "Setup 2 POI invalidated: a candle body closed beyond the POI before the limit entry filled";
      noFill++;
      seenSetups.add(setupKey);
      consumedPoiKeys.add(poiLifecycleKey);
      busyUntil = setup2InvalidatedIdx;
      continue;
    }
    if (fillIdx < 0 && runnerIdx >= 0) {
      diagnostic.status = "UNFILLED_RUNNER";
      diagnostic.detail = "Price reached TP2 before the OB mean-threshold limit entry";
      noFill++;
      unfilledRunners++;
      seenSetups.add(setupKey); // the setup expired without a fill after price ran to target
      consumedPoiKeys.add(poiLifecycleKey);
      busyUntil = runnerIdx;
      continue;
    }
    if (fillIdx < 0) {
      diagnostic.status = "NO_FILL";
      diagnostic.detail = "OB mean-threshold limit entry was not reached inside the fill window";
      noFill++;
      seenSetups.add(setupKey); // the configured fill window elapsed (or pre-entry invalidation fired)
      consumedPoiKeys.add(poiLifecycleKey);
      continue;
    }

    let exitReason: ExitReason | null = null;
    let exit = entry;
    let exitTs = candles[fillIdx].ts;
    let exitIdx = fillIdx;
    let tp1Touched = false;
    let tp1Ts: number | undefined;
    let currentSl = sl;
    let remainingPct = 1;
    let realizedGrossR = 0;
    let tp1PartialR = 0;
    const realize = (price: number, fraction: number) => {
      const signedMove = dir === "LONG" ? price - entry : entry - price;
      return (signedMove / risk) * fraction;
    };
    const lastIdx = candles.length - 1;
    const processExitCandle = (c: Candle): boolean => {
      const tp1Print = dir === "LONG" ? c.high >= tp1 : c.low <= tp1;
      const tp2Print = dir === "LONG" ? c.high >= tp : c.low <= tp;
      const slPrint = dir === "LONG" ? c.low <= currentSl : c.high >= currentSl;
      // Conservative OHLC sequencing: stop first if SL and the first TP1 occur in one bar.
      if (slPrint) {
        if (tp1Touched) {
          // TP1 was scaled out earlier; the remaining position stopped at
          // breakeven. This is not a TP1-price close and must be reported separately.
          exitReason = "BE_AFTER_TP1";
          exit = entry;
          realizedGrossR += realize(entry, remainingPct);
        } else {
          exitReason = "SL";
          exit = sl;
          realizedGrossR += realize(sl, remainingPct);
        }
        exitTs = c.ts;
        return true;
      }
      if (tp1Print && !tp1Touched) {
        tp1Touched = true;
        tp1Ts = c.ts;
        if (bankAtTp1) {
          // Fast M5 tier closes the entire remaining position at TP1.
          exitReason = "TP1";
          exit = tp1;
          realizedGrossR += realize(tp1, remainingPct);
          remainingPct = 0;
          exitTs = c.ts;
          return true;
        }
        const partial = Math.min(remainingPct, tp1ScaleOutPct);
        tp1PartialR = realize(tp1, partial);
        realizedGrossR += tp1PartialR;
        remainingPct -= partial;
        currentSl = entry;
      }
      if (tp2Print && remainingPct > 0) {
        exitReason = "TP2";
        exit = tp;
        realizedGrossR += realize(tp, remainingPct);
        remainingPct = 0;
        exitTs = c.ts;
        return true;
      }
      return false;
    };
    // The fill candle only establishes the entry. Exit checks begin on the
    // next fully subsequent candle so one OHLC bar cannot both fill and exit.
    for (let j = fillIdx + 1; j <= lastIdx; j++) {
      exitIdx = j;
      if (processExitCandle(candles[j])) break;
    }
    let slotReleaseIdx = exitIdx;
    if (!exitReason) {
      // Available history ended before SL/TP2. Never manufacture a timeout exit.
      // If TP1 was already banked, preserve that realized win and expose the runner
      // as open; otherwise leave the filled trade unresolved and out of outcome stats.
      consumedPoiKeys.add(poiLifecycleKey);
      busyUntil = candles.length - 1;
      diagnostic.fillTs = candles[fillIdx].ts;
      diagnostic.tp1Touched = tp1Touched;
      diagnostic.barsHeld = lastIdx - fillIdx;
      if (tp1Touched) {
        const partialNetR = realizedGrossR - fric;
        diagnostic.status = "TRADED";
        diagnostic.exitReason = "TP1";
        diagnostic.exit = tp1;
        diagnostic.realizedR = partialNetR;
        const outcome: "WIN" | "LOSS" = Number.isFinite(partialNetR) && partialNetR > 0 ? "WIN" : "LOSS";
        trades.push({
          ts: candles[fillIdx].ts, signalTs: cutoff, resolvedTs: tp1Ts ?? exitTs,
          direction: dir, entry, sl, tp1, tp, exit: tp1, outcome,
          exitReason: "TP1", tp1Touched: true, hitTP1: false, timedOut: false,
          runnerOpen: true, unfilledRunner: false, r: partialNetR, pnlR: partialNetR,
          barsHeld: lastIdx - fillIdx, ltfModel: res.ltfTrigger === "SCOB" ? "SCOB" : res.ltfTrigger === "CHOCH" ? "CHOCH_FVG" : "NONE",
          htfBias: res.htfBias, marketRegime: res.marketRegime ? { ...res.marketRegime } : undefined,
          biasTimeframe: res.biasTimeframe, poiTrack: res.poiTrack, poiStatus: res.poi.status,
          confluence: res.confluence.total, atrAtEntry: atrAtSignal, entryDistanceAtr,
          stopDistanceAtr, grossTargetR, targetDistanceAtr, frictionR: fric,
          tp1PartialR, realizedGrossR,
        });
        equity += partialNetR;
        equityCurve.push({ ts: exitTs, equity });
      } else {
        diagnostic.status = "PENDING";
        diagnostic.detail = "Filled; still open when available historical data ended before SL or TP1";
      }
      continue;
    }
    consumedPoiKeys.add(poiLifecycleKey);
    diagnostic.status = "TRADED";
    diagnostic.fillTs = candles[fillIdx].ts;
    diagnostic.exitReason = exitReason!;
    const r = realizedGrossR - fric;
    diagnostic.exit = exit;
    diagnostic.realizedR = r;
    diagnostic.barsHeld = exitIdx - fillIdx;
    diagnostic.tp1Touched = tp1Touched;
    const outcome = Number.isFinite(r) && r > 0 ? "WIN" : "LOSS";
    equity += r;
    trades.push({
      ts: candles[fillIdx].ts,
      signalTs: cutoff,
      resolvedTs: exitTs,
      direction: dir,
      entry,
      sl,
      tp1,
      tp,
      exit,
      outcome,
      exitReason: exitReason!,
      tp1Touched,
      hitTP1: exitReason === "TP1",
      timedOut: false,
      unfilledRunner: false,
      r,
      pnlR: r,
      barsHeld: exitIdx - fillIdx,
      ltfModel: res.ltfTrigger === "SCOB" ? "SCOB" : res.ltfTrigger === "CHOCH" ? "CHOCH_FVG" : "NONE",
      htfBias: res.htfBias,
      marketRegime: res.marketRegime ? { ...res.marketRegime } : undefined,
      biasTimeframe: res.biasTimeframe,
      poiTrack: res.poiTrack,
      poiStatus: res.poi.status,
      confluence: res.confluence.total,
      atrAtEntry: atrAtSignal,
      entryDistanceAtr,
      stopDistanceAtr,
      grossTargetR,
      targetDistanceAtr,
      frictionR: fric,
      tp1PartialR,
      realizedGrossR,
    });
    equityCurve.push({ ts: exitTs, equity });
    busyUntil = slotReleaseIdx;
  }

  const wins = trades.filter((t) => t.outcome === "WIN");
  const losses = trades.filter((t) => t.outcome === "LOSS");
  const grossWin = trades.reduce((a, t) => a + Math.max(0, t.r), 0);
  const grossLoss = Math.abs(trades.reduce((a, t) => a + Math.min(0, t.r), 0));
  // Equity is accumulated in entry order but stamped with the exit time — sort so the
  // rendered curve is monotonic in time.
  equityCurve.sort((a, b) => a.ts - b.ts);
    return {
    trades,
    winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    totalTrades: trades.length,
    winningTrades: wins.length,
    losingTrades: losses.length,
    avgR: trades.length ? trades.reduce((a, t) => a + t.r, 0) / trades.length : 0,
    equityCurve,
    signalsScored: scored,
    skippedDealingRangeCandles,
    qualifiedSignals: qualified,
    filteredSetups: filtered,
    noFillSetups: noFill,
    slHits: trades.filter((t) => t.exitReason === "SL").length,
    tp1Hits: trades.filter((t) => t.exitReason === "TP1").length,
    tp1Touches: trades.filter((t) => t.tp1Touched).length,
    tp2Hits: trades.filter((t) => t.exitReason === "TP2").length,
    timedOutTrades: timedOut,
    unfilledRunners,
    rejectedHtfBias,
    rejectedDuplicateSetup,
    rejectedInvalidRisk,
    rejectedDirectionalGeometry,
    rejectedPoi,
    rejectedPrematureLtf,
    rejectedEntryDistance,
    rejectedStopGeometry,
    rejectedTargetReward,
    rejectedFriction,
    rejectedConfluence,
    rejectedPoiTap,
    confluenceScoreSum,
    confluenceScoreMax,
    confluenceModules,
    confluenceDiagnostics,
    smcProfile,
    setupDiagnostics,
    empiricalCalibration: buildEmpiricalCalibrationReport(trades),
  };
}
