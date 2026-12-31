/**
 * Active Execution persistence — validated setups live in the backend, not in component state,
 * so they survive navigation, refresh and new scans. Nothing here ever bulk-clears the table.
 */
import { supabase } from "@/integrations/supabase/client";
import { isValidatedSetup, type ValidatedSetup } from "./orchestrator";

export interface ActiveSetupRow extends ValidatedSetup {
  id: string;
}

function toRow(r: Record<string, unknown>): ActiveSetupRow {
  return {
    id: String(r.id),
    setupKey: String(r.setup_key),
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
    // created_at is the original time the setup first passed; updated_at also changes
    // during score refreshes and must not reset the setup age.
    at: new Date(String(r.created_at ?? r.updated_at)).getTime(),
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
  if (!isValidatedSetup(s)) return null;
  const { data: auth } = await supabase.auth.getUser();
  const userId = auth.user?.id;
  if (!userId) return null;
  const { data, error } = await supabase
    .from("active_setups")
    .upsert(
      {
        user_id: userId,
        setup_key: s.setupKey,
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

/** Confluence monitoring keeps the live score in sync without recreating the row. */
export async function updateSetupScore(id: string, score: number, winRate?: number): Promise<void> {
  const patch = { score, updated_at: new Date().toISOString(), ...(winRate != null ? { win_rate: winRate } : {}) };
  await supabase.from("active_setups").update(patch).eq("id", id);
}

/** Only ever called when confluence drops below the shared 35-point pass threshold (existing invalidation rule). */
export async function removeActiveSetup(id: string): Promise<void> {
  await supabase.from("active_setups").delete().eq("id", id);
}
