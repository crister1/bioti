/**
 * Active Execution persistence — validated setups live in the backend, not in component state,
 * so they survive navigation, refresh and new scans. Nothing here ever bulk-clears the table.
 */
import { supabase } from "@/integrations/supabase/client";
import type { ValidatedSetup } from "./orchestrator";

export interface ActiveSetupRow extends ValidatedSetup {
  id: string;
}

function toRow(r: Record<string, unknown>): ActiveSetupRow {
  return {
    id: String(r.id),
    setupKey: String(r.setup_key),
    poiKey: String(r.poi_key ?? ""),
    symbol: String(r.symbol),
    assetType: String(r.asset_type),
    pythSymbol: (r.pyth_symbol as string | null) ?? undefined,
    matrix: String(r.matrix),
    ltf: String(r.ltf),
    mode: r.mode as ValidatedSetup["mode"],
    direction: String(r.direction),
    score: Number(r.score),
    winRate: Number(r.win_rate),
    entry: Number(r.entry),
    stopLoss: Number(r.stop_loss),
    tp1: Number(r.tp1),
    tp2: Number(r.tp2),
    rr: Number(r.rr),
    at: new Date(String(r.updated_at ?? r.created_at)).getTime(),
    phase: (r.phase as ValidatedSetup["phase"]) ?? "CONFIRMED",
    cancelledAt: r.cancelled_at ? new Date(String(r.cancelled_at)).getTime() : undefined,
  };
}

export async function listActiveSetups(mode?: string): Promise<ActiveSetupRow[]> {
  let q = supabase.from("active_setups").select("*").order("created_at", { ascending: false });
  if (mode) q = q.eq("mode", mode);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []).map((r) => toRow(r as Record<string, unknown>));
}

/** Upsert on the existing setup identity key — duplicates are impossible. */
export async function persistActiveSetup(s: ValidatedSetup): Promise<ActiveSetupRow | null> {
  const { data: auth } = await supabase.auth.getUser();
  const userId = auth.user?.id;
  if (!userId) return null;
  const client = supabase as any;
  const { data, error } = await client
    .from("active_setups")
    .upsert(
      {
        user_id: userId,
        setup_key: s.setupKey,
        poi_key: s.poiKey,
        phase: s.phase ?? "CONFIRMED",
        cancelled_at: s.cancelledAt ? new Date(s.cancelledAt).toISOString() : null,
        symbol: s.symbol,
        asset_type: s.assetType,
        pyth_symbol: s.pythSymbol ?? null,
        matrix: s.matrix,
        ltf: s.ltf,
        mode: s.mode,
        direction: s.direction,
        score: s.score,
        win_rate: s.winRate,
        entry: s.entry,
        stop_loss: s.stopLoss,
        tp1: s.tp1,
        tp2: s.tp2,
        rr: s.rr,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,setup_key" },
    )
    .select()
    .single();
  if (error) throw error;
  return toRow(data as Record<string, unknown>);
}

/** Persist only real lifecycle transitions; no per-candle phase writes. */
export async function updateActiveSetupPhase(id: string, phase: NonNullable<ValidatedSetup["phase"]>, cancelledAt?: number): Promise<void> {
  const patch = { phase, cancelled_at: cancelledAt ? new Date(cancelledAt).toISOString() : null, updated_at: new Date().toISOString() };
  const { error } = await (supabase as any).from("active_setups").update(patch).eq("id", id);
  if (error) throw error;
}

/** Release a claim only when the same caller failed to persist its setup after claiming. */
export async function releaseConsumedPoi(poiKey: string): Promise<void> {
  if (!poiKey) return;
  const { data: auth } = await supabase.auth.getUser();
  const userId = auth.user?.id;
  if (!userId) return;
  const { error } = await (supabase as any).from("consumed_order_blocks").delete().eq("user_id", userId).eq("poi_key", poiKey);
  if (error) throw error;
}

/** Confluence monitoring keeps the live score in sync without recreating the row. */
export async function updateSetupScore(id: string, score: number, winRate?: number): Promise<void> {
  const patch = { score, updated_at: new Date().toISOString(), ...(winRate != null ? { win_rate: winRate } : {}) };
  await supabase.from("active_setups").update(patch).eq("id", id);
}

/** Only ever called when confluence drops below 75 (existing invalidation rule). */
export async function removeActiveSetup(id: string): Promise<void> {
  await supabase.from("active_setups").delete().eq("id", id);
}

/** Atomically claim a POI for this user. The database unique key makes concurrent scans safe. */
export async function claimConsumedPoi(poiKey: string, activeSetupId?: string): Promise<boolean> {
  if (!poiKey) return false;
  const { data: auth } = await supabase.auth.getUser();
  const userId = auth.user?.id;
  if (!userId) return false;
  const client = supabase as any;
  const { error } = await client.from("consumed_order_blocks").insert({
    user_id: userId,
    poi_key: poiKey,
    ...(activeSetupId ? { active_setup_id: activeSetupId } : {}),
  });
  if (!error) return true;
  // PostgreSQL unique violation means another scan/session already consumed this exact OB.
  if (error.code === "23505") return false;
  throw error;
}


/** Identify which pending setup won a concurrent claim for the same physical POI. */
export async function getConsumedPoiOwner(poiKey: string): Promise<string | null> {
  if (!poiKey) return null;
  const { data, error } = await (supabase as any)
    .from("consumed_order_blocks")
    .select("active_setup_id")
    .eq("poi_key", poiKey)
    .maybeSingle();
  if (error) throw error;
  return typeof data?.active_setup_id === "string" ? data.active_setup_id : null;
}
