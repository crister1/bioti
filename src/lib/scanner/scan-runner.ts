/**
 * Module-level scan runner — lives outside React so the scan keeps running while the user
 * navigates between pages. Components just subscribe to its state.
 */
import { getOhlcv } from "@/lib/market/ohlcv.functions";
import { closedUpTo, loadBtcCandles, needsBtcFilter, processSMCStream, runBacktest, ALL_MATRICES, type Candle, type Mode, type TimeframeMatrix } from "@/lib/smc";
import { scanUniverse, CONFLUENCE_MIN, WIN_RATE_MIN, type OhlcvFetcher, type ScanMetrics } from "./orchestrator";
import { readSharedScan, writeSharedScan } from "./scan-cache";
import {
  listActiveSetups,
  persistActiveSetup,
  removeActiveSetup,
  updateSetupScore,
  claimConsumedPoi,
  getConsumedPoiOwner,
  releaseConsumedPoi,
  updateActiveSetupPhase,
  type ActiveSetupRow,
} from "./active-setups";
import type { MarketSymbol } from "@/lib/market/symbol-types";
import { createAsyncRunGuard } from "./async-run-guard";
import { isClaimOwnedByAnotherSetup } from "./poi-claim-owner";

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
let fastTimer: ReturnType<typeof setInterval> | null = null;

// ---- SCOB lifecycle is persisted in active_setups; localStorage is not authoritative. ----
export const CANCEL_HOLD_MS = 120_000;
function withPhase(r: ActiveSetupRow): ActiveSetupRow {
  return { ...r, phase: r.phase ?? "CONFIRMED" };
}
async function dropSetup(s: ActiveSetupRow) {
  await removeActiveSetup(s.id).catch((e) => console.error("[scan-runner] remove", e));
  state.setups = state.setups.filter((p) => p.id !== s.id);
  emit();
}
/** Purge cancelled cards after their persisted cancellation timestamp. */
async function purgeCancelled() {
  const now = Date.now();
  for (const s of [...state.setups]) {
    if (s.phase === "CANCELLED" && s.cancelledAt != null && now - s.cancelledAt >= CANCEL_HOLD_MS) await dropSetup(s);
  }
}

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
    state.setups = (await listActiveSetups(config?.mode)).map(withPhase);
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
        // Existing persisted cancellation remains authoritative until its hold window expires.
        const existing = state.setups.find((p) => p.setupKey === ev.setup.setupKey);
        if (existing?.phase === "CANCELLED") { emit(); continue; }
        // Claim first to avoid overwriting an existing setup with an already-consumed POI.
        // If the subsequent setup write fails, release only the claim created by this call.
        const shouldClaim = (ev.setup.phase ?? "CONFIRMED") !== "PRE_ENTRY";
        const claimed = shouldClaim ? await claimConsumedPoi(ev.setup.poiKey) : false;
        if (shouldClaim && !claimed) { emit(); continue; }
        try {
          const row = await persistActiveSetup(ev.setup);
          if (row) state.setups = [withPhase(row), ...state.setups.filter((p) => p.setupKey !== row.setupKey)];
          else if (claimed) await releaseConsumedPoi(ev.setup.poiKey);
        } catch (error) {
          if (claimed) await releaseConsumedPoi(ev.setup.poiKey).catch((releaseError) => console.error("[scan-runner] claim rollback", releaseError));
          throw error;
        }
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
const runMonitor = createAsyncRunGuard();
async function monitor(onlyPreEntry = false) {
  return runMonitor(async () => {
  if (!fetchOhlcv || !config) return;
  const { volumeMultiplier, mode } = config;
  // Only setups produced by the mode the user is currently running are monitored/shown.
  const current = onlyPreEntry
    ? state.setups.filter((s) => s.phase === "PRE_ENTRY")
    : (await listActiveSetups(mode).catch(() => null))?.map(withPhase);
  if (!current) return;
  for (const s of current) {
    if (s.phase === "CANCELLED") continue;
    const matrix = (ALL_MATRICES as TimeframeMatrix[]).find((m) => m.name === s.matrix);
    if (!matrix) continue;
    try {
      const base = { symbol: s.symbol, assetType: s.assetType, pythSymbol: s.pythSymbol };
            const [ltf, mtf, htf] = await Promise.all([
        fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: 3000 } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: 1000 } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: 1000 } }),
      ]);
      const now = Date.now();
      const l = (closedUpTo(ltf.candles, now) ?? ltf.candles) as Candle[];
      if (l.length < 60) continue;
      const m = (closedUpTo(mtf.candles, now) ?? mtf.candles) as Candle[];
      const h = (closedUpTo(htf.candles, now) ?? htf.candles) as Candle[];
      const rawLast = ltf.candles.at(-1);
      const formingCandle = rawLast && rawLast.ts > (l.at(-1)?.ts ?? Infinity) ? rawLast : undefined;
      const btc = needsBtcFilter(s.symbol, s.assetType) ? await loadBtcCandles(matrix, fetchOhlcv).catch(() => undefined) : undefined;
      let analysis: ReturnType<typeof processSMCStream>;
      try {
        analysis = processSMCStream({
          btc,
          symbol: s.symbol,
          matrix,
          mode: s.mode,
          ltfCandles: l,
          mtfCandles: m,
          htfCandles: h,
          volumeMultiplier,
          formingCandle,
          assetType: s.assetType,
        });
      } catch (error) {
        if (error instanceof Error && error.name === "DealingRangeUnavailableError") {
          console.info("[scan-runner] No confirmed protected HTF range; skipping symbol.", { symbol: s.symbol, matrix: matrix.name });
          continue;
        }
        throw error;
      }
      // SCOB lifecycle: Condition C → Confirmed; Condition D (or the sequence vanishing) → cancelled.
      if (s.phase === "PRE_ENTRY") {
        const triggered = analysis.ltfTrigger === "CHOCH" || (analysis.ltfTrigger === "SCOB" && analysis.scob?.phase === "TRIGGERED");
        const stillPre = analysis.ltfTrigger === "SCOB" && analysis.scob?.phase === "PRE_ENTRY";
        if (triggered) {
          // Persist the consumption at the actionable confirmation boundary. If another
          // browser/session claimed it first, retire this duplicate pending card.
          const claimed = await claimConsumedPoi(s.poiKey, s.id);
          if (!claimed) {
            // A competing browser may have claimed this very same setup and be about to
            // persist CONFIRMED. Never delete that shared row on a unique-claim conflict.
            // Retire only when the winning claim is explicitly owned by a different setup.
            const ownerId = await getConsumedPoiOwner(s.poiKey);
            if (isClaimOwnedByAnotherSetup(ownerId, s.id)) await dropSetup(s);
            continue;
          }
          try {
            await updateActiveSetupPhase(s.id, "CONFIRMED");
          } catch (error) {
            // Keep the pending row retryable if the phase write fails.
            await releaseConsumedPoi(s.poiKey).catch((releaseError) => console.error("[scan-runner] claim rollback", releaseError));
            throw error;
          }
          state.setups = state.setups.map((p) => (p.id === s.id ? { ...p, phase: "CONFIRMED", cancelledAt: undefined } : p));
          emit();
        } else if (!stillPre) {
          const cancelledAt = Date.now();
          await updateActiveSetupPhase(s.id, "CANCELLED", cancelledAt);
          state.setups = state.setups.map((p) => (p.id === s.id ? { ...p, phase: "CANCELLED", cancelledAt } : p));
          emit();
          continue;
        }
        if (onlyPreEntry) continue;
      }
      const score = analysis.confluence.total;
      if (score < CONFLUENCE_MIN) {
        await dropSetup(s);
        continue;
      }
      // Re-run the backtest in the same mode/matrix so the displayed win rate stays current.
      const bt = runBacktest({ symbol: s.symbol, matrix, mode: s.mode, candles: l, mtfCandles: m, htfCandles: h, btc, assetType: s.assetType });
      const winRate = bt.totalTrades > 0 ? bt.winRate : 0;
      if (bt.totalTrades === 0 || winRate < WIN_RATE_MIN) {
        await dropSetup(s);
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
  });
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
  // Pre-Entry cards are re-checked every 10 s (Candle 3 live ticks) and the purge engine
  // removes cancelled cards once their 120 s hold expires.
  if (!fastTimer) {
    fastTimer = setInterval(() => {
      void purgeCancelled();
      if (state.setups.some((s) => s.phase === "PRE_ENTRY")) void monitor(true);
    }, 10_000);
  }
}
