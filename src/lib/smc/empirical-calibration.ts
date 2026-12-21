import type { BacktestTrade } from "./backtest";

export type CalibrationSource = "SCORE_AND_REGIME" | "SCORE_BAND" | "ALL_TRADES" | "INSUFFICIENT";

export interface EmpiricalWinEstimate {
  probability: number | null;
  lowerBound: number | null;
  upperBound: number | null;
  sampleSize: number;
  wins: number;
  source: CalibrationSource;
  scoreBand: string;
  regime: string;
  minimumSamples: number;
}

export interface CalibrationReliabilityBin {
  bucket: string;
  predictions: number;
  meanPredicted: number;
  observedWinRate: number;
}

export interface EmpiricalCalibrationReport {
  method: "EXPANDING_WALK_FORWARD";
  minimumSamples: number;
  eligibleTrades: number;
  excludedTradesWithoutChronology: number;
  scoredPredictions: number;
  insufficientPredictions: number;
  brierScore: number | null;
  logLoss: number | null;
  reliability: CalibrationReliabilityBin[];
}

interface Counts { trades: number; wins: number }

const DEFAULT_MINIMUM_SAMPLES = 30;
const Z_95 = 1.959963984540054;

export function scoreBand(score: number | undefined): string {
  if (!Number.isFinite(score)) return "UNKNOWN";
  if (score! < 70) return "BELOW_70";
  if (score! < 80) return "70-79";
  if (score! < 90) return "80-89";
  return "90+";
}

function regimeOf(trade: BacktestTrade): string {
  return trade.marketRegime?.regime ?? "UNKNOWN";
}

function validResolvedTrade(trade: BacktestTrade): boolean {
  return Number.isFinite(trade.r) &&
    Number.isFinite(trade.signalTs) &&
    Number.isFinite(trade.resolvedTs) &&
    trade.resolvedTs! > trade.signalTs!;
}

function addCount(map: Map<string, Counts>, key: string, win: boolean): void {
  const value = map.get(key) ?? { trades: 0, wins: 0 };
  value.trades++;
  if (win) value.wins++;
  map.set(key, value);
}

function wilson(wins: number, total: number): { lower: number; upper: number } {
  if (total <= 0) return { lower: 0, upper: 1 };
  const p = wins / total;
  const z2 = Z_95 * Z_95;
  const denominator = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denominator;
  const margin = (Z_95 * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denominator;
  return { lower: Math.max(0, center - margin), upper: Math.min(1, center + margin) };
}

function estimateFromCounts(
  counts: Counts,
  source: Exclude<CalibrationSource, "INSUFFICIENT">,
  context: { scoreBand: string; regime: string },
  minimumSamples: number,
): EmpiricalWinEstimate {
  const interval = wilson(counts.wins, counts.trades);
  return {
    probability: (counts.wins + 1) / (counts.trades + 2),
    lowerBound: interval.lower,
    upperBound: interval.upper,
    sampleSize: counts.trades,
    wins: counts.wins,
    source,
    scoreBand: context.scoreBand,
    regime: context.regime,
    minimumSamples,
  };
}

function chooseCounts(
  exact: Counts | undefined,
  score: Counts | undefined,
  all: Counts | undefined,
  context: { scoreBand: string; regime: string },
  minimumSamples: number,
): EmpiricalWinEstimate {
  if (exact && exact.trades >= minimumSamples) return estimateFromCounts(exact, "SCORE_AND_REGIME", context, minimumSamples);
  if (score && score.trades >= minimumSamples) return estimateFromCounts(score, "SCORE_BAND", context, minimumSamples);
  if (all && all.trades >= minimumSamples) return estimateFromCounts(all, "ALL_TRADES", context, minimumSamples);
  const available = [exact, score, all].filter((v): v is Counts => Boolean(v))
    .sort((a, b) => b.trades - a.trades)[0] ?? { trades: 0, wins: 0 };
  return {
    probability: null,
    lowerBound: null,
    upperBound: null,
    sampleSize: available.trades,
    wins: available.wins,
    source: "INSUFFICIENT",
    scoreBand: context.scoreBand,
    regime: context.regime,
    minimumSamples,
  };
}

/**
 * Estimates a READY setup from outcomes that had fully resolved before asOf.
 * Legacy cached rows without signalTs/resolvedTs are excluded because their
 * chronology cannot be proven and using them could leak future outcomes.
 */
export function estimateEmpiricalWinProbability(
  trades: BacktestTrade[],
  context: { confluence: number; regime: string },
  asOf = Date.now(),
  minimumSamples = DEFAULT_MINIMUM_SAMPLES,
): EmpiricalWinEstimate {
  const band = scoreBand(context.confluence);
  const regime = context.regime || "UNKNOWN";
  const counts = new Map<string, Counts>();
  const scoreCounts = new Map<string, Counts>();
  let all: Counts | undefined;
  for (const trade of trades) {
    if (!validResolvedTrade(trade) || trade.resolvedTs! >= asOf) continue;
    const win = trade.r > 0;
    const tradeBand = scoreBand(trade.confluence);
    const tradeRegime = regimeOf(trade);
    addCount(counts, tradeBand + "|" + tradeRegime, win);
    addCount(scoreCounts, tradeBand, win);
    all ??= { trades: 0, wins: 0 };
    all.trades++;
    if (win) all.wins++;
  }
  return chooseCounts(counts.get(band + "|" + regime), scoreCounts.get(band), all, { scoreBand: band, regime }, minimumSamples);
}

/**
 * Expanding-window walk-forward evaluation. A trade is predicted only from
 * outcomes whose resolvedTs is strictly earlier than that trade's signalTs.
 */
export function buildEmpiricalCalibrationReport(
  trades: BacktestTrade[],
  minimumSamples = DEFAULT_MINIMUM_SAMPLES,
): EmpiricalCalibrationReport {
  const eligible = trades.filter(validResolvedTrade);
  const orderedSignals = [...eligible].sort((a, b) => a.signalTs! - b.signalTs! || a.ts - b.ts);
  const orderedOutcomes = [...eligible].sort((a, b) => a.resolvedTs! - b.resolvedTs! || a.signalTs! - b.signalTs!);
  const exactCounts = new Map<string, Counts>();
  const scoreCounts = new Map<string, Counts>();
  const all: Counts = { trades: 0, wins: 0 };
  const reliability = new Map<number, { count: number; predicted: number; wins: number }>();
  let outcomeIndex = 0;
  let scoredPredictions = 0;
  let brierTotal = 0;
  let logLossTotal = 0;

  for (const target of orderedSignals) {
    while (outcomeIndex < orderedOutcomes.length && orderedOutcomes[outcomeIndex].resolvedTs! < target.signalTs!) {
      const prior = orderedOutcomes[outcomeIndex++];
      const win = prior.r > 0;
      const band = scoreBand(prior.confluence);
      addCount(exactCounts, band + "|" + regimeOf(prior), win);
      addCount(scoreCounts, band, win);
      all.trades++;
      if (win) all.wins++;
    }

    const band = scoreBand(target.confluence);
    const regime = regimeOf(target);
    const estimate = chooseCounts(
      exactCounts.get(band + "|" + regime),
      scoreCounts.get(band),
      all,
      { scoreBand: band, regime },
      minimumSamples,
    );
    if (estimate.probability == null) continue;

    const actual = target.r > 0 ? 1 : 0;
    const p = Math.min(1 - 1e-6, Math.max(1e-6, estimate.probability));
    brierTotal += (p - actual) ** 2;
    logLossTotal += -(actual * Math.log(p) + (1 - actual) * Math.log(1 - p));
    scoredPredictions++;
    const bucketIndex = Math.min(9, Math.floor(p * 10));
    const bucket = reliability.get(bucketIndex) ?? { count: 0, predicted: 0, wins: 0 };
    bucket.count++;
    bucket.predicted += p;
    bucket.wins += actual;
    reliability.set(bucketIndex, bucket);
  }

  return {
    method: "EXPANDING_WALK_FORWARD",
    minimumSamples,
    eligibleTrades: eligible.length,
    excludedTradesWithoutChronology: trades.length - eligible.length,
    scoredPredictions,
    insufficientPredictions: eligible.length - scoredPredictions,
    brierScore: scoredPredictions ? brierTotal / scoredPredictions : null,
    logLoss: scoredPredictions ? logLossTotal / scoredPredictions : null,
    reliability: [...reliability.entries()].sort((a, b) => a[0] - b[0]).map(([index, bucket]) => ({
      bucket: (index * 10) + "-" + ((index + 1) * 10) + "%",
      predictions: bucket.count,
      meanPredicted: bucket.predicted / bucket.count,
      observedWinRate: bucket.wins / bucket.count,
    })),
  };
}
