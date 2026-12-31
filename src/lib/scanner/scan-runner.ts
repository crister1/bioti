/**
 * Module-level scan runner — lives outside React so the scan keeps running while the user
 * navigates between pages. Components just subscribe to its state.
 */
import { getOhlcvClient } from "@/lib/market/ohlcv-browser";
import { historyLimit, scanHistoryLimit } from "@/lib/market/history";
import { createRateSafeOhlcvFetcher } from "./ohlcv-rate-safe";
import { ALL_MATRICES } from "@/lib/smc/matrix";
import { closedUpTo } from "@/lib/smc/matrix";
import { loadBtcCandles, needsBtcFilter } from "@/lib/smc/btc-context";
import { processSMCStream } from "@/lib/smc/pipeline";
import type { Candle, Mode, TimeframeMatrix } from "@/lib/smc/types";
import { scanUniverse, WIN_RATE_MIN, type OhlcvFetcher, type ScanMetrics } from "./orchestrator";
import { readSharedScan, writeSharedScan } from "./scan-cache";
import {
  listActiveSetups,
  persistActiveSetup,
  removeActiveSetup,
  updateSetupScore,
  type ActiveSetupRow,
} from "./active-setups";
import type { MarketSymbol } from "@/lib/market/symbol-types";
import { loadPatternOutcomes, savePatternOutcomes, type PatternScope } from "@/lib/smc/pattern-memory";
import { invalidatePendingLiveSetup, trackDisplayedSetup } from "@/lib/smc/live-learning";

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
const monitoringSetups = new Set<string>();

// ---- SCOB lifecycle (Pre-Entry → Confirmed | ❌ ⚠️ CANCELLED TRADE, held 120 s) ----
export const CANCEL_HOLD_MS = 120_000;
type PhaseEntry = { phase: "PRE_ENTRY" | "CONFIRMED" | "CANCELLED"; cancelledAt?: number };
const PHASE_KEY = "bioti.setupPhase.v1";
const phases: Record<string, PhaseEntry> = (() => {
  try { return typeof localStorage !== "undefined" ? JSON.parse(localStorage.getItem(PHASE_KEY) ?? "{}") : {}; } catch { return {}; }
})();
function savePhases() {
  try { if (typeof localStorage !== "undefined") localStorage.setItem(PHASE_KEY, JSON.stringify(phases)); } catch { /* storage full */ }
}
function setPhase(key: string, p: PhaseEntry) { phases[key] = p; savePhases(); }
function withPhase(r: ActiveSetupRow): ActiveSetupRow {
  const p = phases[r.setupKey];
  return p ? { ...r, phase: p.phase, cancelledAt: p.cancelledAt } : { ...r, phase: r.phase ?? "CONFIRMED" };
}
async function dropSetup(s: ActiveSetupRow) {
  await invalidatePendingLiveSetup(s.setupKey).catch((e) => console.error("[scan-runner] invalidate pending live setup", e));
  await removeActiveSetup(s.id).catch((e) => console.error("[scan-runner] remove", e));
  delete phases[s.setupKey];
  savePhases();
  state.setups = state.setups.filter((p) => p.id !== s.id);
  emit();
}
/** Purge engine: cancelled cards are removed exactly 120 s after the cancellation. */
async function purgeCancelled() {
  const now = Date.now();
  for (const s of [...state.setups]) {
    const p = phases[s.setupKey];
    if (p?.phase === "CANCELLED" && p.cancelledAt != null && now - p.cancelledAt >= CANCEL_HOLD_MS) await dropSetup(s);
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
    // Persisted rows are withheld from the UI until the live Core SMC and backtest
    // gates have both been re-evaluated. A database row is not proof of authorization.
    const persisted = (await listActiveSetups(config?.mode)).map(withPhase);
    state.setups = [];
    emit();
    await monitor(false, persisted);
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
        // A cancelled card keeps its label until the purge window ends.
        if (phases[ev.setup.setupKey]?.phase === "CANCELLED") { emit(); continue; }
        const row = await persistActiveSetup(ev.setup);
        if (row) {
          setPhase(row.setupKey, { phase: ev.setup.phase ?? "CONFIRMED" });
          state.setups = [withPhase(row), ...state.setups.filter((p) => p.setupKey !== row.setupKey)];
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

/** Real-time confluence monitoring of persisted setups — removal only below 35. */
async function monitor(onlyPreEntry = false, candidates?: ActiveSetupRow[]) {
  if (!fetchOhlcv || !config) return;
  const { volumeMultiplier, mode } = config;
  // Only setups produced by the mode the user is currently running are monitored/shown.
  const current = onlyPreEntry
    ? state.setups.filter((s) => s.phase === "PRE_ENTRY")
    : candidates ?? (await listActiveSetups(mode).catch(() => null))?.map(withPhase);
  if (!current) return;
  for (const s of current) {
    if (s.phase === "CANCELLED") continue;
    const matrix = (ALL_MATRICES as TimeframeMatrix[]).find((m) => m.name === s.matrix);
    if (!matrix || monitoringSetups.has(s.setupKey)) continue;
    monitoringSetups.add(s.setupKey);
    try {
      const base = { symbol: s.symbol, assetType: s.assetType, pythSymbol: s.pythSymbol };
      const [ltf, mtf, htf] = await Promise.all([
        fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: scanHistoryLimit(matrix.ltf) } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: scanHistoryLimit(matrix.mtf) } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: scanHistoryLimit(matrix.htf) } }),
      ]);
      const now = Date.now();
      const l = (closedUpTo(ltf.candles, now, matrix.ltf) ?? []) as Candle[];
      const m = (closedUpTo(mtf.candles, now, matrix.mtf) ?? []) as Candle[];
      const h = (closedUpTo(htf.candles, now, matrix.htf) ?? []) as Candle[];
      // Do not impose a fixed bar-count threshold: pass all available native history
      // to the structural engine, which owns its own pattern-specific minimums.
      if (!l.length || !m.length || !h.length) continue;
      const rawLast = ltf.candles.at(-1);
      const formingCandle = rawLast && rawLast.ts > (l.at(-1)?.ts ?? Infinity) ? rawLast : undefined;
      const btcRaw = needsBtcFilter(s.symbol, s.assetType) ? await loadBtcCandles(matrix, fetchOhlcv, { micro: scanHistoryLimit(matrix.ltf), inter: scanHistoryLimit(matrix.mtf), macro: scanHistoryLimit(matrix.htf) }).catch(() => undefined) : undefined;
      const btcMacro = btcRaw ? closedUpTo(btcRaw.macro, now, matrix.htf) : undefined;
      const btcInter = btcRaw ? closedUpTo(btcRaw.inter, now, matrix.mtf) : undefined;
      const btcMicro = btcRaw ? closedUpTo(btcRaw.micro, now, matrix.ltf) : undefined;
      const btc = btcMacro?.length && btcMicro?.length
        ? { macro: btcMacro, inter: btcInter ?? [], micro: btcMicro }
        : undefined;
      const patternScope: PatternScope = { symbol: s.symbol, matrix: matrix.name, mode: s.mode, source: "BACKTEST" };
      const analysis = processSMCStream({
        patternMemory: { scope: patternScope, outcomes: loadPatternOutcomes(patternScope) },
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
      let liveEntryEligible = s.phase !== "PRE_ENTRY";
      // SCOB lifecycle: Condition C → Confirmed; Condition D (or the sequence vanishing) → cancelled.
      if (s.phase === "PRE_ENTRY") {
        const triggered = analysis.ltfTrigger === "CHOCH" || (analysis.ltfTrigger === "SCOB" && analysis.scob?.phase === "TRIGGERED");
        const stillPre = analysis.ltfTrigger === "SCOB" && analysis.scob?.phase === "PRE_ENTRY";
        if (triggered) {
          liveEntryEligible = true;
          setPhase(s.setupKey, { phase: "CONFIRMED" });
          state.setups = state.setups.map((p) => (p.id === s.id ? { ...p, phase: "CONFIRMED" } : p));
          emit();
        } else if (!stillPre) {
          const cancelledAt = Date.now();
          setPhase(s.setupKey, { phase: "CANCELLED", cancelledAt });
          state.setups = state.setups.map((p) => (p.id === s.id ? { ...p, phase: "CANCELLED", cancelledAt } : p));
          emit();
          continue;
        }
        if (onlyPreEntry && !triggered) continue;
      }
      let liveExecutionStatus: string | null = null;
      if (liveEntryEligible) {
        // Only begin outcome tracking once the displayed setup is confirmed.
        // PRE_ENTRY setups start tracking from the confirmation candle, not earlier touches.
        const trackingSetup = s.phase === "PRE_ENTRY" ? { ...s, at: l.at(-1)!.ts } : s;
        liveExecutionStatus = await trackDisplayedSetup({
          ...trackingSetup,
          patternSignature: {
            direction: s.direction === "LONG" ? "LONG" : "SHORT",
            setupModel: analysis.setupModel === "SETUP_1_INDUCED_OB" || analysis.setupModel === "SETUP_2_LIQUIDITY_RAID" || analysis.setupModel === "SETUP_3_INSTITUTIONAL" ? analysis.setupModel : "UNKNOWN",
            poiType: analysis.poiTrack === "EXTREME" ? "EXTREME" : analysis.poiTrack === "DECISIONAL" ? "DECISIONAL" : "UNKNOWN",
            ltfConfirmation: analysis.ltfTrigger === "CHOCH" ? "CHOCH" : analysis.ltfTrigger === "SCOB" ? "SCOB" : "NONE",
            entryPdZone: analysis.entryPdZone ?? "UNAVAILABLE",
            htfPdQualified: analysis.htfPdQualified ?? null,
          },
        }, l, analysis.tradeStatus === "Execution Triggered").catch((e) => { console.error("[scan-runner] live learning", e); return null; });
      }
      if (liveExecutionStatus === "TP2_HIT" || liveExecutionStatus === "STOPPED" || liveExecutionStatus === "INVALIDATED") {
        await dropSetup(s);
        continue;
      }
      const score = analysis.confluence.total;
      if (!analysis.confluence.triggered) {
        // Once entry is reached, keep monitoring its outcome even if pre-entry confluence changes.
        if (liveExecutionStatus === "FILLED" || liveExecutionStatus === "TP1_HIT") {
          state.setups = [withPhase(s), ...state.setups.filter((p) => p.setupKey !== s.setupKey)];
          emit();
          continue;
        }
        await dropSetup(s);
        continue;
      }
      // Re-run the backtest on full provider-native history only after live confluence passes.
      const [deepLtf, deepMtf, deepHtf] = await Promise.all([
        fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: historyLimit(matrix.ltf) } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: historyLimit(matrix.mtf) } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: historyLimit(matrix.htf) } }),
      ]);
      const deepNow = Date.now();
      const deepL = (closedUpTo(deepLtf.candles, deepNow, matrix.ltf) ?? []) as Candle[];
      const deepM = (closedUpTo(deepMtf.candles, deepNow, matrix.mtf) ?? []) as Candle[];
      const deepH = (closedUpTo(deepHtf.candles, deepNow, matrix.htf) ?? []) as Candle[];
      if (!deepL.length || !deepM.length || !deepH.length) continue;
      const deepBtcRaw = needsBtcFilter(s.symbol, s.assetType) ? await loadBtcCandles(matrix, fetchOhlcv).catch(() => undefined) : undefined;
      const deepBtcMacro = deepBtcRaw ? closedUpTo(deepBtcRaw.macro, deepNow, matrix.htf) : undefined;
      const deepBtcInter = deepBtcRaw ? closedUpTo(deepBtcRaw.inter, deepNow, matrix.mtf) : undefined;
      const deepBtcMicro = deepBtcRaw ? closedUpTo(deepBtcRaw.micro, deepNow, matrix.ltf) : undefined;
      const deepBtc = deepBtcMacro?.length && deepBtcMicro?.length
        ? { macro: deepBtcMacro, inter: deepBtcInter ?? [], micro: deepBtcMicro }
        : undefined;
      const { runBacktestInWorker } = await import("@/lib/smc/backtest-worker-client");
      const bt = await runBacktestInWorker({ symbol: s.symbol, matrix, mode: s.mode, candles: deepL, mtfCandles: deepM, htfCandles: deepH, btc: deepBtc, assetType: s.assetType });
      savePatternOutcomes(patternScope, bt.patternMemoryEvidence ?? []);
      const winRate = bt.totalTrades > 0 ? bt.winRate : 0;
      if (winRate < WIN_RATE_MIN) {
        // Backtest revalidation may remove only pending setups; filled trades must
        // remain on the live monitor until TP2 or SL resolves them.
        if (liveExecutionStatus === "FILLED" || liveExecutionStatus === "TP1_HIT") {
          state.setups = [withPhase(s), ...state.setups.filter((p) => p.setupKey !== s.setupKey)];
          emit();
          continue;
        }
        await dropSetup(s);
        continue;
      }
      if (score !== s.score || winRate !== s.winRate) {
        await updateSetupScore(s.id, score, winRate);
      }
      // Only a setup that has passed both live Core SMC and backtest checks is displayed.
      const validated = { ...s, score, winRate };
      state.setups = [withPhase(validated), ...state.setups.filter((p) => p.setupKey !== s.setupKey)];
      emit();
    } catch (e) {
      console.error("[scan-runner] monitor", s.symbol, e);
    } finally {
      monitoringSetups.delete(s.setupKey);
    }
  }
}

/** Called by the UI with the current favourites/settings; keeps the loop alive across navigation. */
export function configureScanRunner(
  next: { favorites: MarketSymbol[]; mode: Mode; volumeMultiplier: number },
  fetcher: OhlcvFetcher,
) {
  fetchOhlcv = createRateSafeOhlcvFetcher(fetcher ?? (getOhlcvClient as unknown as OhlcvFetcher));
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
