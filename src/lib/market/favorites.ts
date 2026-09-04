/**
 * Account-bound favourites. Stored in the backend (watchlist_assets) and keyed to the
 * signed-in user, so favourites follow the account across devices and never live in
 * device-local storage.
 */
import { supabase } from "@/integrations/supabase/client";
import type { MarketAssetType, MarketSymbol } from "./symbol-types";

export async function listFavorites(): Promise<MarketSymbol[]> {
  const { data, error } = await supabase
    .from("watchlist_assets")
    .select("symbol, asset_type, list_name")
    .eq("favorite", true)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []).map((r) => ({
    symbol: r.symbol as string,
    type: r.asset_type as MarketAssetType,
    venue: (r.list_name as string) || "auto",
  }));
}

export async function addFavorite(s: MarketSymbol): Promise<void> {
  const { data: auth } = await supabase.auth.getUser();
  const userId = auth.user?.id;
  if (!userId) return;
  const { error } = await supabase.from("watchlist_assets").insert({
    user_id: userId,
    symbol: s.symbol,
    asset_type: s.type,
    favorite: true,
    list_name: s.venue,
  });
  if (error) throw error;
}

export async function removeFavorite(symbol: string): Promise<void> {
  const { error } = await supabase.from("watchlist_assets").delete().eq("symbol", symbol).eq("favorite", true);
  if (error) throw error;
}
