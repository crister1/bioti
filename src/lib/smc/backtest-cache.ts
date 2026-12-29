import { summarizeTp2BeforeEntry, type BacktestReport, type BacktestResult, type BacktestTrade } from "./backtest";

/**
 * Persistent backtest ledger.
 *
 * Exchanges only serve a limited window of history (MEXC caps a paged pull at a few thousand
 * bars), so a single sweep can only ever see the recent past. Every run is therefore merged
 * into a per-symbol / per-matrix / per-mode ledger in localStorage and deduplicated by trade
 * timestamp: as the app is used over days the sample keeps growing well beyond whatever the
 * API can return in one call, and stats are recomputed from the accumulated ledger.
 */

const PREFIX = "bioti.bt.v3";
const MAX_TRADES = 5000;

export interface CachedLedger {
  key: string;
  trades: BacktestTrade[];
  reports?: BacktestReport[];
  filteredSetups: number;
  noFillSetups: number;
  slBeforeEntry?: number;
  tp2BeforeEntry?: number;
  updatedAt: number;
  /** Oldest and newest candle timestamp ever swept for this key. */
  coveredFrom: number;
  coveredTo: number;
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
    slBeforeEntry?: number;
    tp2BeforeEntry?: number;
    reports?: BacktestReport[];
    signalsScored?: number;
    qualifiedSignals?: number;
  },
): BacktestResult {
  const sorted = [...trades].sort((a, b) => a.ts - b.ts);
  const wins = sorted.filter((t) => t.outcome === "WIN");
  const losses = sorted.filter((t) => t.outcome === "LOSS");
  const grossWin = wins.reduce((a, t) => a + Math.max(0, t.r), 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + Math.min(0, t.r), 0));
  let equity = 0;
  const equityCurve = sorted.map((t) => {
    equity += t.r;
    return { ts: t.ts, equity };
  });
  return {
    trades: sorted,
    reports: extras.reports ?? sorted.map((trade) => ({ status: "FILLED" as const, trade })),
    winRate: sorted.length ? (wins.length / sorted.length) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    totalTrades: sorted.length,
    avgR: sorted.length ? sorted.reduce((a, t) => a + t.r, 0) / sorted.length : 0,
    equityCurve,
    signalsScored: extras.signalsScored ?? 0,
    qualifiedSignals: extras.qualifiedSignals ?? sorted.length,
    filteredSetups: extras.filteredSetups,
    noFillSetups: extras.noFillSetups,
    slBeforeEntry: extras.slBeforeEntry ?? 0,
    tp2BeforeEntry: extras.tp2BeforeEntry ?? extras.reports?.filter((r) => r.status === "NO_FILL" && r.noFillReason === "TP2_BEFORE_ENTRY").length ?? 0,
    tp2BeforeEntryAnalysis: summarizeTp2BeforeEntry(extras.reports ?? []),
    slHits: sorted.filter((t) => t.exitReason === "SL").length,
    tp1Hits: sorted.filter((t) => t.exitReason === "TP1").length,
    tp1Touches: sorted.filter((t) => t.tp1Touched).length,
    tp2Hits: sorted.filter((t) => t.exitReason === "TP2").length,
    timedOutTrades: sorted.filter((t) => t.exitReason === "TIMEOUT").length,
    unfilledRunners: sorted.filter((t) => t.unfilledRunner).length,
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
  const reportById = new Map<string, BacktestReport>();
  for (const report of prev?.reports ?? (prev?.trades ?? []).map((trade) => ({ status: "FILLED" as const, trade }))) {
    const id = report.status === "FILLED"
      ? `FILLED:${report.trade.ts}:${report.trade.direction}`
      : `NO_FILL:${report.ts}:${report.direction}:${report.entry}:${report.noFillReason}`;
    reportById.set(id, report);
  }
  for (const report of run.reports) {
    const id = report.status === "FILLED"
      ? `FILLED:${report.trade.ts}:${report.trade.direction}`
      : `NO_FILL:${report.ts}:${report.direction}:${report.entry}:${report.noFillReason}`;
    reportById.set(id, report);
  }
  const reports = [...reportById.values()].sort((a, b) => {
    const aTs = a.status === "FILLED" ? a.trade.ts : a.ts;
    const bTs = b.status === "FILLED" ? b.trade.ts : b.ts;
    return aTs - bTs;
  }).slice(-MAX_TRADES);
  const ledger: CachedLedger = {
    key,
    trades,
    reports,
    // Skipped-setup counters only accumulate for genuinely new ground.
    filteredSetups: (prev?.filteredSetups ?? 0) + (added > 0 ? run.filteredSetups : 0),
    noFillSetups: (prev?.noFillSetups ?? 0) + (added > 0 ? run.noFillSetups : 0),
    slBeforeEntry: (prev?.slBeforeEntry ?? 0) + (added > 0 ? run.slBeforeEntry : 0),
    tp2BeforeEntry: (prev?.tp2BeforeEntry ?? 0) + (added > 0 ? run.tp2BeforeEntry : 0),
    updatedAt: Date.now(),
    coveredFrom: Math.min(prev?.coveredFrom || coverage.from, coverage.from),
    coveredTo: Math.max(prev?.coveredTo ?? 0, coverage.to),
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
      slBeforeEntry: ledger.slBeforeEntry,
      tp2BeforeEntry: ledger.tp2BeforeEntry,
      reports: ledger.reports,
    }),
    ledger,
  };
}