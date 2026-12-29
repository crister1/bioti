import type { BacktestTrade, BacktestSetupModel, EntryPdZone } from "./backtest";
import { supabase } from "@/integrations/supabase/client";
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
  return a.symbol.toUpperCase() === b.symbol.toUpperCase() &&
    a.matrix === b.matrix && a.mode === b.mode;
}
/** BACKTEST and LIVE evidence share one symbol/matrix/mode pool; source remains on each row for audit. Only prior resolutions count. */
export function assessPattern(signature: PatternSignature, outcomes: PatternOutcome[], setupTs: number, scope: PatternScope): PatternAssessment {
  const key = patternFingerprint(signature);
  const deduped = [...new Map(outcomes.map((o) => [o.id, o])).values()];
  const relevant = deduped.filter((o) => sameScope(o, scope) && Number.isFinite(o.ts) &&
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
/** Builds resolved evidence for one source; callers may combine BACKTEST and LIVE rows. No-fills and unresolved trades are excluded. */
export function buildPatternOutcomes(trades: BacktestTrade[], scope: PatternScope): PatternOutcome[] {
  return [...trades].filter((t) => t.exitReason !== "BE" && (t.outcome === "WIN" || t.outcome === "LOSS") && Number.isFinite(t.resolvedTs))
    .sort((a, b) => (a.resolvedTs ?? 0) - (b.resolvedTs ?? 0)).map((t) => ({
    ...scope, id: [scope.source, scope.symbol, scope.matrix, scope.mode, t.ts, t.direction, t.entry, t.setupModel].join(":"),
    ts: t.resolvedTs!,
    signature: { direction: t.direction, setupModel: t.setupModel, poiType: t.poiType, ltfConfirmation: t.ltfConfirmation,
      entryPdZone: t.entryPdZone, htfPdQualified: t.htfPdQualified },
    outcome: t.outcome as "WIN" | "LOSS",
  }));
}

/** Loads verified engine-owned LIVE outcomes. Supabase RLS scopes rows to the signed-in user. */
export async function loadLivePatternOutcomes(scope: Omit<PatternScope, "source">): Promise<PatternOutcome[]> {
  const { data, error } = await supabase
    .from("live_pattern_memory_outcomes")
    .select("id,symbol,matrix,mode,direction,setup_model,poi_type,ltf_confirmation,entry_pd_zone,htf_pd_qualified,outcome,resolved_at")
    .eq("symbol", scope.symbol)
    .eq("matrix", scope.matrix)
    .eq("mode", scope.mode)
    .order("resolved_at", { ascending: true })
    .limit(5000);
  if (error) throw error;

  const rows: PatternOutcome[] = [];
  for (const row of data ?? []) {
    const ts = Date.parse(row.resolved_at);
    const direction = row.direction;
    const poiType = row.poi_type;
    const ltfConfirmation = row.ltf_confirmation;
    const entryPdZone = row.entry_pd_zone;
    const outcome = row.outcome;
    if (!Number.isFinite(ts) || (direction !== "LONG" && direction !== "SHORT") ||
      !new Set<string>(["DECISIONAL", "EXTREME", "UNKNOWN"]).has(poiType) ||
      !new Set<string>(["CHOCH", "SCOB", "BOTH", "NONE"]).has(ltfConfirmation) ||
      !new Set<string>(["DISCOUNT", "PREMIUM", "EQUILIBRIUM", "UNAVAILABLE"]).has(entryPdZone) ||
      (outcome !== "WIN" && outcome !== "LOSS")) continue;

    rows.push({
      id: row.id,
      symbol: row.symbol,
      matrix: row.matrix,
      mode: row.mode as "strict" | "frequency",
      source: "LIVE",
      ts,
      signature: {
        direction,
        setupModel: row.setup_model as BacktestSetupModel,
        poiType: poiType as PatternSignature["poiType"],
        ltfConfirmation: ltfConfirmation as PatternSignature["ltfConfirmation"],
        entryPdZone: entryPdZone as EntryPdZone,
        htfPdQualified: row.htf_pd_qualified,
      },
      outcome,
    });
  }
  return rows;
}

const STORAGE_PREFIX = "bioti.pattern-memory.v1";
export function patternMemoryStorageKey(scope: PatternScope): string {
  return [STORAGE_PREFIX, scope.source, scope.symbol.toUpperCase(), scope.matrix, scope.mode].join(":");
}
function validOutcome(o: PatternOutcome, scope: PatternScope): boolean {
  return !!o && Number.isFinite(o.ts) && (o.outcome === "WIN" || o.outcome === "LOSS") &&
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
  for (const o of outcomes) if (validOutcome(o, scope)) byId.set(o.id, o);
  try { window.localStorage.setItem(patternMemoryStorageKey(scope), JSON.stringify([...byId.values()].sort((a, b) => a.ts - b.ts).slice(-5000))); }
  catch { /* Storage quota must never change an engine decision. */ }
}
