/**
 * Two-Tier BTC Confluence middleware (headless, post-calculation).
 *
 * Never recalculates the 5 core engines — it only adjusts the final score with one modifier.
 * Calibrations vs. the original spec:
 *  1. Condition C requires rvol14d >= 2.0 ALONE (microSync no longer waives the macro-trap penalty).
 *  2. BTC macro state is computed once per hierarchy and cached in memory (15s TTL, in-flight dedup),
 *     so per-altcoin evaluation is O(1).
 */
import type { Candle } from "./types";
import { runPDArrayEngine } from "./pdArrayEngine";
import { fibLevel } from "./fib";

export type Direction = "LONG" | "SHORT";
export type DirectionalVector = 1 | -1 | 0;
export type HierarchyType =
  | "MATRIX_A_M30_M15_M5"
  | "MATRIX_B_1H_M15_M5"
  | "MATRIX_C_4H_1H_M15"
  | "MATRIX_D_1D_4H_M15";
export type BTCZone = "DEEP_DISCOUNT" | "DISCOUNT" | "EQUILIBRIUM" | "PREMIUM" | "DEEP_PREMIUM";

export interface BTCMacroState {
  hierarchy: HierarchyType;
  dealingRangeHigh: number;
  dealingRangeLow: number;
  currentPrice: number;
  macroVector: DirectionalVector;
  interVector: DirectionalVector;
  microVector: DirectionalVector;
}

export interface AltcoinSignalPayload {
  pair: string;
  tradeDirection: Direction;
  baseConfluenceScore: number;
  rvol14d: number;
}

export interface ModifierOutput {
  pair: string;
  hierarchy: HierarchyType;
  originalScore: number;
  finalAdjustedScore: number;
  modifierDelta: number;
  passesExecutionThreshold: boolean;
  regimeState: "OPTIMAL_REVERSAL" | "FULL_SYNC" | "INTRADAY_PASS" | "MACRO_TRAP_PENALTY" | "NEUTRAL";
  matrixChecklistColor: "GREEN" | "AMBER" | "RED";
  audit: { btcFib: number; btcZone: BTCZone; microSync: boolean; rvolDecoupled: boolean };
}

/** BTC context timeframes mirror the engine's native A–D matrix exactly. */
export const HIERARCHY_TFS: Record<HierarchyType, { macro: string; inter: string; micro: string }> = {
  MATRIX_A_M30_M15_M5: { macro: "M30", inter: "M15", micro: "M5" },
  MATRIX_B_1H_M15_M5: { macro: "1H", inter: "M15", micro: "M5" },
  MATRIX_C_4H_1H_M15: { macro: "4H", inter: "1H", micro: "M15" },
  MATRIX_D_1D_4H_M15: { macro: "1D", inter: "4H", micro: "M15" },
};

const EPS = 1e-9;
const EXECUTION_THRESHOLD = 75;
const RVOL_DECOUPLE = 2.0;

export function btcFibLevel(s: BTCMacroState): number {
  const range = s.dealingRangeHigh - s.dealingRangeLow;
  if (!Number.isFinite(range) || Math.abs(range) <= EPS * Math.max(1, Math.abs(s.dealingRangeHigh))) return 0.5;
  return fibLevel(s.currentPrice, s.dealingRangeHigh, s.dealingRangeLow);
}

export function classifyZone(fib: number): BTCZone {
  if (fib <= 0.21 + EPS) return "DEEP_DISCOUNT";
  if (fib >= 0.79 - EPS) return "DEEP_PREMIUM";
  if (Math.abs(fib - 0.5) <= 1e-4) return "EQUILIBRIUM";
  return fib < 0.5 ? "DISCOUNT" : "PREMIUM";
}

export function applyTwoTierBtcConfluence(btc: BTCMacroState, sig: AltcoinSignalPayload): ModifierOutput {
  const fib = btcFibLevel(btc);
  const zone = classifyZone(fib);
  const v = sig.tradeDirection === "LONG" ? 1 : -1;
  const microSync = v === btc.microVector && v === btc.interVector;
  const rvolDecoupled = Number.isFinite(sig.rvol14d) && sig.rvol14d >= RVOL_DECOUPLE;
  const inDiscount = zone === "DISCOUNT" || zone === "DEEP_DISCOUNT";
  const inPremium = zone === "PREMIUM" || zone === "DEEP_PREMIUM";
  const contradicts = (v === 1 && inPremium) || (v === -1 && inDiscount);

  let delta = 0;
  let regimeState: ModifierOutput["regimeState"] = "NEUTRAL";
  let color: ModifierOutput["matrixChecklistColor"] = "AMBER";

  if (microSync && ((v === 1 && zone === "DEEP_DISCOUNT") || (v === -1 && zone === "DEEP_PREMIUM"))) {
    delta = 10; regimeState = "OPTIMAL_REVERSAL"; color = "GREEN";
  } else if (microSync && ((v === 1 && zone === "DISCOUNT" && btc.macroVector === 1) || (v === -1 && zone === "PREMIUM" && btc.macroVector === -1))) {
    delta = 5; regimeState = "FULL_SYNC"; color = "GREEN";
  } else if (contradicts && rvolDecoupled) {
    delta = 0; regimeState = "INTRADAY_PASS"; color = "AMBER";
  } else if (contradicts) {
    delta = -15; regimeState = "MACRO_TRAP_PENALTY"; color = "RED";
  }

  const base = Number.isFinite(sig.baseConfluenceScore) ? sig.baseConfluenceScore : 0;
  const final = Math.min(100, Math.max(0, Math.round((base + delta) * 100) / 100));
  return {
    pair: sig.pair,
    hierarchy: btc.hierarchy,
    originalScore: base,
    finalAdjustedScore: final,
    modifierDelta: delta,
    passesExecutionThreshold: final >= EXECUTION_THRESHOLD,
    regimeState,
    matrixChecklistColor: color,
    audit: { btcFib: fib, btcZone: zone, microSync, rvolDecoupled },
  };
}

// ---------------- BTC state builder + global cache ----------------

function vectorOf(candles: Candle[]): DirectionalVector {
  const r = candles.length ? runPDArrayEngine(candles) : null;
  const ev = r?.lastStructureEvent;
  return ev ? (ev.direction === "bull" ? 1 : -1) : 0;
}

export function buildBTCMacroState(
  hierarchy: HierarchyType,
  c: { macro: Candle[]; inter: Candle[]; micro: Candle[] },
): BTCMacroState | null {
  const pd = c.macro.length ? runPDArrayEngine(c.macro) : null;
  const last = c.micro[c.micro.length - 1] ?? c.macro[c.macro.length - 1];
  if (!pd || !last) return null;
  return {
    hierarchy,
    dealingRangeHigh: pd.state.highestHigh,
    dealingRangeLow: pd.state.lowestLow,
    currentPrice: last.close,
    macroVector: vectorOf(c.macro),
    interVector: vectorOf(c.inter),
    microVector: vectorOf(c.micro),
  };
}

const TTL_MS = 15_000;
const cache = new Map<HierarchyType, { at: number; state: BTCMacroState | null }>();
const inflight = new Map<HierarchyType, Promise<BTCMacroState | null>>();

export type BTCCandleLoader = (tf: string) => Promise<Candle[]>;

/** Returns cached BTC state (computed at most once per 15s per hierarchy, shared by all pairs). */
export async function getBTCMacroState(hierarchy: HierarchyType, load: BTCCandleLoader): Promise<BTCMacroState | null> {
  const hit = cache.get(hierarchy);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.state;
  const pending = inflight.get(hierarchy);
  if (pending) return pending;
  const tfs = HIERARCHY_TFS[hierarchy];
  const p = (async () => {
    try {
      const [macro, inter, micro] = await Promise.all([load(tfs.macro), load(tfs.inter), load(tfs.micro)]);
      const state = buildBTCMacroState(hierarchy, { macro, inter, micro });
      cache.set(hierarchy, { at: Date.now(), state });
      return state;
    } catch {
      return hit?.state ?? null; // keep last good state on failure
    } finally {
      inflight.delete(hierarchy);
    }
  })();
  inflight.set(hierarchy, p);
  return p;
}

/** Synchronous read for hot loops (null if not yet warmed). */
export function peekBTCMacroState(hierarchy: HierarchyType): BTCMacroState | null {
  return cache.get(hierarchy)?.state ?? null;
}
