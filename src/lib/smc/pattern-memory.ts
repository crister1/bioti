import type { BacktestTrade, BacktestSetupModel, EntryPdZone } from "./backtest";
export type PatternOutcomeSource = "BACKTEST" | "LIVE";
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
// Pattern Memory owns a dedicated ledger. It is intentionally independent of the
// cumulative execution/backtest trade ledger (bioti.bt.v3).
const STORAGE_PREFIX = "bioti.pattern-memory.ledger.v1";
const LEGACY_V2_PREFIX = "bioti.pattern-memory.v2";
const MAX_PATTERN_EVIDENCE = 5000;

interface PatternMemoryLedger {
  schemaVersion: 1;
  scope: PatternScope;
  createdAt: number;
  updatedAt: number;
  outcomes: PatternOutcome[];
}

function scopeStorageSuffix(scope: PatternScope): string {
  return [scope.source, scope.symbol.toUpperCase(), scope.matrix, scope.mode].join(":");
}
export function patternMemoryStorageKey(scope: PatternScope): string {
  return [STORAGE_PREFIX, scopeStorageSuffix(scope)].join(":");
}
function legacyV2StorageKey(scope: PatternScope): string {
  return [LEGACY_V2_PREFIX, scopeStorageSuffix(scope)].join(":");
}
function validOutcome(o: PatternOutcome, scope: PatternScope): boolean {
  return !!o && typeof o.id === "string" && o.id.length > 0 &&
    Number.isFinite(o.ts) && (o.outcome === "WIN" || o.outcome === "LOSS") &&
    !!o.signature && (o.signature.direction === "LONG" || o.signature.direction === "SHORT") &&
    (o.signature.setupModel === "SETUP_1_INDUCED_OB" || o.signature.setupModel === "SETUP_2_LIQUIDITY_RAID" || o.signature.setupModel === "SETUP_3_INSTITUTIONAL" || o.signature.setupModel === "UNKNOWN") &&
    (o.signature.poiType === "DECISIONAL" || o.signature.poiType === "EXTREME" || o.signature.poiType === "UNKNOWN") &&
    (o.signature.ltfConfirmation === "CHOCH" || o.signature.ltfConfirmation === "SCOB" || o.signature.ltfConfirmation === "BOTH" || o.signature.ltfConfirmation === "NONE") &&
    (o.signature.entryPdZone === "DISCOUNT" || o.signature.entryPdZone === "EQUILIBRIUM" || o.signature.entryPdZone === "PREMIUM" || o.signature.entryPdZone === "UNAVAILABLE") &&
    (o.signature.htfPdQualified === null || typeof o.signature.htfPdQualified === "boolean") &&
    sameScope(o, scope);
}
function uniqueSortedOutcomes(scope: PatternScope, outcomes: PatternOutcome[]): PatternOutcome[] {
  const byId = new Map<string, PatternOutcome>();
  for (const outcome of outcomes) {
    if (validOutcome(outcome, scope)) byId.set(outcome.id, outcome);
  }
  return [...byId.values()].sort((a, b) => a.ts - b.ts).slice(-MAX_PATTERN_EVIDENCE);
}
function parseLedger(raw: string | null, scope: PatternScope): PatternMemoryLedger | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PatternMemoryLedger;
    if (parsed?.schemaVersion !== 1 || !sameScope(parsed.scope, scope) || !Array.isArray(parsed.outcomes)) return null;
    return {
      schemaVersion: 1,
      scope,
      createdAt: Number.isFinite(parsed.createdAt) ? parsed.createdAt : Date.now(),
      updatedAt: Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : Date.now(),
      outcomes: uniqueSortedOutcomes(scope, parsed.outcomes),
    };
  } catch { return null; }
}
export function loadPatternOutcomes(scope: PatternScope): PatternOutcome[] {
  if (typeof window === "undefined") return [];
  try {
    const key = patternMemoryStorageKey(scope);
    const current = parseLedger(window.localStorage.getItem(key), scope);
    if (current) return current.outcomes;

    // Migrate only the prior POI_V2 evidence store. The older v1 fill-time evidence
    // is deliberately never imported because its identity cannot be reconciled safely.
    const legacyRaw = window.localStorage.getItem(legacyV2StorageKey(scope));
    if (!legacyRaw) return [];
    const legacy = JSON.parse(legacyRaw) as PatternOutcome[];
    if (!Array.isArray(legacy)) return [];
    const migrated = uniqueSortedOutcomes(scope, legacy);
    if (migrated.length) {
      const now = Date.now();
      const ledger: PatternMemoryLedger = {
        schemaVersion: 1, scope, createdAt: now, updatedAt: now, outcomes: migrated,
      };
      window.localStorage.setItem(key, JSON.stringify(ledger));
    }
    return migrated;
  } catch { return []; }
}
export function savePatternOutcomes(scope: PatternScope, outcomes: PatternOutcome[]): void {
  if (typeof window === "undefined") return;
  try {
    const key = patternMemoryStorageKey(scope);
    const current = parseLedger(window.localStorage.getItem(key), scope);
    // loadPatternOutcomes also performs the one-time safe migration from POI_V2 storage.
    const existing = current?.outcomes ?? loadPatternOutcomes(scope);
    const merged = uniqueSortedOutcomes(scope, [...existing, ...outcomes]);
    const now = Date.now();
    const ledger: PatternMemoryLedger = {
      schemaVersion: 1,
      scope,
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
      outcomes: merged,
    };
    window.localStorage.setItem(key, JSON.stringify(ledger));
  } catch { /* Storage quota must never change an engine decision. */ }
}
