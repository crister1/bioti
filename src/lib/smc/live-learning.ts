import { supabase } from "@/integrations/supabase/client";
import type { Candle, Mode } from "@/lib/smc/types";
import { savePatternOutcomes, type PatternOutcome, type PatternScope } from "@/lib/smc/pattern-memory";

export type LiveMarketRegime = "TREND_BULLISH" | "TREND_BEARISH" | "RANGING" | "HIGH_VOLATILITY" | "LOW_VOLATILITY" | "TRANSITIONAL";
export type LiveExecutionStatus = "PENDING" | "FILLED" | "TP1_HIT" | "TP2_HIT" | "STOPPED";

export interface LiveSetupForLearning {
  setupKey: string; symbol: string; assetType: string; matrix: string; mode: Mode;
  direction: string; entry: number; stopLoss: number; tp1: number; tp2: number; at: number;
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

function candleHit(c: Candle, level: number): boolean { return c.low <= level && c.high >= level; }
function isLong(s: LiveSetupForLearning): boolean { return s.direction.toUpperCase() === "LONG"; }

/**
 * Uses only closed native LTF candles after the displayed setup timestamp.
 * A candle that crosses entry and SL/TP2 is treated conservatively as an SL
 * because OHLC data cannot establish the intrabar event order.
 */
export async function trackDisplayedSetup(s: LiveSetupForLearning, candles: Candle[]): Promise<void> {
  const { data: auth } = await supabase.auth.getUser();
  const userId = auth.user?.id;
  if (!userId || !candles.length) return;
  const db = supabase as any;
  const { data: existing, error: readError } = await db.from("live_execution_outcomes")
    .select("*").eq("user_id", userId).eq("setup_key", s.setupKey).maybeSingle();
  if (readError) throw readError;
  const regime = classifyLiveRegime(candles).regime;
  if (!existing) {
    const { error } = await db.from("live_execution_outcomes").insert({
      user_id: userId, setup_key: s.setupKey, symbol: s.symbol, asset_type: s.assetType,
      matrix: s.matrix, mode: s.mode, direction: s.direction, entry: s.entry,
      stop_loss: s.stopLoss, tp1: s.tp1, tp2: s.tp2, setup_at: new Date(s.at).toISOString(),
      status: "PENDING", regime_at_setup: regime, last_processed_ts: s.at,
    });
    if (error && error.code !== "23505") throw error;
  }
  const row = existing ?? (await db.from("live_execution_outcomes").select("*")
    .eq("user_id", userId).eq("setup_key", s.setupKey).single()).data;
  if (!row || row.status === "TP2_HIT" || row.status === "STOPPED") return;
  const fresh = candles.filter(c => c.ts > Number(row.last_processed_ts ?? s.at) && c.ts >= s.at);
  if (!fresh.length) return;
  let status: LiveExecutionStatus = row.status;
  let filledAt = row.filled_at ? new Date(row.filled_at).getTime() : null;
  let tp1Hit = !!row.tp1_hit;
  let resolvedAt: number | null = null;
  let outcome: "WIN" | "LOSS" | null = null;
  const long = isLong(s);
  for (const c of fresh) {
    if (status === "PENDING") {
      if (!candleHit(c,s.entry)) continue;
      const stopSameBar = candleHit(c,s.stopLoss);
      const tp2SameBar = candleHit(c,s.tp2);
      if (stopSameBar || tp2SameBar) {
        status = "STOPPED"; outcome = "LOSS"; resolvedAt = c.ts; filledAt = c.ts; break;
      }
      status = "FILLED"; filledAt = c.ts;
    }
    if (status === "FILLED" || status === "TP1_HIT") {
      const stopHit = candleHit(c,s.stopLoss);
      const tp2Hit = candleHit(c,s.tp2);
      if (stopHit && tp2Hit) { status = "STOPPED"; outcome = "LOSS"; resolvedAt = c.ts; break; }
      if (stopHit) { status = "STOPPED"; outcome = "LOSS"; resolvedAt = c.ts; break; }
      if (tp2Hit) { status = "TP2_HIT"; outcome = "WIN"; resolvedAt = c.ts; break; }
      if (!tp1Hit && candleHit(c,s.tp1)) { tp1Hit = true; status = "TP1_HIT"; }
    }
  }
  const lastTs = fresh.at(-1)!.ts;
  const { error: updateError } = await db.from("live_execution_outcomes").update({
    status, filled_at: filledAt ? new Date(filledAt).toISOString() : null,
    tp1_hit: tp1Hit, resolved_at: resolvedAt ? new Date(resolvedAt).toISOString() : null,
    outcome, regime_at_entry: filledAt ? (row.regime_at_entry ?? regime) : row.regime_at_entry,
    regime_at_resolution: outcome ? regime : row.regime_at_resolution,
    last_processed_ts: lastTs, updated_at: new Date().toISOString(),
  }).eq("id",row.id).eq("user_id",userId);
  if (updateError) throw updateError;
  if (outcome && resolvedAt) {
    const scope: PatternScope = { symbol:s.symbol, matrix:s.matrix, mode:s.mode as "strict"|"frequency", source:"LIVE" };
    const evidence: PatternOutcome = {
      ...scope, id: "LIVE:"+s.setupKey, ts: resolvedAt,
      signature: { direction: long ? "LONG" : "SHORT", setupModel:"UNKNOWN", poiType:"UNKNOWN",
        ltfConfirmation:"NONE", entryPdZone:"UNAVAILABLE", htfPdQualified:null },
      outcome,
    };
    savePatternOutcomes(scope,[evidence]);
  }
}

/** Evidence-based regime report; only completed live outcomes are counted. */
export function buildRegimePerformance(rows: Array<{regime_at_entry:string|null; outcome:string|null; r_multiple:number|null}>) {
  const groups = new Map<string,{sampleSize:number;wins:number;losses:number;netR:number}>();
  for (const row of rows) {
    if (!row.outcome || !row.regime_at_entry) continue;
    const g = groups.get(row.regime_at_entry) ?? {sampleSize:0,wins:0,losses:0,netR:0};
    g.sampleSize++; if (row.outcome === "WIN") g.wins++; else if (row.outcome === "LOSS") g.losses++;
    g.netR += Number(row.r_multiple ?? 0); groups.set(row.regime_at_entry,g);
  }
  return [...groups.entries()].map(([regime,g])=>({regime,...g,winRate:g.sampleSize?g.wins/g.sampleSize:null,averageR:g.sampleSize?g.netR/g.sampleSize:0}));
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
