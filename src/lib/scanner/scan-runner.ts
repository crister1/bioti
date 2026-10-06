/**
 * Module-level scan runner — lives outside React so the scan keeps running while the user
 * navigates between pages. Components just subscribe to its state.
 */
import { getOhlcv } from "@/lib/market/ohlcv.functions";
import { closedUpTo, loadBtcCandles, needsBtcFilter, processSMCStream, runBacktest, ALL_MATRICES, type Candle, type Mode, type TimeframeMatrix } from "@/lib/smc";
import { scanUniverse, CONFLUENCE_MIN, LTF_LOOKBACK, isPassingWinRate, type OhlcvFetcher, type ScanMetrics } from "./orchestrator";
import { readSharedScan, writeSharedScan } from "./scan-cache";
import {
  listActiveSetups,
  persistActiveSetup,
  removeActiveSetup,
  updateSetupScore,
  type ActiveSetupRow,
} from "./active-setups";
import type { MarketSymbol } from "@/lib/market/symbol-types";

export interface RunnerState {
  setups: ActiveSetupRow[];
  scanning: boolean;
  metrics: ScanMetrics | null;
}

const state: RunnerState = { setups: [], scanning: false, metrics: null };
const listeners = new Set<(s: RunnerState) => void>();
const shared = { read: readSharedScan, write: writeSharedScan };

let config: { favorites: MarketSymbol[]; mode: Mode; volumeMultiplier: number } | null = null;
let running = false;
let timer: ReturnType<typeof setInterval> | null = null;
let loaded = false;
let fetchOhlcv: OhlcvFetcher | null = null;

function emit() {
  const snap: RunnerState = { ...state, setups: [...state.setups] };
  listeners.forEach((l) => l(snap));
}

export function subscribeScanRunner(cb: (s: RunnerState) => void): () => void {
  listeners.add(cb);
  cb({ ...state, setups: [...state.setups] });
  return () => listeners.delete(cb);
}

async function loadOnce() {
  if (loaded) return;
  loaded = true;
  try {
    state.setups = await listActiveSetups(config?.mode);
    emit();
  } catch (e) {
    console.error("[scan-runner] load", e);
  }
}

export async function runScan() {
  if (running || !config || !fetchOhlcv || config.favorites.length === 0) return;
  const { favorites, mode, volumeMultiplier } = config;
  running = true;
  state.scanning = true;
  emit();
  try {
    for await (const ev of scanUniverse({ pairs: favorites, mode, volumeMultiplier, fetchOhlcv, shared })) {
      state.metrics = ev.metrics;
      if (ev.type !== "setup") {
        emit();
        continue;
      }
      try {
        const row = await persistActiveSetup(ev.setup);
        if (row) state.setups = [row, ...state.setups.filter((p) => p.setupKey !== row.setupKey)];
      } catch (e) {
        console.error("[scan-runner] persist", e);
      }
      emit();
    }
  } finally {
    running = false;
    state.scanning = false;
    emit();
  }
}

/** Real-time confluence monitoring of persisted setups — removal only below 75. */
async function monitor() {
  if (!fetchOhlcv || !config) return;
  const { volumeMultiplier, mode } = config;
  // Only setups produced by the mode the user is currently running are monitored/shown.
  const current = await listActiveSetups(mode).catch(() => null);
  if (!current) return;
  for (const s of current) {
    const matrix = (ALL_MATRICES as TimeframeMatrix[]).find((m) => m.name === s.matrix);
    if (!matrix) continue;
    try {
      const base = { symbol: s.symbol, assetType: s.assetType, pythSymbol: s.pythSymbol };
      const [ltf, mtf, htf] = await Promise.all([
        fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: LTF_LOOKBACK } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: 1000 } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: 1000 } }),
      ]);
      const now = Date.now();
      const l = (closedUpTo(ltf.candles, now) ?? ltf.candles) as Candle[];
      if (l.length < 60) continue;
      const m = (closedUpTo(mtf.candles, now) ?? mtf.candles) as Candle[];
      const h = (closedUpTo(htf.candles, now) ?? htf.candles) as Candle[];
      const btc = needsBtcFilter(s.symbol, s.assetType) ? await loadBtcCandles(matrix, fetchOhlcv).catch(() => undefined) : undefined;
      const analysis = processSMCStream({
        btc,
        symbol: s.symbol,
        matrix,
        mode: s.mode,
        ltfCandles: l,
        mtfCandles: m,
        htfCandles: h,
        volumeMultiplier,
      });
      const score = analysis.confluence.total;
      if (score < CONFLUENCE_MIN) {
        await removeActiveSetup(s.id);
        state.setups = state.setups.filter((p) => p.id !== s.id);
        emit();
        continue;
      }
      // Re-run the backtest in the same mode/matrix so the displayed win rate stays current.
      const bt = runBacktest({ symbol: s.symbol, matrix, mode: s.mode, candles: l, mtfCandles: m, htfCandles: h, btc });
      const winRate = bt.totalTrades > 0 ? bt.winRate : 0;
      if (!isPassingWinRate(bt.totalTrades, winRate)) {
        await removeActiveSetup(s.id);
        state.setups = state.setups.filter((p) => p.id !== s.id);
        emit();
        continue;
      }
      if (score !== s.score || winRate !== s.winRate) {
        await updateSetupScore(s.id, score, winRate);
        state.setups = state.setups.map((p) => (p.id === s.id ? { ...p, score, winRate } : p));
        emit();
      }
    } catch (e) {
      console.error("[scan-runner] monitor", s.symbol, e);
    }
  }
}

/** Called by the UI with the current favourites/settings; keeps the loop alive across navigation. */
export function configureScanRunner(
  next: { favorites: MarketSymbol[]; mode: Mode; volumeMultiplier: number },
  fetcher: OhlcvFetcher,
) {
  fetchOhlcv = fetcher ?? (getOhlcv as unknown as OhlcvFetcher);
  const modeChanged = config?.mode !== next.mode;
  config = next;
  if (modeChanged) {
    // Mode switch: reload only setups validated under the newly selected mode.
    loaded = false;
    state.setups = [];
    emit();
  }
  void loadOnce();
  void runScan();
  if (!timer) {
    timer = setInterval(() => {
      void runScan();
      void monitor();
    }, 60_000);
  }
}
