/**
 * Module-level scan runner — lives outside React so the scan keeps running while the user
 * navigates between pages. Components just subscribe to its state.
 */
import { getOhlcv } from "@/lib/market/ohlcv.functions";
import { closedUpTo, processSMCStream, ALL_MATRICES, type Candle, type Mode, type TimeframeMatrix } from "@/lib/smc";
import { scanUniverse, CONFLUENCE_MIN, type OhlcvFetcher, type ScanMetrics } from "./orchestrator";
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
    state.setups = await listActiveSetups();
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
  const { volumeMultiplier } = config;
  const current = await listActiveSetups().catch(() => null);
  if (!current) return;
  for (const s of current) {
    const matrix = (ALL_MATRICES as TimeframeMatrix[]).find((m) => m.name === s.matrix);
    if (!matrix) continue;
    try {
      const base = { symbol: s.symbol, assetType: s.assetType, pythSymbol: s.pythSymbol };
      const [ltf, mtf, htf] = await Promise.all([
        fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: 400 } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: 250 } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: 250 } }),
      ]);
      const now = Date.now();
      const l = (closedUpTo(ltf.candles, now) ?? ltf.candles) as Candle[];
      if (l.length < 60) continue;
      const analysis = processSMCStream({
        symbol: s.symbol,
        matrix,
        mode: s.mode,
        ltfCandles: l,
        mtfCandles: (closedUpTo(mtf.candles, now) ?? mtf.candles) as Candle[],
        htfCandles: (closedUpTo(htf.candles, now) ?? htf.candles) as Candle[],
        volumeMultiplier,
      });
      const score = analysis.confluence.total;
      if (score < CONFLUENCE_MIN) {
        await removeActiveSetup(s.id);
        state.setups = state.setups.filter((p) => p.id !== s.id);
        emit();
      } else if (score !== s.score) {
        await updateSetupScore(s.id, score);
        state.setups = state.setups.map((p) => (p.id === s.id ? { ...p, score } : p));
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
  config = next;
  void loadOnce();
  void runScan();
  if (!timer) {
    timer = setInterval(() => {
      void runScan();
      void monitor();
    }, 60_000);
  }
}
