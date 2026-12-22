import type { BacktestResult, BacktestTrade } from "./backtest";
import { buildEmpiricalCalibrationReport } from "./empirical-calibration";

/**
 * Persistent backtest ledger.
 *
 * Exchanges only serve a limited window of history (MEXC caps a paged pull at a few thousand
 * bars), so a single sweep can only ever see the recent past. Every run is therefore merged
 * into a per-symbol / per-matrix / per-mode ledger in localStorage and deduplicated by trade
 * timestamp: as the app is used over days the sample keeps growing well beyond whatever the
 * API can return in one call, and stats are recomputed from the accumulated ledger.
 */

// v2 intentionally isolates corrected net-P&L semantics from legacy v1 ledgers.
const PREFIX = "bioti.bt.v2";
const MAX_TRADES = 5000;

export interface CachedLedger {
  key: string;
  trades: BacktestTrade[];
  filteredSetups: number;
  noFillSetups: number;
  updatedAt: number;
  /** Oldest and newest candle timestamp ever swept for this key. */
  coveredFrom: number;
  coveredTo: number;
  rejectedHtfBias?: number;
  rejectedPoi?: number;
  rejectedPrematureLtf?: number;
  rejectedEntryDistance?: number;
  rejectedStopGeometry?: number;
  rejectedTargetReward?: number;
  rejectedFriction?: number;
}

export function ledgerKey(p: { symbol: string; matrix: string; mode: string }): string {
  return `${PREFIX}:${p.symbol}:${p.matrix}:${p.mode}`;
}

function safeParse(raw: string | null): CachedLedger | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as CachedLedger;
    return Array.isArray(v?.trades) ? v : null;
  } catch {
    return null;
  }
}

export function loadLedger(key: string): CachedLedger | null {
  if (typeof window === "undefined") return null;
  return safeParse(window.localStorage.getItem(key));
}

export function clearLedger(key: string): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(key);
}

/** Recompute the headline stats from an arbitrary trade set. */
export function statsFromTrades(
  trades: BacktestTrade[],
  extras: {
    filteredSetups: number;
    noFillSetups: number;
    signalsScored?: number;
    qualifiedSignals?: number;
    rejectedHtfBias?: number;
    rejectedPoi?: number;
    rejectedPrematureLtf?: number;
    rejectedEntryDistance?: number;
    rejectedStopGeometry?: number;
    rejectedTargetReward?: number;
    rejectedFriction?: number;
  },
): BacktestResult {
  // A confirmed TP1 touch counts as a win even when fees make the partial net R
  // slightly negative. Keep profitability metrics based on actual realized net R.
  const sorted = [...trades]
    .map((trade) => ({
      ...trade,
      outcome: trade.tp1Touched || (Number.isFinite(trade.r) && trade.r > 0) ? "WIN" as const : "LOSS" as const,
    }))
    .sort((a, b) => a.ts - b.ts);
  const wins = sorted.filter((t) => t.outcome === "WIN");
  const losses = sorted.filter((t) => t.outcome === "LOSS");
  const grossWin = sorted.reduce((a, t) => a + Math.max(0, Number.isFinite(t.r) ? t.r : 0), 0);
  const grossLoss = Math.abs(sorted.reduce((a, t) => a + Math.min(0, Number.isFinite(t.r) ? t.r : 0), 0));
  let equity = 0;
  const equityCurve = sorted.map((t) => {
    equity += t.r;
    return { ts: t.ts, equity };
  });
  return {
    trades: sorted,
    winRate: sorted.length ? (wins.length / sorted.length) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    totalTrades: sorted.length,
    winningTrades: wins.length,
    losingTrades: losses.length,
    rejectedHtfBias: extras.rejectedHtfBias ?? 0,
    rejectedPoi: extras.rejectedPoi ?? 0,
    rejectedPrematureLtf: extras.rejectedPrematureLtf ?? 0,
    rejectedEntryDistance: extras.rejectedEntryDistance ?? 0,
    rejectedStopGeometry: extras.rejectedStopGeometry ?? 0,
    rejectedTargetReward: extras.rejectedTargetReward ?? 0,
    rejectedFriction: extras.rejectedFriction ?? 0,
    avgR: sorted.length ? sorted.reduce((a, t) => a + t.r, 0) / sorted.length : 0,
    equityCurve,
    signalsScored: extras.signalsScored ?? 0,
    qualifiedSignals: extras.qualifiedSignals ?? sorted.length,
    filteredSetups: extras.filteredSetups,
    noFillSetups: extras.noFillSetups,
    slHits: sorted.filter((t) => t.exitReason === "SL").length,
    tp1Hits: sorted.filter((t) => t.exitReason === "TP1").length,
    tp1Touches: sorted.filter((t) => t.tp1Touched).length,
    tp2Hits: sorted.filter((t) => t.exitReason === "TP2").length,
    timedOutTrades: sorted.filter((t) => t.exitReason === "TIMEOUT").length,
    unfilledRunners: sorted.filter((t) => t.unfilledRunner).length,
    empiricalCalibration: buildEmpiricalCalibrationReport(sorted),
  };
}

/**
 * Merge a fresh run into the stored ledger and return the cumulative result.
 * Trades are keyed by timestamp + direction so re-running the same window never double-counts.
 */
export function mergeIntoLedger(
  key: string,
  run: BacktestResult,
  coverage: { from: number; to: number },
): { cumulative: BacktestResult; ledger: CachedLedger } {
  const prev = loadLedger(key);
  const byId = new Map<string, BacktestTrade>();
  for (const t of prev?.trades ?? []) byId.set(`${t.ts}:${t.direction}`, t);
  let added = 0;
  for (const t of run.trades) {
    const id = `${t.ts}:${t.direction}`;
    if (!byId.has(id)) added++;
    byId.set(id, t);
  }
  const trades = [...byId.values()].sort((a, b) => a.ts - b.ts).slice(-MAX_TRADES);
  const ledger: CachedLedger = {
    key,
    trades,
    // Skipped-setup counters only accumulate for genuinely new ground.
    filteredSetups: (prev?.filteredSetups ?? 0) + (added > 0 ? run.filteredSetups : 0),
    noFillSetups: (prev?.noFillSetups ?? 0) + (added > 0 ? run.noFillSetups : 0),
    updatedAt: Date.now(),
    coveredFrom: Math.min(prev?.coveredFrom || coverage.from, coverage.from),
    coveredTo: Math.max(prev?.coveredTo ?? 0, coverage.to),
    rejectedHtfBias: (prev?.rejectedHtfBias ?? 0) + (added > 0 ? run.rejectedHtfBias ?? 0 : 0),
    rejectedPoi: (prev?.rejectedPoi ?? 0) + (added > 0 ? run.rejectedPoi ?? 0 : 0),
    rejectedPrematureLtf: (prev?.rejectedPrematureLtf ?? 0) + (added > 0 ? run.rejectedPrematureLtf ?? 0 : 0),
    rejectedEntryDistance: (prev?.rejectedEntryDistance ?? 0) + (added > 0 ? run.rejectedEntryDistance ?? 0 : 0),
    rejectedStopGeometry: (prev?.rejectedStopGeometry ?? 0) + (added > 0 ? run.rejectedStopGeometry ?? 0 : 0),
    rejectedTargetReward: (prev?.rejectedTargetReward ?? 0) + (added > 0 ? run.rejectedTargetReward ?? 0 : 0),
    rejectedFriction: (prev?.rejectedFriction ?? 0) + (added > 0 ? run.rejectedFriction ?? 0 : 0),
  };
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(key, JSON.stringify(ledger));
    } catch {
      /* quota exceeded — the in-memory result is still returned */
    }
  }
  return {
    cumulative: statsFromTrades(trades, {
      filteredSetups: ledger.filteredSetups,
      noFillSetups: ledger.noFillSetups,
      rejectedHtfBias: ledger.rejectedHtfBias,
      rejectedPoi: ledger.rejectedPoi,
      rejectedPrematureLtf: ledger.rejectedPrematureLtf,
      rejectedEntryDistance: ledger.rejectedEntryDistance,
      rejectedStopGeometry: ledger.rejectedStopGeometry,
      rejectedTargetReward: ledger.rejectedTargetReward,
      rejectedFriction: ledger.rejectedFriction,
    }),
    ledger,
  };
}