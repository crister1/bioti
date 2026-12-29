import type { BacktestTrade, BacktestSetupModel, EntryPdZone } from "./backtest";
export type PatternOutcomeSource = "BACKTEST";
export type PatternDecision = "APPROVED" | "BLOCKED" | "UNPROVEN";
export interface PatternScope { symbol: string; matrix: string; mode: "strict" | "frequency"; source: PatternOutcomeSource; }
export interface PatternSignature {
  direction: "LONG" | "SHORT"; setupModel: BacktestSetupModel; poiType: "DECISIONAL" | "EXTREME" | "UNKNOWN";
  ltfConfirmation: "CHOCH" | "SCOB" | "BOTH" | "NONE"; entryPdZone: EntryPdZone; htfPdQualified: boolean | null;
}
export interface PatternOutcome extends PatternScope {
  id: string; ts: number; signature: PatternSignature; outcome: "WIN" | "LOSS";
}
export interface PatternAssessment {
  key: string; decision: PatternDecision; wins: number; losses: number; resolved: number; winRate: number | null; reason: string;
}
export const PATTERN_MEMORY_MIN_WINS = 3;
export const PATTERN_MEMORY_MIN_LOSSES_TO_BLOCK = 3;
export const PATTERN_MEMORY_RATIO = 3;
export function patternFingerprint(s: PatternSignature): string {
  return [s.direction, s.setupModel, s.poiType, s.ltfConfirmation, s.entryPdZone,
    s.htfPdQualified == null ? "HTF_NA" : s.htfPdQualified ? "HTF_PASS" : "HTF_FAIL"].join("|");
}
function sameScope(a: PatternScope, b: PatternScope): boolean {
  return a.symbol.toUpperCase() === b.symbol.toUpperCase() &&
    a.matrix === b.matrix && a.mode === b.mode;
}
/** Only prior resolved BACKTEST outcomes in the exact symbol/matrix/mode scope count. */
export function assessPattern(signature: PatternSignature, outcomes: PatternOutcome[], setupTs: number, scope: PatternScope): PatternAssessment {
  const key = patternFingerprint(signature);
  const deduped = [...new Map(outcomes.map((o) => [o.id, o])).values()];
  const relevant = deduped.filter((o) => o.source === "BACKTEST" && sameScope(o, scope) && Number.isFinite(o.ts) &&
    o.ts < setupTs && patternFingerprint(o.signature) === key);
  const wins = relevant.filter((o) => o.outcome === "WIN").length;
  const losses = relevant.filter((o) => o.outcome === "LOSS").length;
  const resolved = wins + losses;
  const winRate = resolved ? wins / resolved : null;
  if (losses >= PATTERN_MEMORY_MIN_LOSSES_TO_BLOCK && losses >= wins * PATTERN_MEMORY_RATIO)
    return { key, decision: "BLOCKED", wins, losses, resolved, winRate, reason: "Historical losses meet the 3:1 block threshold." };
  if (wins >= PATTERN_MEMORY_MIN_WINS && wins >= Math.max(1, losses) * PATTERN_MEMORY_RATIO)
    return { key, decision: "APPROVED", wins, losses, resolved, winRate, reason: "Historical wins meet the 3:1 approval threshold." };
  return { key, decision: "UNPROVEN", wins, losses, resolved, winRate, reason: "Pattern has not met the winning-evidence threshold." };
}
/** Builds resolved historical backtest evidence. No-fills, breakeven and unresolved trades are excluded. */
export function buildPatternOutcomes(trades: BacktestTrade[], scope: PatternScope): PatternOutcome[] {
  return [...trades].filter((t) => t.exitReason !== "BE" && (t.outcome === "WIN" || t.outcome === "LOSS") && Number.isFinite(t.resolvedTs))
    .sort((a, b) => (a.resolvedTs ?? 0) - (b.resolvedTs ?? 0)).map((t) => ({
    ...scope,
    // Prefer the originating POI/setup identity so the same setup remains one
    // evidence item across overlapping backtest windows and different fill candles.
    // Legacy trade rows retain the previous deterministic fallback identity.
    id: t.setupId
      ? [scope.source, scope.symbol, scope.matrix, scope.mode, t.setupId].join(":")
      : [scope.source, scope.symbol, scope.matrix, scope.mode, t.ts, t.direction, t.entry, t.setupModel].join(":"),
    ts: t.resolvedTs!,
    signature: { direction: t.direction, setupModel: t.setupModel, poiType: t.poiType, ltfConfirmation: t.ltfConfirmation,
      entryPdZone: t.entryPdZone, htfPdQualified: t.htfPdQualified },
    outcome: t.outcome as "WIN" | "LOSS",
  }));
}

const STORAGE_PREFIX = "bioti.pattern-memory.v1";
export function patternMemoryStorageKey(scope: PatternScope): string {
  return [STORAGE_PREFIX, scope.source, scope.symbol.toUpperCase(), scope.matrix, scope.mode].join(":");
}
function validOutcome(o: PatternOutcome, scope: PatternScope): boolean {
  return !!o && o.source === "BACKTEST" && Number.isFinite(o.ts) && (o.outcome === "WIN" || o.outcome === "LOSS") &&
    !!o.signature && sameScope(o, scope);
}
export function loadPatternOutcomes(scope: PatternScope): PatternOutcome[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(patternMemoryStorageKey(scope));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as PatternOutcome[];
    return Array.isArray(parsed) ? parsed.filter((o) => validOutcome(o, scope)) : [];
  } catch { return []; }
}
export function savePatternOutcomes(scope: PatternScope, outcomes: PatternOutcome[]): void {
  if (typeof window === "undefined") return;
  const byId = new Map<string, PatternOutcome>();
  for (const o of loadPatternOutcomes(scope)) byId.set(o.id, o);
  // A resolved setup is immutable evidence within this browser store. Replays of
  // overlapping windows can produce a different apparent result when their data
  // coverage differs; without replay provenance/versioning, replacing the first
  // record would silently rewrite historical evidence. Keep the first valid
  // resolved result for each originating setup ID.
  for (const o of outcomes) if (validOutcome(o, scope) && !byId.has(o.id)) byId.set(o.id, o);
  try { window.localStorage.setItem(patternMemoryStorageKey(scope), JSON.stringify([...byId.values()].sort((a, b) => a.ts - b.ts).slice(-5000))); }
  catch { /* Storage quota must never change an engine decision. */ }
}
