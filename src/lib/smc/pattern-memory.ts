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
  return a.source === b.source && a.symbol.toUpperCase() === b.symbol.toUpperCase() &&
    a.matrix === b.matrix && a.mode === b.mode;
}
/** Only same-scope outcomes resolved strictly before setupTs can authorize a pattern. */
export function assessPattern(signature: PatternSignature, outcomes: PatternOutcome[], setupTs: number, scope: PatternScope): PatternAssessment {
  const key = patternFingerprint(signature);
  // A replay can overlap previously persisted windows. Count each stable setup ID
  // once; later entries win so fresh baseline evidence supersedes stale duplicates.
  const unique = new Map<string, PatternOutcome>();
  for (const outcome of outcomes) {
    if (sameScope(outcome, scope) && Number.isFinite(outcome.ts) && outcome.ts < setupTs &&
        patternFingerprint(outcome.signature) === key && (outcome.outcome === "WIN" || outcome.outcome === "LOSS")) {
      unique.set(outcome.id, outcome);
    }
  }
  const relevant = [...unique.values()];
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
/** Builds evidence for exactly one scope. No-fills and unresolved trades are excluded. */
export function buildPatternOutcomes(trades: BacktestTrade[], scope: PatternScope): PatternOutcome[] {
  return [...trades].filter((t) =>
    (t.outcome === "WIN" || t.outcome === "LOSS") &&
    Number.isFinite(t.ts) && Number.isFinite(t.resolvedTs) && t.resolvedTs! >= t.ts)
    .sort((a, b) => (a.resolvedTs ?? 0) - (b.resolvedTs ?? 0)).map((t) => ({
    ...scope, id: Number.isFinite(t.poiTs) && Number.isFinite(t.poiHigh) && Number.isFinite(t.poiLow)
      ? ["POI_V2", scope.source, scope.symbol, scope.matrix, scope.mode, t.direction, t.poiTs, t.poiHigh, t.poiLow].join(":")
      : [scope.source, scope.symbol, scope.matrix, scope.mode, t.ts, t.direction, t.entry, t.setupModel].join(":"),
    ts: t.resolvedTs!,
    signature: { direction: t.direction, setupModel: t.setupModel, poiType: t.poiType, ltfConfirmation: t.ltfConfirmation,
      entryPdZone: t.entryPdZone, htfPdQualified: t.htfPdQualified },
    outcome: t.outcome as "WIN" | "LOSS",
  }));
}
// v1 evidence used fill-time IDs and cannot be safely deduplicated by originating POI.
// Start a clean evidence namespace rather than letting unverifiable legacy rows authorize patterns.
const STORAGE_PREFIX = "bioti.pattern-memory.v2";
export function patternMemoryStorageKey(scope: PatternScope): string {
  return [STORAGE_PREFIX, scope.source, scope.symbol.toUpperCase(), scope.matrix, scope.mode].join(":");
}
function validOutcome(o: PatternOutcome, scope: PatternScope): boolean {
  return !!o && typeof o.id === "string" && o.id.length > 0 &&
    Number.isFinite(o.ts) && (o.outcome === "WIN" || o.outcome === "LOSS") &&
    !!o.signature && (o.signature.direction === "LONG" || o.signature.direction === "SHORT") &&
    (o.signature.setupModel === "SETUP_1_INDUCED_OB" || o.signature.setupModel === "SETUP_2_LIQUIDITY_RAID" || o.signature.setupModel === "UNKNOWN") &&
    (o.signature.poiType === "DECISIONAL" || o.signature.poiType === "EXTREME" || o.signature.poiType === "UNKNOWN") &&
    (o.signature.ltfConfirmation === "CHOCH" || o.signature.ltfConfirmation === "SCOB" || o.signature.ltfConfirmation === "BOTH" || o.signature.ltfConfirmation === "NONE") &&
    (o.signature.entryPdZone === "DISCOUNT" || o.signature.entryPdZone === "EQUILIBRIUM" || o.signature.entryPdZone === "PREMIUM" || o.signature.entryPdZone === "UNAVAILABLE") &&
    (o.signature.htfPdQualified === null || typeof o.signature.htfPdQualified === "boolean") &&
    sameScope(o, scope);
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
  for (const o of outcomes) if (validOutcome(o, scope)) byId.set(o.id, o);
  try { window.localStorage.setItem(patternMemoryStorageKey(scope), JSON.stringify([...byId.values()].sort((a, b) => a.ts - b.ts).slice(-5000))); }
  catch { /* Storage quota must never change an engine decision. */ }
}
