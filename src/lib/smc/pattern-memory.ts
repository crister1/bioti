import type { BacktestTrade, BacktestSetupModel, EntryPdZone } from "./backtest";

export type PatternOutcomeSource = "BACKTEST" | "LIVE";
export type PatternDecision = "APPROVED" | "BLOCKED" | "UNPROVEN";

export interface PatternScope {
  symbol: string;
  matrix: string;
  mode: "strict" | "frequency";
  source: PatternOutcomeSource;
}
export interface PatternSignature {
  direction: "LONG" | "SHORT";
  setupModel: BacktestSetupModel;
  poiType: "DECISIONAL" | "EXTREME" | "UNKNOWN";
  ltfConfirmation: "CHOCH" | "SCOB" | "BOTH" | "NONE";
  entryPdZone: EntryPdZone;
  htfPdQualified: boolean | null;
}
export interface PatternOutcome {
  id: string;
  ts: number;
  signature: PatternSignature;
  outcome: "WIN" | "LOSS";
  source: PatternOutcomeSource;
}
export interface PatternAssessment {
  key: string;
  decision: PatternDecision;
  wins: number;
  losses: number;
  resolved: number;
  winRate: number | null;
  reason: string;
}

export const PATTERN_MEMORY_MIN_WINS = 3;
export const PATTERN_MEMORY_MIN_LOSSES_TO_BLOCK = 3;
export const PATTERN_MEMORY_RATIO = 3;

export function patternFingerprint(s: PatternSignature): string {
  return [s.direction, s.setupModel, s.poiType, s.ltfConfirmation, s.entryPdZone,
    s.htfPdQualified == null ? "HTF_NA" : s.htfPdQualified ? "HTF_PASS" : "HTF_FAIL"].join("|");
}

/** Strictly excludes outcomes at or after setupTs to prevent look-ahead. */
export function assessPattern(
  signature: PatternSignature, outcomes: PatternOutcome[], setupTs: number, scope: PatternScope,
): PatternAssessment {
  const key = patternFingerprint(signature);
  const relevant = outcomes.filter((o) => o.source === scope.source && o.ts < setupTs &&
    patternFingerprint(o.signature) === key);
  const wins = relevant.filter((o) => o.outcome === "WIN").length;
  const losses = relevant.filter((o) => o.outcome === "LOSS").length;
  const resolved = wins + losses;
  const winRate = resolved ? wins / resolved : null;
  if (losses >= PATTERN_MEMORY_MIN_LOSSES_TO_BLOCK && losses >= wins * PATTERN_MEMORY_RATIO) {
    return { key, decision: "BLOCKED", wins, losses, resolved, winRate, reason: "Historical losses meet the 3:1 block threshold." };
  }
  if (wins >= PATTERN_MEMORY_MIN_WINS && wins >= Math.max(1, losses) * PATTERN_MEMORY_RATIO) {
    return { key, decision: "APPROVED", wins, losses, resolved, winRate, reason: "Historical wins meet the 3:1 approval threshold." };
  }
  return { key, decision: "UNPROVEN", wins, losses, resolved, winRate, reason: "Pattern has not met the winning-evidence threshold." };
}

export function buildPatternOutcomes(trades: BacktestTrade[], source: PatternOutcomeSource): PatternOutcome[] {
  return [...trades].filter((t) => t.outcome === "WIN" || t.outcome === "LOSS")
    .sort((a, b) => a.ts - b.ts).map((t) => ({
      id: [t.ts, t.direction, t.entry, t.setupModel].join(":"),
      ts: t.ts,
      signature: { direction: t.direction, setupModel: t.setupModel, poiType: t.poiType,
        ltfConfirmation: t.ltfConfirmation, entryPdZone: t.entryPdZone, htfPdQualified: t.htfPdQualified },
      outcome: t.outcome as "WIN" | "LOSS",
      source,
    }));
}

const STORAGE_PREFIX = "bioti.pattern-memory.v1";
export function patternMemoryStorageKey(scope: PatternScope): string {
  return [STORAGE_PREFIX, scope.source, scope.symbol, scope.matrix, scope.mode].join(":");
}
export function loadPatternOutcomes(scope: PatternScope): PatternOutcome[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(patternMemoryStorageKey(scope));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as PatternOutcome[];
    return Array.isArray(parsed) ? parsed.filter((o) => o && Number.isFinite(o.ts) &&
      (o.outcome === "WIN" || o.outcome === "LOSS") && o.source === scope.source && o.signature) : [];
  } catch { return []; }
}
export function savePatternOutcomes(scope: PatternScope, outcomes: PatternOutcome[]): void {
  if (typeof window === "undefined") return;
  const byId = new Map<string, PatternOutcome>();
  for (const o of loadPatternOutcomes(scope)) byId.set(o.id, o);
  for (const o of outcomes) if (o.source === scope.source) byId.set(o.id, o);
  try {
    window.localStorage.setItem(patternMemoryStorageKey(scope),
      JSON.stringify([...byId.values()].sort((a, b) => a.ts - b.ts).slice(-5000)));
  } catch { /* Storage quota must never change an engine decision. */ }
}
