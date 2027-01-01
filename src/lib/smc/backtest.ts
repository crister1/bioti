import type { Candle, ConfluenceModule, Mode, OrderBlock, Timeframe, TimeframeMatrix } from "./types";
import { barInterval, closedLtfCandleCutoff, closedUpTo, timeframeDurationMs } from "./matrix";
export { barInterval, closedLtfCandleCutoff, closedUpTo } from "./matrix";
import { createPipelineOptimizationCache, processSMCStream } from "./pipeline";
import { ROUND_TRIP_FEE, estimatedSpread } from "./institutional";
import { buildPatternOutcomes, type PatternOutcome, type PatternScope } from "./pattern-memory";

export type ExitReason = "SL" | "BE" | "TP1" | "TP2" | "TIMEOUT";

/**
 * Stable identity for one originating POI. Confirmation method (CHoCH/SCOB) is
 * deliberately excluded: both confirmations of the same POI belong to one setup.
 * The originating OB candle timestamp is the stable POI identity. Bounds can
 * drift slightly between recalculations as the available HTF history expands;
 * including them would allow the same originating POI to be traded twice.
 */
export function backtestPoiIdentity(
  direction: "LONG" | "SHORT",
  poiTs: number,
  _poiHigh: number,
  _poiLow: number,
): string {
  // The originating OB candle is the stable POI identity. Bounds may drift
  // slightly as history expands and must not create a second trade identity.
  return [direction, poiTs].join("|");
}

export type BacktestSetupModel = "SETUP_1_INDUCED_OB" | "SETUP_2_LIQUIDITY_RAID" | "SETUP_3_INSTITUTIONAL" | "UNKNOWN";
export type EntryPdZone = "DISCOUNT" | "EQUILIBRIUM" | "PREMIUM" | "UNAVAILABLE";

/** Minimum executable reward-to-risk accepted by the backtest entry routes. */
export const MINIMUM_ENTRY_REWARD_RISK = 1;

export function meetsMinimumRewardRisk(reward: number, risk: number): boolean {
  return Number.isFinite(reward) && Number.isFinite(risk) && risk > 0 &&
    reward / risk >= MINIMUM_ENTRY_REWARD_RISK;
}

/** A usable primary OB must have real positive bounds and a consistent midpoint field. */
export function institutionalObEntryPrice(ob: OrderBlock, direction: "LONG" | "SHORT"): number {
  return direction === "LONG" ? ob.high : ob.low;
}

export function isValidInstitutionalOb(
  ob: OrderBlock | null | undefined,
  direction: "LONG" | "SHORT",
): ob is OrderBlock {
  if (!ob || ob.direction !== direction ||
      ![ob.high, ob.low, ob.mid, ob.ts].every(Number.isFinite) ||
      ob.low <= 0 || ob.high <= ob.low || ob.mid <= 0 || ob.ts <= 0) return false;
  const midpoint = (ob.high + ob.low) / 2;
  return Math.abs(ob.mid - midpoint) <= Math.max(1e-10, Math.abs(midpoint) * 1e-10);
}

/** Entry Fib uses the actual proximal LTF Execution OB entry and captured HTF range. */
export function resolveEntryFibReport(
  entry: number,
  direction: "LONG" | "SHORT",
  range: { high: number; low: number; equilibrium: number } | null | undefined,
): { entryFibPercent: number | null; entryPdZone: EntryPdZone; entryPdQualified: boolean | null } {
  if (!range || !Number.isFinite(entry) || !Number.isFinite(range.high) ||
      !Number.isFinite(range.low) || !Number.isFinite(range.equilibrium) ||
      range.low <= 0 || range.high <= range.low ||
      range.equilibrium < range.low || range.equilibrium > range.high) {
    return { entryFibPercent: null, entryPdZone: "UNAVAILABLE", entryPdQualified: null };
  }
  const entryFibPercent = ((entry - range.low) / (range.high - range.low)) * 100;
  const entryPdZone: EntryPdZone = entryFibPercent < 50 ? "DISCOUNT"
    : entryFibPercent > 50 ? "PREMIUM" : "EQUILIBRIUM";
  return {
    entryFibPercent,
    entryPdZone,
    entryPdQualified: direction === "LONG" ? entryFibPercent < 50 : entryFibPercent > 50,
  };
}


/** Classify the Extreme POI PD gate applied to the MTF Decisional POI.
 * The result is independent of which POI track ultimately supplied the executed setup.
 */
export function resolveHtfPdReportResult(
  _poiType: "DECISIONAL" | "EXTREME" | "UNKNOWN",
  qualified: boolean | null,
  outcome: "WIN" | "LOSS",
): "WIN" | "LOSS" | "NOT QUALIFIED" | "N/A";
export function resolveHtfPdReportResult(
  _poiType: "DECISIONAL" | "EXTREME" | "UNKNOWN",
  qualified: boolean | null,
  outcome?: undefined,
): "NO FILL" | "NOT QUALIFIED" | "N/A";
export function resolveHtfPdReportResult(
  _poiType: "DECISIONAL" | "EXTREME" | "UNKNOWN",
  qualified: boolean | null,
  outcome?: "WIN" | "LOSS",
): "WIN" | "LOSS" | "NO FILL" | "NOT QUALIFIED" | "N/A" {
  if (qualified == null) return "N/A";
  if (!qualified) return "NOT QUALIFIED";
  return outcome ?? "NO FILL";
}

export interface BacktestTrade {
  ts: number;
  /** Candle timestamp at which the trade outcome became resolved. */
  resolvedTs?: number;
  direction: "LONG" | "SHORT";
  /** Directional primary-OB boundary: LONG at OB High, SHORT at OB Low. */
  entry: number;
  sl: number;
  tp1: number;
  tp: number;
  exit: number;
  outcome: "WIN" | "LOSS" | "BREAKEVEN";
  /** Execution route used to enter the trade. */
  entryType?: "LIMIT" | "MARKET_FALLBACK";
  /** Which level actually resolved the trade. */
  exitReason: ExitReason;
  /** True when price traded through TP1 at any point, even if the trade ended elsewhere. */
  tp1Touched: boolean;
  /** Legacy compatibility field; TP1 is tracked but does not close positions. */
  hitTP1: boolean;
  /** True when neither SL nor TP printed inside the holding window (closed at market). */
  timedOut: boolean;
  /** Legacy compatibility field; new backtests never record unfilled runners as trades. */
  unfilledRunner: boolean;
  r: number;
  /** Best favorable traded price observed after entry; meaningful as realized Reward on BE exits. */
  reward: number;
  /** Maximum favorable excursion expressed in initial-risk multiples. */
  rewardR: number;
  /** True when the original stop was moved to entry after reaching +1R. */
  breakevenMoved: boolean;
  /** Full checklist confluence score captured when this setup was generated. */
  confluenceScore: number;
  /** Per-module points captured at signal time; never recalculated at trade exit. */
  confluenceModules: ConfluenceModule[];
  /** Which OB setup model produced the entry. */
  setupModel: BacktestSetupModel;
  poiType: "DECISIONAL" | "EXTREME" | "UNKNOWN";
  htfPdQualified: boolean | null;
  extremePoiFibPercent?: number | null;
  /** Fib position of the directional OB-boundary limit entry, captured at setup creation. */
  entryFibPercent: number | null;
  entryPdZone: EntryPdZone;
  entryPdQualified: boolean | null;
  htfProtectedLevel: number | null;
  htfExternalBoundary: number | null;
  htfEquilibrium: number | null;
  extremePoiPdRange?: { high: number; low: number; equilibrium: number } | null;
  htfPdResult: "WIN" | "LOSS" | "N/A" | "NOT QUALIFIED";
  poiTs?: number;
  poiHigh: number;
  poiLow: number;
  /** LTF confirmation(s) present on the signal candle. */
  ltfConfirmation: "CHOCH" | "SCOB" | "BOTH";
  /** Main post-tap CHoCH or IDM-led alternative CHoCH used for execution. */
  ltfChochType?: "MAIN_CHOCH" | "ALTERNATIVE_CHOCH";
  /** Closest post-confirmation price that did not touch the OB entry, before eventual fill. */
  closestMissPrice: number | null;
  closestMissDistance: number | null;
  closestMissTs: number | null;
  closestMissDistancePct: number | null;
  closestMissDistanceR: number | null;
  closestMissApproach: "EXPECTED_SIDE" | "OPPOSITE_SIDE" | "UNAVAILABLE";
}

export interface BacktestNoFillReport {
  status: "NO_FILL";
  ts: number;
  direction: "LONG" | "SHORT";
  entry: number;
  sl: number;
  tp1: number;
  tp: number;
  /** Full checklist confluence score captured when this setup was generated. */
  confluenceScore: number;
  /** Per-module points captured at signal time. */
  confluenceModules: ConfluenceModule[];
  /** Which OB setup model produced this no-fill setup. */
  setupModel: BacktestSetupModel;
  poiType: "DECISIONAL" | "EXTREME" | "UNKNOWN";
  htfPdQualified: boolean | null;
  extremePoiFibPercent?: number | null;
  /** Fib position of the actual OB-mean limit entry, captured at setup creation. */
  entryFibPercent: number | null;
  entryPdZone: EntryPdZone;
  entryPdQualified: boolean | null;
  htfProtectedLevel: number | null;
  htfExternalBoundary: number | null;
  htfEquilibrium: number | null;
  extremePoiPdRange?: { high: number; low: number; equilibrium: number } | null;
  htfPdResult: "NO FILL" | "NOT QUALIFIED" | "N/A";
  poiTs?: number;
  poiHigh: number;
  poiLow: number;
  ltfConfirmation: "CHOCH" | "SCOB" | "BOTH";
  /** Main post-tap CHoCH or IDM-led alternative CHoCH used for execution. */
  ltfChochType?: "MAIN_CHOCH" | "ALTERNATIVE_CHOCH";
  closestMissPrice: number | null;
  closestMissDistance: number | null;
  closestMissTs: number | null;
  /** Distance from the original OB limit, normalized by entry and initial risk. */
  closestMissDistancePct: number | null;
  closestMissDistanceR: number | null;
  /** Whether the closest approach came from the expected retracement side. */
  closestMissApproach: "EXPECTED_SIDE" | "OPPOSITE_SIDE" | "UNAVAILABLE";
  noFillReason: "SL_BEFORE_ENTRY" | "TP2_BEFORE_ENTRY" | "EXECUTION_OB_INVALIDATED" | "MARKET_FALLBACK_REJECTED" | "END_OF_DATA";
  /** Specific reason a market fallback was rejected; absent for other no-fill outcomes. */
  noFillDetail?: "PRICE_OUTSIDE_ONE_R" | "INVALID_ENTRY_GEOMETRY" | "BELOW_MINIMUM_RR";
  /** Timestamp of the candle that conclusively invalidated the pending order. */
  noFillResolvedTs?: number;
}

export type BacktestReport =
  | { status: "FILLED"; trade: BacktestTrade }
  | BacktestNoFillReport;

export interface BacktestPerformanceDiagnostics {
  /** Wall-clock measurements from one run; timings are observational, never strategy inputs. */
  matrix: string;
  mode: Mode;
  symbol: string;
  totalMs: number;
  loopMs: number;
  engineMs: number;
  cutoffMs: number;
  nonEngineLoopMs: number;
  summaryMs: number;
  loopIterations: number;
  busySkips: number;
  engineCalls: number;
  totalLtfCandlesEvaluated: number;
  maxLtfWindow: number;
  fillCandlesScanned: number;
  tradeCandlesScanned: number;
  closedUpToCalls: number;
  closedFeedCandlesReturned: number;
  /** Per-operation engine timings collected only when profile=true. */
  pipelineStageMs: Record<string, number>;
  pipelineStageCalls: Record<string, number>;
  pipelineCacheHits: number;
  pipelineCacheMisses: number;
}

export interface BacktestResult {
  /** Present only when BacktestOptions.profile is true. */
  diagnostics?: BacktestPerformanceDiagnostics;
  trades: BacktestTrade[];
  /** Complete per-setup reports, including filled trades and orders that never filled. */
  reports: BacktestReport[];
  winRate: number;
  profitFactor: number;
  totalTrades: number;
  avgR: number;
  equityCurve: { ts: number; equity: number }[];
  /** Candles scored by the full checklist. */
  signalsScored: number;
  /** First institutional rejection reason counted once per scored candle. */
  institutionalRejections: Record<string, number>;
  /** Every institutional rejection condition counted once per failed scored candle. */
  institutionalRejectionConditions: Record<string, number>;
  /** Repeated signals for an already-seen originating POI, suppressed before order creation. */
  duplicateSetupsSkipped: number;
  /** Evaluations skipped while a pending order or open position already exists. */
  busySkips: number;
  /** Filled positions still open when available candle history ended. */
  openPositionsAtEnd: number;
  /** Scored candles that passed the independent 35/35 Core SMC gate at a valid POI. */
  qualifiedSignals: number;
  /** Qualified signals rejected before entry (score, geometry or non-finite risk). */
  filteredSetups: number;
  /** Always zero: Pattern Memory is not an execution filter. */
  patternMemoryRejected: number;
  /** Resolved BACKTEST evidence produced after the Core SMC replay completes. */
  patternMemoryEvidence?: PatternOutcome[];
  /** Qualified setups whose OB limit entry was never traded through. */
  noFillSetups: number;
  /** Pending orders invalidated by SL before entry; never counted as trades or losses. */
  slBeforeEntry: number;
  /** Pending orders invalidated by TP2 before entry; never counted as trades or wins. */
  tp2BeforeEntry: number;
  slHits: number;
  /** Legacy compatibility counter; new trades remain open after TP1 until TP2 or SL. */
  tp1Hits: number;
  /** Trades that traded through TP1 at any point during the hold. */
  tp1Touches: number;
  tp2Hits: number;
  /** Trades force-closed at market after the holding window expired. */
  timedOutTrades: number;
  /** Legacy compatibility counter; always zero because unfilled runners are excluded. */
  unfilledRunners: number;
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
  /** Asset class for the spread estimate. */
  assetType?: string;
  /** Collect non-invasive runtime/call-count diagnostics for forensic profiling. */
  profile?: boolean;
}

/**
 * Monotonic historical-feed cursor. Backtests advance chronologically, so rebuilding
 * `candles.slice(0, lo)` at every step is unnecessary O(n²) copying. This cursor appends
 * only newly closed provider candles and reuses the same prefix array between evaluations.
 * The returned prefix is read-only by convention; pipeline helpers must not mutate inputs.
 */
export function createClosedFeedCursor(candles: Candle[], timeframe?: Timeframe) {
  const interval = barInterval(candles, timeframe);
  const prefix: Candle[] = [];
  let next = 0;
  let lastCutoff = Number.NEGATIVE_INFINITY;
  return (cutoff: number): Candle[] | undefined => {
    // The backtester is chronological. Retain a safe fallback for callers that rewind.
    if (cutoff < lastCutoff) {
      prefix.length = 0;
      next = 0;
    }
    lastCutoff = cutoff;
    while (next < candles.length && candles[next].ts + interval <= cutoff + 1) {
      prefix.push(candles[next]);
      next++;
    }
    return prefix.length ? prefix : undefined;
  };
}

export interface ResolvedExecution {
  exitReason: ExitReason;
  exit: number;
  exitTs: number;
  exitIdx: number;
  tp1Touched: boolean;
}

export type PendingOrderDecision = "PENDING" | "FILLED" | "SL_BEFORE_ENTRY" | "TP2_BEFORE_ENTRY" | "EXECUTION_OB_INVALIDATED";

/**
 * A pending limit remains live until entry is traded or invalidated by the execution
 * OB's distal close, original SL, or TP2. TP1 never cancels a pending order.
 */
export function evaluatePendingOrderCandle(
  candle: Candle, direction: "LONG" | "SHORT", entry: number, sl: number,
  _tp1: number, tp2: number, _fastTF: boolean,
  executionObHigh?: number, executionObLow?: number,
): PendingOrderDecision {
  // Entry has priority when the same OHLC candle spans entry and an invalidation level:
  // once the limit is touched, the order is considered filled and post-fill SL logic applies.
  if (candle.low <= entry && candle.high >= entry) return "FILLED";
  const executionObInvalidated = Number.isFinite(executionObHigh) && Number.isFinite(executionObLow) &&
    (direction === "LONG" ? candle.close < executionObLow! : candle.close > executionObHigh!);
  if (executionObInvalidated) return "EXECUTION_OB_INVALIDATED";
  const slPrint = direction === "LONG" ? candle.low <= sl : candle.high >= sl;
  if (slPrint) return "SL_BEFORE_ENTRY";
  const tp2Print = direction === "LONG" ? candle.high >= tp2 : candle.low <= tp2;
  if (tp2Print) return "TP2_BEFORE_ENTRY";
  return "PENDING";
}

/**
 * Return the nearest traded edge of a candle that did not overlap the OB entry.
 * This handles both ordinary approaches and gap/overshoot candles without falsely
 * recording a fill. A candle spanning entry is deliberately excluded.
 */
export function resolveClosestMissMetrics(
  direction: "LONG" | "SHORT", entry: number, risk: number, price: number | null,
): { distancePct: number | null; distanceR: number | null; approach: "EXPECTED_SIDE" | "OPPOSITE_SIDE" | "UNAVAILABLE" } {
  if (price == null || !Number.isFinite(entry) || entry === 0 || !Number.isFinite(risk) || risk <= 0 || !Number.isFinite(price)) {
    return { distancePct: null, distanceR: null, approach: "UNAVAILABLE" };
  }
  const distance = Math.abs(price - entry);
  const expectedSide = direction === "LONG" ? price > entry : price < entry;
  return {
    distancePct: (distance / Math.abs(entry)) * 100,
    distanceR: distance / risk,
    approach: expectedSide ? "EXPECTED_SIDE" : "OPPOSITE_SIDE",
  };
}

export function closestNonTouchingPrice(candle: Candle, entry: number): number | null {
  if (candle.low <= entry && candle.high >= entry) return null;
  if (candle.high < entry) return candle.high;
  if (candle.low > entry) return candle.low;
  return null;
}

/** Resolve one candle for an open position; TP1 is tracked, TP2/SL close, and SL wins ambiguous OHLC candles. */
export function evaluatePositionCandle(
  candle: Candle, direction: "LONG" | "SHORT", sl: number, tp1: number, tp2: number, fastTF: boolean,
): { exitReason: "SL" | "TP1" | "TP2"; exit: number; tp1Touched: boolean } | null {
  const slPrint = direction === "LONG" ? candle.low <= sl : candle.high >= sl;
  const tp1Print = direction === "LONG" ? candle.high >= tp1 : candle.low <= tp1;
  const tp2Print = direction === "LONG" ? candle.high >= tp2 : candle.low <= tp2;
  if (slPrint) return { exitReason: "SL", exit: sl, tp1Touched: tp1Print };
  // TP1 is a milestone, not a terminal exit. Keep every filled position active
  // until TP2 or SL so a later TP2 touch is always captured in the trade ledger.
  if (tp2Print) return { exitReason: "TP2", exit: tp2, tp1Touched: tp1Print };
  if (tp1Print) return null;
  return null;
}

/** Arm breakeven once +1R is reached, but never on a candle that already touched TP1. */
export function shouldMoveStopToBreakeven(
  candle: Candle, direction: "LONG" | "SHORT", entry: number, risk: number, tp1: number,
): boolean {
  const reachedOneR = direction === "LONG" ? candle.high >= entry + risk : candle.low <= entry - risk;
  const tp1Print = direction === "LONG" ? candle.high >= tp1 : candle.low <= tp1;
  return reachedOneR && !tp1Print;
}

function runBacktestPass(opts: BacktestOptions): BacktestResult {
  const { matrix, mode, symbol } = opts;
  const profiling = opts.profile === true;
  const clock = () => profiling ? performance.now() : 0;
  const totalStarted = clock();
  const profile: BacktestPerformanceDiagnostics = {
    matrix: matrix.name, mode, symbol,
    totalMs: 0, loopMs: 0, engineMs: 0, cutoffMs: 0, nonEngineLoopMs: 0, summaryMs: 0,
    loopIterations: 0, busySkips: 0, engineCalls: 0,
    totalLtfCandlesEvaluated: 0, maxLtfWindow: 0,
    fillCandlesScanned: 0, tradeCandlesScanned: 0, closedUpToCalls: 0, closedFeedCandlesReturned: 0,
    pipelineStageMs: {}, pipelineStageCalls: {}, pipelineCacheHits: 0, pipelineCacheMisses: 0,
  };
  const candles = closedUpTo(opts.candles, Date.now(), matrix.ltf) ?? [];
  const window = opts.window;
  const step = opts.step ?? 1;
  const trades: BacktestTrade[] = [];
  let patternMemoryRejected = 0;
  const reports: BacktestReport[] = [];
  const equityCurve: { ts: number; equity: number }[] = [];
  let equity = 0;
  let scored = 0;
  const institutionalRejections: Record<string, number> = {};
  const institutionalRejectionConditions: Record<string, number> = {};
  let duplicateSetupsSkipped = 0;
  let busySkips = 0;
  let qualified = 0;
  let filtered = 0;
  let noFill = 0;
  let slBeforeEntry = 0;
  let tp2BeforeEntry = 0;
  const unfilledRunners = 0;
  const seenSetups = new Set<string>();
  const fastTF = false; // All timeframes track filled trades through TP2 or SL.
  const frictionR = (entry: number, risk: number, spread: number) => (spread + entry * ROUND_TRIP_FEE) / risk;

  type Setup = {
    direction: "LONG" | "SHORT"; entry: number; sl: number; tp1: number; tp: number;
    risk: number; spread: number; friction: number; key: string; createdAt: number;
    setupModel: BacktestSetupModel; poiType: "DECISIONAL" | "EXTREME" | "UNKNOWN";
    htfPdQualified: boolean | null; extremePoiFibPercent: number | null;
    entryFibPercent: number | null; entryPdZone: EntryPdZone; entryPdQualified: boolean | null;
    htfProtectedLevel: number | null; htfExternalBoundary: number | null; htfEquilibrium: number | null;
    extremePoiPdRange: { high: number; low: number; equilibrium: number } | null; poiTs: number; poiHigh: number; poiLow: number;
    ltfConfirmation: "CHOCH" | "SCOB" | "BOTH";
    ltfChochType?: "MAIN_CHOCH" | "ALTERNATIVE_CHOCH";
    executionObHigh: number; executionObLow: number;
    confluenceScore: number; confluenceModules: ConfluenceModule[];
    closestMissPrice: number | null; closestMissDistance: number | null; closestMissTs: number | null;
    marketFallbackArmed: boolean; entryType: "LIMIT" | "MARKET_FALLBACK";
  };
  type Position = Setup & { fillIdx: number; tp1Touched: boolean; activeSl: number; breakevenMoved: boolean; bestFavorablePrice: number };
  const pending: Setup[] = [];
  const positions: Position[] = [];
  const recordNoFill = (p: Setup, reason: BacktestNoFillReport["noFillReason"], resolvedTs: number, detail?: BacktestNoFillReport["noFillDetail"]) => {
    reports.push({
      status: "NO_FILL", ts: p.createdAt, direction: p.direction, entry: p.entry,
      sl: p.sl, tp1: p.tp1, tp: p.tp, confluenceScore: p.confluenceScore,
      confluenceModules: p.confluenceModules, setupModel: p.setupModel, poiType: p.poiType,
      htfPdQualified: p.htfPdQualified,
      extremePoiFibPercent: p.extremePoiFibPercent,
      entryFibPercent: p.entryFibPercent,
      entryPdZone: p.entryPdZone,
      entryPdQualified: p.entryPdQualified,
      htfProtectedLevel: p.htfProtectedLevel,
      htfExternalBoundary: p.htfExternalBoundary,
      htfEquilibrium: p.htfEquilibrium,
      extremePoiPdRange: p.extremePoiPdRange,
      htfPdResult: resolveHtfPdReportResult(p.poiType, p.htfPdQualified),
      poiTs: p.poiTs, poiHigh: p.poiHigh, poiLow: p.poiLow, ltfConfirmation: p.ltfConfirmation,
      ltfChochType: p.ltfChochType,
      closestMissPrice: p.closestMissPrice, closestMissDistance: p.closestMissDistance,
      closestMissTs: p.closestMissTs,
      closestMissDistancePct: resolveClosestMissMetrics(p.direction, p.entry, p.risk, p.closestMissPrice).distancePct,
      closestMissDistanceR: resolveClosestMissMetrics(p.direction, p.entry, p.risk, p.closestMissPrice).distanceR,
      closestMissApproach: resolveClosestMissMetrics(p.direction, p.entry, p.risk, p.closestMissPrice).approach,
      noFillReason: reason, ...(detail ? { noFillDetail: detail } : {}), noFillResolvedTs: resolvedTs,
    });
  };

  const closePosition = (p: Position, exitReason: "SL" | "BE" | "TP1" | "TP2", exit: number, exitIdx: number) => {
    const signed = p.direction === "LONG" ? exit - p.entry : p.entry - exit;
    // A BE stop exits at entry, but the strategy's realized BE reward is the best
    // favorable excursion banked before retracement, less spread/fees/slippage.
    const rewardR = Math.max(0, p.direction === "LONG"
      ? (p.bestFavorablePrice - p.entry) / p.risk
      : (p.entry - p.bestFavorablePrice) / p.risk);
    const grossR = exitReason === "BE" ? rewardR : signed / p.risk;
    const r = grossR - p.friction;
    equity += r;
    const closestMissMetrics = resolveClosestMissMetrics(p.direction, p.entry, p.risk, p.closestMissPrice);
    const trade: BacktestTrade = {
      ts: candles[p.fillIdx].ts, resolvedTs: candles[exitIdx].ts, direction: p.direction, entry: p.entry, sl: p.sl,
      tp1: p.tp1, tp: p.tp, entryType: p.entryType, exit, outcome: r > 0 ? "WIN" : "LOSS", exitReason,
      tp1Touched: p.tp1Touched || exitReason === "TP1" || exitReason === "TP2",
      hitTP1: exitReason === "TP1", timedOut: false, unfilledRunner: false, r,
      reward: p.bestFavorablePrice,
      rewardR,
      breakevenMoved: p.breakevenMoved,
      confluenceScore: p.confluenceScore, confluenceModules: p.confluenceModules,
      setupModel: p.setupModel, poiType: p.poiType,
      htfPdQualified: p.htfPdQualified,
      extremePoiFibPercent: p.extremePoiFibPercent,
      entryFibPercent: p.entryFibPercent,
      entryPdZone: p.entryPdZone,
      entryPdQualified: p.entryPdQualified,
      htfProtectedLevel: p.htfProtectedLevel,
      htfExternalBoundary: p.htfExternalBoundary,
      htfEquilibrium: p.htfEquilibrium,
      extremePoiPdRange: p.extremePoiPdRange,
      htfPdResult: resolveHtfPdReportResult(p.poiType, p.htfPdQualified, r > 0 ? "WIN" : "LOSS"),
      poiHigh: p.poiHigh, poiLow: p.poiLow, ltfConfirmation: p.ltfConfirmation,
      ltfChochType: p.ltfChochType,
      closestMissPrice: p.closestMissPrice,
      closestMissDistance: p.closestMissDistance,
      closestMissTs: p.closestMissTs,
      closestMissDistancePct: closestMissMetrics.distancePct,
      closestMissDistanceR: closestMissMetrics.distanceR,
      closestMissApproach: closestMissMetrics.approach,
    };
    trades.push(trade);
    reports.push({ status: "FILLED", trade });
    equityCurve.push({ ts: candles[exitIdx].ts, equity });
  };

  const closedFeedCursors = new WeakMap<Candle[], (cutoff: number) => Candle[] | undefined>();
  const closeAtCutoff = (feed: Candle[] | undefined, cutoff: number, timeframe: Timeframe) => {
    if (!feed?.length) return undefined;
    let cursor = closedFeedCursors.get(feed);
    if (!cursor) { cursor = createClosedFeedCursor(feed, timeframe); closedFeedCursors.set(feed, cursor); }
    if (profiling) profile.closedUpToCalls++;
    const started = clock();
    const closed = cursor(cutoff);
    if (profiling) {
      profile.cutoffMs += clock() - started;
      profile.closedFeedCandlesReturned += closed?.length ?? 0;
    }
    return closed;
  };

  const expandingLtfPrefix: Candle[] = [];
  const pipelineCache = createPipelineOptimizationCache();
  const loopStarted = clock();

  // Each candle advances the single active pending order or open position.
  // A new setup is not evaluated while an earlier order or position is active.
  for (let i = window ?? 1; i < candles.length - 1; i += step) {
    const candle = candles[i];
    if (profiling) profile.loopIterations++;

    // Resolve already-open positions first. A stop wins if OHLC cannot establish intrabar order.
    for (let pIdx = positions.length - 1; pIdx >= 0; pIdx--) {
      const p = positions[pIdx];
      if (profiling) profile.tradeCandlesScanned++;
      // Track the full favorable excursion on every post-fill candle, including the exit candle.
      if (p.direction === "LONG") p.bestFavorablePrice = Math.max(p.bestFavorablePrice, candle.high);
      else p.bestFavorablePrice = Math.min(p.bestFavorablePrice, candle.low);
      const result = evaluatePositionCandle(candle, p.direction, p.activeSl, p.tp1, p.tp, fastTF);
      if (result) {
        p.tp1Touched = p.tp1Touched || result.tp1Touched;
        const resolvedReason = result.exitReason === "SL" && p.breakevenMoved ? "BE" : result.exitReason;
        const resolvedExit = resolvedReason === "BE" ? p.entry : result.exit;
        closePosition(p, resolvedReason, resolvedExit, i);
        positions.splice(pIdx, 1);
      } else {
        if (p.direction === "LONG" ? candle.high >= p.tp1 : candle.low <= p.tp1) p.tp1Touched = true;
        // Arm after this candle closes; the moved stop becomes actionable from the next candle.
        if (!p.breakevenMoved && !p.tp1Touched &&
            shouldMoveStopToBreakeven(candle, p.direction, p.entry, p.risk, p.tp1)) {
          p.activeSl = p.entry;
          p.breakevenMoved = true;
        }
      }
    }

    // Existing pending orders remain live until filled, SL/TP2-before-entry, or execution-OB close invalidation.
    for (let pIdx = pending.length - 1; pIdx >= 0; pIdx--) {
      const p = pending[pIdx];
      if (profiling) profile.fillCandlesScanned++;
      // A qualifying missed approach arms a market fallback only after this candle
      // closes. The next candle's open is the first causal executable backtest price.
      if (p.marketFallbackArmed) {
        const halfSpread = Math.max(0, p.spread) / 2;
        const rawOpen = candle.open;
        const executableEntry = p.direction === "LONG" ? rawOpen + halfSpread : rawOpen - halfSpread;
        const withinOneR = Number.isFinite(executableEntry) && Math.abs(executableEntry - p.entry) <= p.risk;
        const validGeometry = p.direction === "LONG"
          ? executableEntry > p.sl && executableEntry < p.tp
          : executableEntry < p.sl && executableEntry > p.tp;
        const nextRisk = Math.abs(executableEntry - p.sl);
        const meetsMinimumR = meetsMinimumRewardRisk(Math.abs(p.tp - executableEntry), nextRisk);
        const slAtOpen = p.direction === "LONG" ? rawOpen <= p.sl : rawOpen >= p.sl;
        const tp2AtOpen = p.direction === "LONG" ? rawOpen >= p.tp : rawOpen <= p.tp;
        pending.splice(pIdx, 1);
        if (withinOneR && validGeometry && meetsMinimumR && !slAtOpen && !tp2AtOpen) {
          const marketEntryFib = resolveEntryFibReport(executableEntry, p.direction, p.extremePoiPdRange);
          const marketSetup: Setup = {
            ...p, entry: executableEntry, risk: nextRisk,
            friction: frictionR(executableEntry, nextRisk, p.spread),
            ...marketEntryFib,
            entryType: "MARKET_FALLBACK", marketFallbackArmed: false,
          };
          const position: Position = {
            ...marketSetup, fillIdx: i, tp1Touched: false, activeSl: marketSetup.sl,
            breakevenMoved: false, bestFavorablePrice: executableEntry,
          };
          const stoppedOnFill = p.direction === "LONG" ? candle.low <= p.sl : candle.high >= p.sl;
          if (stoppedOnFill) closePosition(position, "SL", p.sl, i);
          else positions.push(position);
        } else {
          noFill++;
          if (slAtOpen) slBeforeEntry++;
          else if (tp2AtOpen) tp2BeforeEntry++;
          const rejectionDetail = !withinOneR ? "PRICE_OUTSIDE_ONE_R"
            : !validGeometry ? "INVALID_ENTRY_GEOMETRY"
            : !meetsMinimumR ? "BELOW_MINIMUM_RR" : undefined;
          if (slAtOpen) recordNoFill(p, "SL_BEFORE_ENTRY", candle.ts);
          else if (tp2AtOpen) recordNoFill(p, "TP2_BEFORE_ENTRY", candle.ts);
          else recordNoFill(p, "MARKET_FALLBACK_REJECTED", candle.ts, rejectionDetail);
        }
        continue;
      }
      const decision = evaluatePendingOrderCandle(candle, p.direction, p.entry, p.sl, p.tp1, p.tp, fastTF, p.executionObHigh, p.executionObLow);
      // Record the nearest edge of every candle that did not touch the OB mean,
      // including the candle that invalidates the pending order.
      if (decision !== "FILLED") {
        const candidate = closestNonTouchingPrice(candle, p.entry);
        if (candidate != null) {
          const distance = Math.abs(candidate - p.entry);
          if (p.closestMissDistance == null || distance < p.closestMissDistance) {
            p.closestMissPrice = candidate;
            p.closestMissDistance = distance;
            p.closestMissTs = candle.ts;
          }
        }
      }
      if (decision === "FILLED") {
        pending.splice(pIdx, 1);
        const position: Position = { ...p, fillIdx: i, tp1Touched: false, activeSl: p.sl, breakevenMoved: false, bestFavorablePrice: p.entry };
        // On the fill candle only the stop is actionable; target order is unknowable from OHLC.
        const stoppedOnFill = p.direction === "LONG" ? candle.low <= p.sl : candle.high >= p.sl;
        if (stoppedOnFill) closePosition(position, "SL", p.sl, i);
        else positions.push(position);
      } else if (decision === "PENDING") {
        const expectedSide = p.direction === "LONG" ? candle.close > p.entry : candle.close < p.entry;
        const closeDistance = Math.abs(candle.close - p.entry);
        if (expectedSide && closeDistance <= p.risk) p.marketFallbackArmed = true;
      } else if (decision === "SL_BEFORE_ENTRY" || decision === "TP2_BEFORE_ENTRY" || decision === "EXECUTION_OB_INVALIDATED") {
        pending.splice(pIdx, 1);
        noFill++;
        if (decision === "SL_BEFORE_ENTRY") slBeforeEntry++;
        else if (decision === "TP2_BEFORE_ENTRY") tp2BeforeEntry++;
        recordNoFill(p, decision, candle.ts);
      }
    }

    const sliceEnd = i;
    let slice: Candle[];
    if (window == null) {
      for (let k = expandingLtfPrefix.length; k < sliceEnd; k++) expandingLtfPrefix.push(candles[k]);
      slice = expandingLtfPrefix;
    } else {
      slice = candles.slice(i - window, sliceEnd);
    }
    if (!slice.length) continue;
    if (profiling) {
      profile.totalLtfCandlesEvaluated += slice.length;
      profile.maxLtfWindow = Math.max(profile.maxLtfWindow, slice.length);
    }
    const cutoff = closedLtfCandleCutoff(slice[slice.length - 1], matrix.ltf);
    const closedMtf = closeAtCutoff(opts.mtfCandles, cutoff, matrix.mtf);
    const closedHtf = closeAtCutoff(opts.htfCandles, cutoff, matrix.htf);
    // When native provider feeds were supplied, wait for their first closed bars
    // rather than silently synthesizing MTF/HTF candles from the LTF stream.
    if ((opts.mtfCandles && !closedMtf?.length) || (opts.htfCandles && !closedHtf?.length)) continue;

    // Enforce the UI's one-position-at-a-time execution contract. This also
    // prevents stacking duplicate pending limits while an earlier POI is live.
    if (pending.length > 0 || positions.length > 0) {
      busySkips++;
      if (profiling) profile.busySkips++;
      continue;
    }
    scored++;
    const engineStarted = clock();
    const cutoffBeforeEngine = profile.cutoffMs;
    const res = processSMCStream({
      symbol, matrix, mode, ltfCandles: slice,
      mtfCandles: closedMtf,
      htfCandles: closedHtf,
      btc: opts.btc ? (() => {
        const macro = closeAtCutoff(opts.btc!.macro, cutoff, matrix.htf);
        const inter = closeAtCutoff(opts.btc!.inter, cutoff, matrix.mtf);
        const micro = closeAtCutoff(opts.btc!.micro, cutoff, matrix.ltf);
        return macro?.length && micro?.length
          ? { macro, inter: inter ?? [], micro } : undefined;
      })() : undefined,
      requirePoiReach: true, assetType: opts.assetType,
      profileDiagnostics: profiling ? { stageMs: profile.pipelineStageMs, stageCalls: profile.pipelineStageCalls } : undefined,
      optimizationCache: pipelineCache,
    });
    if (profiling) {
      profile.engineMs += Math.max(0, clock() - engineStarted - (profile.cutoffMs - cutoffBeforeEngine));
      profile.engineCalls++;
    }
    if (!res.confluence.triggered || !res.ltfTrigger) {
      // Only count reasons explicitly emitted by the institutional state machine.
      // A missing ltfTrigger is not evidence that post-tap CHoCH/SCOB was evaluated:
      // most rejected evaluations stop at an earlier structural stage.
      const reasons = [...new Set((res.institutionalRejectionReasons ?? [])
        .filter((reason) => typeof reason === "string" && reason.trim().length > 0))];
      const primaryReason = reasons[0] ?? "Institutional engine rejected without a reason";
      institutionalRejections[primaryReason] = (institutionalRejections[primaryReason] ?? 0) + 1;
      for (const reason of reasons.length ? reasons : [primaryReason]) {
        institutionalRejectionConditions[reason] = (institutionalRejectionConditions[reason] ?? 0) + 1;
      }
      continue;
    }

    const entry = res.entryConservative;
    const sl = res.stopLoss;
    const tp = res.tp2;
    const tp1 = res.tp1;
    // The Primary HTF OB remains the institutional parent POI. The actual entry
    // must come from a separate, valid post-tap LTF Execution OB and its mandatory FVG.
    const primaryOb = res.institutionalOb;
    if (!isValidInstitutionalOb(primaryOb, res.direction)) {
      filtered++;
      const reason = "Institutional authorization returned a missing or invalid Primary HTF OB.";
      institutionalRejections[reason] = (institutionalRejections[reason] ?? 0) + 1;
      institutionalRejectionConditions[reason] = (institutionalRejectionConditions[reason] ?? 0) + 1;
      continue;
    }
    const executionOb = res.institutionalExecutionOb;
    if (!isValidInstitutionalOb(executionOb, res.direction)) {
      filtered++;
      const reason = "Institutional authorization returned a missing or invalid LTF Execution OB.";
      institutionalRejections[reason] = (institutionalRejections[reason] ?? 0) + 1;
      institutionalRejectionConditions[reason] = (institutionalRejectionConditions[reason] ?? 0) + 1;
      continue;
    }
    const executionFvg = res.institutionalExecutionFvg;
    const validExecutionFvg = !!executionFvg &&
      executionFvg.direction === res.direction &&
      [executionFvg.high, executionFvg.low, executionFvg.mid, executionFvg.ts].every(Number.isFinite) &&
      executionFvg.low > 0 && executionFvg.high > executionFvg.low &&
      executionFvg.ts >= executionOb.ts;
    if (!validExecutionFvg) {
      filtered++;
      const reason = "Institutional LTF Execution OB is missing its mandatory displacement-linked FVG.";
      institutionalRejections[reason] = (institutionalRejections[reason] ?? 0) + 1;
      institutionalRejectionConditions[reason] = (institutionalRejectionConditions[reason] ?? 0) + 1;
      continue;
    }
    const executionObEntry = institutionalObEntryPrice(executionOb, res.direction);
    const entryTolerance = Math.max(1e-10, Math.abs(executionObEntry) * 1e-10);
    if (!Number.isFinite(entry) || Math.abs(entry - executionObEntry) > entryTolerance) {
      filtered++;
      const reason = "Institutional entry does not match the proximal LTF Execution OB boundary.";
      institutionalRejections[reason] = (institutionalRejections[reason] ?? 0) + 1;
      institutionalRejectionConditions[reason] = (institutionalRejectionConditions[reason] ?? 0) + 1;
      continue;
    }
    // Keep the parent POI in the setup identity, but distinguish separate
    // post-tap execution OBs belonging to that same Primary HTF OB.
    const setupKey = `${backtestPoiIdentity(res.direction, primaryOb.ts, primaryOb.high, primaryOb.low)}|EXEC|${backtestPoiIdentity(res.direction, executionOb.ts, executionOb.high, executionOb.low)}`;
    if (seenSetups.has(setupKey)) {
      duplicateSetupsSkipped++;
      continue;
    }
    seenSetups.add(setupKey);
    qualified++;
    const risk = Math.abs(entry - sl);
    if (risk <= 0 || !isFinite(risk) || !isFinite(entry) || !isFinite(tp)) { filtered++; continue; }
    const dir = res.direction;
    if (dir === "LONG" ? sl >= entry || tp <= entry : sl <= entry || tp >= entry) { filtered++; continue; }

    const spread = res.spread ?? estimatedSpread(entry, symbol, opts.assetType);
    // res.ltfTrigger is sourced from the institutional state machine and is the
    // authoritative post-tap confirmation; do not re-derive it from legacy detectors.
    const ltfConfirmation = res.ltfTrigger;
    const poiMidpoint = (primaryOb.high + primaryOb.low) / 2;
    // Keep POI and execution-entry Fib values on the same captured HTF range.
    const poiFibReport = resolveEntryFibReport(poiMidpoint, dir, res.extremePoiPdRange);
    const entryFibReport = resolveEntryFibReport(entry, dir, res.extremePoiPdRange);
    const setup: Setup = {
      direction: dir, entry, sl, tp1, tp, risk, spread,
      friction: frictionR(entry, risk, spread), key: setupKey, createdAt: candle.ts,
      setupModel: res.setupModel === "SETUP_3_INSTITUTIONAL" ? "SETUP_3_INSTITUTIONAL" : "UNKNOWN",
      poiType: res.poiTrack ?? "UNKNOWN", htfPdQualified: res.htfPdQualified ?? null,
      extremePoiFibPercent: poiFibReport.entryFibPercent,
      ...entryFibReport,
      htfProtectedLevel: res.extremePoiPdRange
        ? (dir === "LONG" ? res.extremePoiPdRange.low : res.extremePoiPdRange.high)
        : null,
      htfExternalBoundary: res.extremePoiPdRange
        ? (dir === "LONG" ? res.extremePoiPdRange.high : res.extremePoiPdRange.low)
        : null,
      htfEquilibrium: res.extremePoiPdRange?.equilibrium ?? null,
      extremePoiPdRange: res.extremePoiPdRange ?? null,
      poiTs: primaryOb.ts, poiHigh: primaryOb.high, poiLow: primaryOb.low,
      ltfConfirmation,
      ltfChochType: res.ltfChochType,
      executionObHigh: executionOb.high,
      executionObLow: executionOb.low,
      confluenceScore: res.confluence.total,
      confluenceModules: res.confluence.modules.map((module) => ({ ...module })),
      closestMissPrice: null, closestMissDistance: null, closestMissTs: null,
      marketFallbackArmed: false, entryType: "LIMIT",
    };
    // Pattern Memory is deliberately absent from setup authorization and execution.
    // Every setup accepted by Core SMC proceeds through the normal fill/outcome rules.
    // The signal is calculated from candles ending at i-1, so this order becomes active
    // at candle i. Evaluate that first eligible candle now instead of skipping it until i+1.
    const firstDecision = evaluatePendingOrderCandle(candle, setup.direction, setup.entry, setup.sl, setup.tp1, setup.tp, fastTF, setup.executionObHigh, setup.executionObLow);
    const firstMissPrice = firstDecision === "FILLED" ? null : closestNonTouchingPrice(candle, setup.entry);
    if (firstMissPrice != null) {
      setup.closestMissPrice = firstMissPrice;
      setup.closestMissDistance = Math.abs(firstMissPrice - setup.entry);
      setup.closestMissTs = candle.ts;
    }
    if (firstDecision === "FILLED") {
      const position: Position = {
        ...setup, fillIdx: i, tp1Touched: false, activeSl: setup.sl,
        breakevenMoved: false, bestFavorablePrice: setup.entry,
      };
      const stoppedOnFill = setup.direction === "LONG" ? candle.low <= setup.sl : candle.high >= setup.sl;
      if (stoppedOnFill) closePosition(position, "SL", setup.sl, i);
      else positions.push(position);
    } else if (firstDecision === "SL_BEFORE_ENTRY") {
      noFill++;
      slBeforeEntry++;
      recordNoFill(setup, firstDecision, candle.ts);
    } else if (firstDecision === "TP2_BEFORE_ENTRY" || firstDecision === "EXECUTION_OB_INVALIDATED") {
      noFill++;
      if (firstDecision === "TP2_BEFORE_ENTRY") tp2BeforeEntry++;
      recordNoFill(setup, firstDecision, candle.ts);
    } else {
      const expectedSide = setup.direction === "LONG" ? candle.close > setup.entry : candle.close < setup.entry;
      if (firstDecision === "PENDING" && expectedSide && Math.abs(candle.close - setup.entry) <= setup.risk) {
        setup.marketFallbackArmed = true;
      }
      pending.push(setup);
    }
  }

  // Orders still waiting for entry when available history ends are reported separately
  // from invalidated orders; they are not silently discarded or counted as trades.
  for (const p of pending) {
    noFill++;
    recordNoFill(p, "END_OF_DATA", candles[candles.length - 1]?.ts ?? p.createdAt);
  }

  if (profiling) {
    profile.pipelineCacheHits = pipelineCache.hits;
    profile.pipelineCacheMisses = pipelineCache.misses;
    profile.loopMs = clock() - loopStarted;
    profile.nonEngineLoopMs = Math.max(0, profile.loopMs - profile.engineMs);
  }
  const summaryStarted = clock();
  const wins = trades.filter((t) => t.outcome === "WIN");
  const losses = trades.filter((t) => t.outcome === "LOSS");
  const grossWin = wins.reduce((a, t) => a + Math.max(0, t.r), 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + Math.min(0, t.r), 0));
  if (profiling) {
    profile.summaryMs = clock() - summaryStarted;
    profile.totalMs = clock() - totalStarted;
  }
  return {
    ...(profiling ? { diagnostics: profile } : {}),
    trades,
    reports: reports.sort((a, b) => {
      const aTs = a.status === "FILLED" ? a.trade.ts : a.ts;
      const bTs = b.status === "FILLED" ? b.trade.ts : b.ts;
      return aTs - bTs;
    }),
    winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    totalTrades: trades.length,
    avgR: trades.length ? trades.reduce((a, t) => a + t.r, 0) / trades.length : 0,
    equityCurve,
    signalsScored: scored,
    institutionalRejections,
    institutionalRejectionConditions,
    duplicateSetupsSkipped,
    busySkips,
    openPositionsAtEnd: positions.length,
    qualifiedSignals: qualified,
    filteredSetups: filtered,
    patternMemoryRejected,
    noFillSetups: noFill,
    slBeforeEntry,
    tp2BeforeEntry,
    slHits: trades.filter((t) => t.exitReason === "SL").length,
    tp1Hits: trades.filter((t) => t.exitReason === "TP1").length,
    tp1Touches: trades.filter((t) => t.tp1Touched).length,
    tp2Hits: trades.filter((t) => t.exitReason === "TP2").length,
    timedOutTrades: 0,
    unfilledRunners,
  };
}


/**
 * Run the Core SMC backtester exactly once, then derive Pattern Memory evidence
 * from its resolved trades. Historical evidence is learning data only: it never
 * gates, rewrites, or replays setup execution.
 */
export function runBacktest(opts: BacktestOptions): BacktestResult {
  const result = runBacktestPass(opts);
  const scope: PatternScope = {
    symbol: opts.symbol,
    matrix: opts.matrix.name,
    mode: opts.mode === "strict" ? "strict" : "frequency",
    source: "BACKTEST",
  };
  const evidence = buildPatternOutcomes(result.trades, scope);
  return { ...result, patternMemoryRejected: 0, patternMemoryEvidence: evidence };
}
