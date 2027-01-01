import { supabase } from "@/integrations/supabase/client";
import type { Candle, Mode } from "@/lib/smc/types";
import { savePatternOutcomes, type PatternOutcome, type PatternScope, type PatternSignature } from "@/lib/smc/pattern-memory";

export type LiveMarketRegime = "TREND_BULLISH" | "TREND_BEARISH" | "RANGING" | "HIGH_VOLATILITY" | "LOW_VOLATILITY" | "TRANSITIONAL";
export type LiveExecutionStatus = "PENDING" | "FILLED" | "TP1_HIT" | "TP2_HIT" | "STOPPED" | "INVALIDATED";

export interface LiveSetupForLearning {
  setupKey: string; symbol: string; assetType: string; matrix: string; mode: Mode;
  direction: string; entry: number; stopLoss: number; tp1: number; tp2: number; at: number;
  patternSignature?: PatternSignature;
}
export interface RegimeAssessment { regime: LiveMarketRegime; volatilityRatio: number; directionalEfficiency: number; }
export interface AdaptiveShadowAssessment {
  regime: LiveMarketRegime; sampleSize: number; wins: number; losses: number;
  winRate: number | null; suggestedScoreAdjustment: number; applied: false; reason: string;
}

function mean(values: number[]): number { return values.length ? values.reduce((a,b)=>a+b,0)/values.length : 0; }
export function classifyLiveRegime(candles: Candle[]): RegimeAssessment {
  const bars = candles.filter(c => [c.open,c.high,c.low,c.close].every(Number.isFinite)).slice(-60);
  if (bars.length < 20) return { regime: "TRANSITIONAL", volatilityRatio: 1, directionalEfficiency: 0 };
  const tr = bars.map((c,i) => Math.max(c.high-c.low, i ? Math.abs(c.high-bars[i-1].close) : 0, i ? Math.abs(c.low-bars[i-1].close) : 0));
  const recentVol = mean(tr.slice(-10)) / Math.max(Math.abs(bars.at(-1)!.close), 1e-12);
  const baselineVol = mean(tr.slice(0, Math.max(1,tr.length-10))) / Math.max(Math.abs(bars.at(-1)!.close),1e-12);
  const volatilityRatio = baselineVol > 0 ? recentVol / baselineVol : 1;
  const start = bars[Math.max(0,bars.length-20)].close, end = bars.at(-1)!.close;
  const path = bars.slice(-20).reduce((sum,c,i,a)=>sum+(i?Math.abs(c.close-a[i-1].close):0),0);
  const directionalEfficiency = path > 0 ? Math.abs(end-start)/path : 0;
  if (volatilityRatio >= 1.6) return { regime: "HIGH_VOLATILITY", volatilityRatio, directionalEfficiency };
  if (volatilityRatio <= 0.65) return { regime: "LOW_VOLATILITY", volatilityRatio, directionalEfficiency };
  if (directionalEfficiency >= 0.58 && end > start) return { regime: "TREND_BULLISH", volatilityRatio, directionalEfficiency };
  if (directionalEfficiency >= 0.58 && end < start) return { regime: "TREND_BEARISH", volatilityRatio, directionalEfficiency };
  if (directionalEfficiency <= 0.25) return { regime: "RANGING", volatilityRatio, directionalEfficiency };
  return { regime: "TRANSITIONAL", volatilityRatio, directionalEfficiency };
}

function candleHit(c: Candle, level: number, previousClose?: number): boolean {
  if (c.low <= level && c.high >= level) return true;
  // A gap from the prior close to this candle's open crosses the level even
  // when the new candle's full range remains beyond it.
  return Number.isFinite(previousClose) &&
    Math.min(previousClose!, c.open) <= level &&
    Math.max(previousClose!, c.open) >= level;
}
function isLong(s: LiveSetupForLearning): boolean { return s.direction.toUpperCase() === "LONG"; }

/**
 * Uses only closed native LTF candles after the displayed setup timestamp.
 * Intrabar order is unknowable from OHLC: same-candle entry/SL is excluded as
 * unfilled/ambiguous, and targets are not credited on the entry candle.
 */
export async function trackDisplayedSetup(s: LiveSetupForLearning, candles: Candle[]): Promise<LiveExecutionStatus | null> {
  const { data: auth } = await supabase.auth.getUser();
  const userId = auth.user?.id;
  if (!userId || !candles.length) return null;
  const db = supabase as any;
  const { data: existing, error: readError } = await db.from("live_execution_outcomes")
    .select("*").eq("user_id", userId).eq("setup_key", s.setupKey).maybeSingle();
  if (readError) throw readError;
  const regimeAtSetup = classifyLiveRegime(candles.filter(c => c.ts <= s.at)).regime;

  if (!existing) {
    const { error } = await db.from("live_execution_outcomes").insert({
      user_id: userId, setup_key: s.setupKey, symbol: s.symbol, asset_type: s.assetType,
      matrix: s.matrix, mode: s.mode, direction: s.direction, entry: s.entry,
      stop_loss: s.stopLoss, tp1: s.tp1, tp2: s.tp2, setup_at: new Date(s.at).toISOString(),
      status: "PENDING", regime_at_setup: regimeAtSetup, last_processed_ts: s.at, pattern_signature: s.patternSignature ?? null,
    });
    if (error && error.code !== "23505") throw error;
  }
  const row = existing ?? (await db.from("live_execution_outcomes").select("*")
    .eq("user_id", userId).eq("setup_key", s.setupKey).single()).data;
  if (!row || row.status === "TP2_HIT" || row.status === "STOPPED" || row.status === "INVALIDATED") return row?.status ?? null;
  const fresh = candles.filter(c => c.ts > Number(row.last_processed_ts ?? s.at) && c.ts >= s.at);
  if (!fresh.length) return row.status as LiveExecutionStatus;
  let status: LiveExecutionStatus = row.status;
  let filledAt = row.filled_at ? new Date(row.filled_at).getTime() : null;
  let tp1Hit = !!row.tp1_hit;
  let resolvedAt: number | null = null;
  let outcome: "WIN" | "LOSS" | null = null;
  const long = isLong(s);
  for (const c of fresh) {
    const candleIndex = candles.indexOf(c);
    const previousClose = candleIndex > 0 ? candles[candleIndex - 1].close : undefined;
    if (status === "PENDING") {
      const entryHit = candleHit(c,s.entry,previousClose);
      const pendingStopHit = candleHit(c,s.stopLoss,previousClose);
      if (!entryHit) {
        if (pendingStopHit) { status = "INVALIDATED"; break; }
        continue;
      }
      if (pendingStopHit) {
        // The candle touched both entry and stop; without tick order we cannot prove
        // the entry filled before the stop, so exclude it rather than invent a loss.
        status = "INVALIDATED"; break;
      }
      // Do not award TP1/TP2 on the same OHLC candle as entry: intrabar ordering
      // is unknowable. Start target/stop evaluation from the next closed candle.
      status = "FILLED"; filledAt = c.ts;
      continue;
    }
    if (status === "FILLED" || status === "TP1_HIT") {
      const stopHit = candleHit(c,s.stopLoss,previousClose);
      const tp2Hit = candleHit(c,s.tp2,previousClose);
      if (stopHit && tp2Hit) { status = "STOPPED"; outcome = "LOSS"; resolvedAt = c.ts; break; }
      if (stopHit) { status = "STOPPED"; outcome = "LOSS"; resolvedAt = c.ts; break; }
      if (tp2Hit) { status = "TP2_HIT"; outcome = "WIN"; resolvedAt = c.ts; break; }
      if (!tp1Hit && candleHit(c,s.tp1,previousClose)) { tp1Hit = true; status = "TP1_HIT"; }
    }
  }
  const lastTs = resolvedAt ?? fresh.at(-1)!.ts;
  const fillCandle = filledAt ? fresh.find(c => c.ts === filledAt) : undefined;
  const fillRegime = filledAt && fillCandle
    ? classifyLiveRegime(candles.filter(c => c.ts <= fillCandle.ts)).regime
    : row.regime_at_entry;
  const resolutionRegime = resolvedAt
    ? classifyLiveRegime(candles.filter(c => c.ts <= resolvedAt)).regime
    : row.regime_at_resolution;
  const risk = Math.abs(s.entry - s.stopLoss);
  const rMultiple = outcome === "WIN" && risk > 0
    ? Math.abs(s.tp2 - s.entry) / risk
    : outcome === "LOSS" ? -1 : null;
  const { error: updateError } = await db.from("live_execution_outcomes").update({
    status, filled_at: filledAt ? new Date(filledAt).toISOString() : null,
    tp1_hit: tp1Hit, resolved_at: resolvedAt ? new Date(resolvedAt).toISOString() : null,
    outcome, r_multiple: rMultiple, regime_at_entry: fillRegime,
    regime_at_resolution: outcome ? resolutionRegime : row.regime_at_resolution,
    last_processed_ts: lastTs, updated_at: new Date().toISOString(),
  }).eq("id",row.id).eq("user_id",userId);
  if (updateError) throw updateError;
  if (outcome && resolvedAt) {
    const scope: PatternScope = { symbol:s.symbol, matrix:s.matrix, mode:s.mode as "strict"|"frequency", source:"LIVE" };
    const evidence: PatternOutcome = {
      ...scope, id: "LIVE:"+s.setupKey, ts: resolvedAt,
      signature: row.pattern_signature ?? s.patternSignature ?? { direction: long ? "LONG" : "SHORT", setupModel:"UNKNOWN", poiType:"UNKNOWN",
        ltfConfirmation:"NONE", entryPdZone:"UNAVAILABLE", htfPdQualified:null },
      outcome,
    };
    savePatternOutcomes(scope,[evidence]);
    await refreshLiveLearningInsights(s.symbol, s.matrix, s.mode).catch((e) =>
      console.error("[live-learning] insight refresh", e));
  }
  return status;
}

export async function invalidatePendingLiveSetup(setupKey: string): Promise<void> {
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return;
  const db = supabase as any;
  await db.from("live_execution_outcomes").update({
    status: "INVALIDATED", updated_at: new Date().toISOString(),
  }).eq("user_id",auth.user.id).eq("setup_key",setupKey).eq("status","PENDING");
}

/** Evidence-based regime report; only completed live outcomes are counted. */
export function buildRegimePerformance(rows: Array<{regime_at_entry:string|null; outcome:string|null; r_multiple:number|null}>) {
  const groups = new Map<string,{sampleSize:number;wins:number;losses:number;netR:number;rCount:number}>();
  for (const row of rows) {
    if (!row.outcome || !row.regime_at_entry) continue;
    const g = groups.get(row.regime_at_entry) ?? {sampleSize:0,wins:0,losses:0,netR:0,rCount:0};
    g.sampleSize++; if (row.outcome === "WIN") g.wins++; else if (row.outcome === "LOSS") g.losses++;
    if (Number.isFinite(row.r_multiple)) { g.netR += Number(row.r_multiple); g.rCount++; }
    groups.set(row.regime_at_entry,g);
  }
  return [...groups.entries()].map(([regime,g])=>({regime,...g,winRate:g.sampleSize?g.wins/g.sampleSize:null,averageR:g.rCount?g.netR/g.rCount:null}));
}

/** Shadow-only adaptive preference. It never changes authorization or execution. */
export function assessAdaptiveShadow(regime: LiveMarketRegime, rows: Array<{regime_at_entry:string|null;outcome:string|null}>): AdaptiveShadowAssessment {
  const sample = rows.filter(r=>r.regime_at_entry===regime && (r.outcome==="WIN"||r.outcome==="LOSS"));
  const wins=sample.filter(r=>r.outcome==="WIN").length, losses=sample.length-wins;
  const winRate=sample.length?wins/sample.length:null;
  const adjustment=sample.length<30?0:winRate!>=0.65?3:winRate!<=0.35?-3:0;
  return {regime,sampleSize:sample.length,wins,losses,winRate,suggestedScoreAdjustment:adjustment,applied:false,
    reason:sample.length<30?"Insufficient resolved live sample; remain neutral.":"Shadow recommendation only; institutional authorization is unchanged."};
}


export function buildLivePatternPerformance(rows: Array<{pattern_signature: PatternSignature | null; outcome: string | null; r_multiple: number | null}>) {
  const groups = new Map<string,{signature:PatternSignature;sampleSize:number;wins:number;losses:number;netR:number;rCount:number}>();
  const stableStringify = (value: unknown): string => {
    if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      return "{" + Object.keys(record).sort().map(key => JSON.stringify(key) + ":" + stableStringify(record[key])).join(",") + "}";
    }
    return JSON.stringify(value) ?? "null";
  };
  for (const row of rows) {
    if (!row.pattern_signature || (row.outcome !== "WIN" && row.outcome !== "LOSS")) continue;
    const key = stableStringify(row.pattern_signature);
    const group = groups.get(key) ?? {signature:row.pattern_signature,sampleSize:0,wins:0,losses:0,netR:0,rCount:0};
    group.sampleSize++;
    if (row.outcome === "WIN") group.wins++; else group.losses++;
    if (Number.isFinite(row.r_multiple)) { group.netR += Number(row.r_multiple); group.rCount++; }
    groups.set(key,group);
  }
  return [...groups.values()].map(group=>({...group,winRate:group.sampleSize?group.wins/group.sampleSize:null,averageR:group.rCount?group.netR/group.rCount:null}));
}

/** Read-only report for condition/regime analysis; adaptive suggestions remain shadow-only. */
export async function getLiveLearningReport(symbol?: string, matrix?: string, mode?: Mode) {
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return { outcomes: [], regimePerformance: [], adaptiveShadow: [] };
  const db = supabase as any;
  let query = db.from("live_execution_outcomes")
    .select("symbol,matrix,mode,direction,outcome,r_multiple,regime_at_entry,regime_at_setup,pattern_signature,resolved_at")
    .eq("user_id",auth.user.id).not("outcome","is",null).order("resolved_at",{ascending:false}).limit(5000);
  if (symbol) query = query.eq("symbol",symbol);
  if (matrix) query = query.eq("matrix",matrix);
  if (mode) query = query.eq("mode",mode);
  const { data, error } = await query;
  if (error) throw error;
  const rows = (data ?? []) as Array<{regime_at_entry:string|null;outcome:string|null;r_multiple:number|null;pattern_signature:PatternSignature|null}>;
  const regimePerformance = buildRegimePerformance(rows);
  const patternPerformance = buildLivePatternPerformance(rows);
  const regimes: LiveMarketRegime[] = ["TREND_BULLISH","TREND_BEARISH","RANGING","HIGH_VOLATILITY","LOW_VOLATILITY","TRANSITIONAL"];
  const adaptiveShadow = regimes.map(regime=>assessAdaptiveShadow(regime,rows));
  return { outcomes:data ?? [], regimePerformance, patternPerformance, adaptiveShadow };
}


/** Persist the latest regime/pattern analytics and shadow-only suggestions for this scope. */
export async function refreshLiveLearningInsights(symbol: string, matrix: string, mode: Mode): Promise<void> {
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return;
  const report = await getLiveLearningReport(symbol,matrix,mode);
  const db = supabase as any;
  const { error } = await db.from("live_learning_insights").upsert({
    user_id: auth.user.id,
    symbol,
    matrix,
    mode,
    resolved_sample_count: report.outcomes.length,
    regime_performance: report.regimePerformance,
    pattern_performance: report.patternPerformance,
    adaptive_shadow: report.adaptiveShadow,
    updated_at: new Date().toISOString(),
  }, { onConflict: "user_id,symbol,matrix,mode" });
  if (error) throw error;
}
