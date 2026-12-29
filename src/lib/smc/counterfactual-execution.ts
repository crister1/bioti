import type { Candle } from "./types";
import type { BacktestNoFillReport } from "./backtest";

export type CounterfactualModel = "ORIGINAL_LIMIT" | "ADAPTIVE_LIMIT" | "NEXT_CANDLE_MARKET";
export type CounterfactualOutcome = "TP1" | "TP2" | "SL" | "NO_FILL" | "INVALID_RR" | "UNAVAILABLE";

export interface CounterfactualCosts {
  spreadBps: number;
  slippageBps: number;
  feeRate: number;
  minimumR: number;
}

export interface CounterfactualTrade {
  model: CounterfactualModel;
  outcome: CounterfactualOutcome;
  entry: number | null;
  exit: number | null;
  entryTs: number | null;
  exitTs: number | null;
  grossR: number | null;
  netR: number | null;
  risk: number | null;
  costR: number | null;
  reason: string;
}

export interface CounterfactualSetupResult {
  setupTs: number;
  direction: "LONG" | "SHORT";
  noFillReason: BacktestNoFillReport["noFillReason"];
  originalEntry: number;
  adaptiveEntry: number | null;
  closestMissTs: number | null;
  noFillResolvedTs: number | null;
  models: Record<CounterfactualModel, CounterfactualTrade>;
}

const DEFAULT_COSTS: CounterfactualCosts = {
  spreadBps: 2, slippageBps: 1, feeRate: 0.0005, minimumR: 3,
};

function adverseEntry(price: number, direction: "LONG" | "SHORT", costs: CounterfactualCosts): number {
  const bps = (costs.spreadBps + costs.slippageBps) / 10_000;
  return direction === "LONG" ? price * (1 + bps) : price * (1 - bps);
}

function adverseExit(price: number, direction: "LONG" | "SHORT", costs: CounterfactualCosts): number {
  const bps = (costs.spreadBps + costs.slippageBps) / 10_000;
  return direction === "LONG" ? price * (1 - bps) : price * (1 + bps);
}

function signedR(direction: "LONG" | "SHORT", entry: number, exit: number, risk: number): number {
  return (direction === "LONG" ? exit - entry : entry - exit) / risk;
}

function empty(model: CounterfactualModel, outcome: CounterfactualOutcome, reason: string): CounterfactualTrade {
  return { model, outcome, entry: null, exit: null, entryTs: null, exitTs: null,
    grossR: null, netR: null, risk: null, costR: null, reason };
}

function resolveFilledTrade(
  model: CounterfactualModel, report: BacktestNoFillReport, candles: Candle[],
  fillIndex: number, rawEntry: number, fastTimeframe: boolean, costs: CounterfactualCosts,
): CounterfactualTrade {
  const entry = adverseEntry(rawEntry, report.direction, costs);
  const risk = Math.abs(entry - report.sl);
  const reward = Math.abs(report.tp - entry);
  const entryInsideOriginalRiskAndTarget = report.direction === "LONG"
    ? entry > report.sl && entry < report.tp
    : entry < report.sl && entry > report.tp;
  if (!entryInsideOriginalRiskAndTarget || !Number.isFinite(risk) || risk <= 0 || reward / risk < costs.minimumR) {
    return { ...empty(model, "INVALID_RR", "Actual executable entry no longer meets minimum R:R."),
      entry, entryTs: candles[fillIndex].ts, risk };
  }
  for (let i = fillIndex; i < candles.length; i++) {
    const bar = candles[i];
    const slHit = report.direction === "LONG" ? bar.low <= report.sl : bar.high >= report.sl;
    const tp1Hit = report.direction === "LONG" ? bar.high >= report.tp1 : bar.low <= report.tp1;
    const tp2Hit = report.direction === "LONG" ? bar.high >= report.tp : bar.low <= report.tp;
    let rawExit: number | null = null;
    let outcome: CounterfactualOutcome | null = null;
    if (slHit) { rawExit = report.sl; outcome = "SL"; }
    else if (fastTimeframe && tp1Hit) { rawExit = report.tp1; outcome = "TP1"; }
    else if (tp2Hit) { rawExit = report.tp; outcome = "TP2"; }
    if (rawExit != null && outcome) {
      const exit = adverseExit(rawExit, report.direction, costs);
      const grossR = signedR(report.direction, entry, rawExit, risk);
      const feeCost = (entry + exit) * costs.feeRate / risk;
      const netR = signedR(report.direction, entry, exit, risk) - feeCost;
      return { model, outcome, entry, exit, entryTs: candles[fillIndex].ts, exitTs: bar.ts,
        grossR, netR, risk, costR: grossR - netR, reason: "Resolved using chronological closed-candle OHLC." };
    }
  }
  return { ...empty(model, "UNAVAILABLE", "No exit resolution exists in the supplied candle history."),
    entry, entryTs: candles[fillIndex].ts, risk };
}

/** Research-only replay. It never mutates production reports or execution rules. */
export function compareCounterfactualExecution(
  report: BacktestNoFillReport, candles: Candle[], fastTimeframe: boolean,
  costs: CounterfactualCosts = DEFAULT_COSTS,
): CounterfactualSetupResult {
  const afterSignal = candles.findIndex((bar) => bar.ts > report.ts);
  const unavailable = (model: CounterfactualModel, reason: string) => empty(model, "UNAVAILABLE", reason);
  const original = empty("ORIGINAL_LIMIT", "NO_FILL", "Original production report is classified NO_FILL.");
  if (afterSignal < 0) {
    return { setupTs: report.ts, direction: report.direction, noFillReason: report.noFillReason,
      originalEntry: report.entry, adaptiveEntry: null, closestMissTs: report.closestMissTs,
      noFillResolvedTs: report.noFillResolvedTs ?? null,
      models: { ORIGINAL_LIMIT: original,
        ADAPTIVE_LIMIT: unavailable("ADAPTIVE_LIMIT", "No candles after setup timestamp."),
        NEXT_CANDLE_MARKET: unavailable("NEXT_CANDLE_MARKET", "No next candle after setup timestamp.") } };
  }

  // Market model uses only the next candle open, never a later observed price.
  const market = resolveFilledTrade("NEXT_CANDLE_MARKET", report, candles, afterSignal,
    candles[afterSignal].open, fastTimeframe, costs);

  // Adaptive order is activated only after the completed closest-approach candle.
  const approachIndex = report.closestMissTs == null ? -1
    : candles.findIndex((bar) => bar.ts === report.closestMissTs);
  const expectedSide = report.closestMissPrice != null &&
    (report.direction === "LONG" ? report.closestMissPrice > report.entry : report.closestMissPrice < report.entry);
  let adaptive: CounterfactualTrade;
  if (approachIndex < 0 || report.closestMissPrice == null || !expectedSide) {
    adaptive = unavailable("ADAPTIVE_LIMIT", "No timestamped expected-side closest approach is available.");
  } else if (report.noFillResolvedTs != null && report.closestMissTs! >= report.noFillResolvedTs) {
    adaptive = unavailable("ADAPTIVE_LIMIT", "Closest approach occurred on or after the invalidation candle; repricing would use hindsight.");
  } else {
    const adaptiveEntry = report.closestMissPrice;
    let fillIndex = -1;
    for (let i = approachIndex + 1; i < candles.length; i++) {
      const bar = candles[i];
      const touched = bar.low <= adaptiveEntry && bar.high >= adaptiveEntry;
      const slBefore = report.direction === "LONG" ? bar.low <= report.sl : bar.high >= report.sl;
      const tp2Before = report.direction === "LONG" ? bar.high >= report.tp : bar.low <= report.tp;
      if (touched) { fillIndex = i; break; }
      if (slBefore || tp2Before) break;
    }
    adaptive = fillIndex < 0
      ? { ...empty("ADAPTIVE_LIMIT", "NO_FILL", "Repriced limit was not touched before SL/TP2 invalidation or end of data."),
          entry: adaptiveEntry, entryTs: report.closestMissTs,
          risk: Math.abs(adverseEntry(adaptiveEntry, report.direction, costs) - report.sl) }
      : resolveFilledTrade("ADAPTIVE_LIMIT", report, candles, fillIndex, adaptiveEntry, fastTimeframe, costs);
  }

  return { setupTs: report.ts, direction: report.direction, noFillReason: report.noFillReason,
    originalEntry: report.entry, adaptiveEntry: report.closestMissPrice, closestMissTs: report.closestMissTs,
    noFillResolvedTs: report.noFillResolvedTs ?? null,
    models: { ORIGINAL_LIMIT: original, ADAPTIVE_LIMIT: adaptive, NEXT_CANDLE_MARKET: market } };
}

export function summarizeCounterfactual(results: CounterfactualSetupResult[]) {
  const models: CounterfactualModel[] = ["ORIGINAL_LIMIT", "ADAPTIVE_LIMIT", "NEXT_CANDLE_MARKET"];
  return Object.fromEntries(models.map((model) => {
    const trades = results.map((result) => result.models[model]);
    const filled = trades.filter((trade) => trade.entry != null && trade.exit != null);
    const wins = filled.filter((trade) => trade.netR != null && trade.netR > 0);
    const losses = filled.filter((trade) => trade.netR != null && trade.netR < 0);
    const grossWin = wins.reduce((sum, trade) => sum + (trade.netR ?? 0), 0);
    const grossLoss = Math.abs(losses.reduce((sum, trade) => sum + (trade.netR ?? 0), 0));
    return [model, {
      setups: trades.length, filled: filled.length,
      tp1: filled.filter((trade) => trade.outcome === "TP1").length,
      tp2: filled.filter((trade) => trade.outcome === "TP2").length,
      sl: filled.filter((trade) => trade.outcome === "SL").length,
      noFill: trades.filter((trade) => trade.outcome === "NO_FILL").length,
      invalidRr: trades.filter((trade) => trade.outcome === "INVALID_RR").length,
      winRate: filled.length ? wins.length / filled.length * 100 : 0,
      averageNetR: filled.length ? filled.reduce((sum, trade) => sum + (trade.netR ?? 0), 0) / filled.length : 0,
      profitFactor: grossLoss ? grossWin / grossLoss : grossWin ? Infinity : 0,
      totalCostR: filled.reduce((sum, trade) => sum + (trade.costR ?? 0), 0),
    }];
  }));
}

export interface CounterfactualStudy {
  results: CounterfactualSetupResult[];
  allNoFills: ReturnType<typeof summarizeCounterfactual>;
  tp2BeforeEntry: ReturnType<typeof summarizeCounterfactual>;
  tp2BeforeEntryCount: number;
}

/** Run the research replay over the NO_FILL reports from one symbol/matrix/mode backtest. */
export function runCounterfactualStudy(
  reports: BacktestNoFillReport[],
  candles: Candle[],
  fastTimeframe: boolean,
  costs: CounterfactualCosts = DEFAULT_COSTS,
): CounterfactualStudy {
  const results = reports.map((report) =>
    compareCounterfactualExecution(report, candles, fastTimeframe, costs));
  const tp2Results = results.filter((result) => result.noFillReason === "TP2_BEFORE_ENTRY");
  return {
    results,
    allNoFills: summarizeCounterfactual(results),
    tp2BeforeEntry: summarizeCounterfactual(tp2Results),
    tp2BeforeEntryCount: tp2Results.length,
  };
}
