/**
 * Shared scan cache — a pair/matrix scanned by one user is reused by every other user
 * for a short freshness window, so the same pair is never re-fetched from the exchange APIs
 * while a result (setup or "no setup") is still valid.
 */
import { supabase } from "@/integrations/supabase/client";
import type { ValidatedSetup } from "./orchestrator";

/** How long a shared scan result stays authoritative. */
export const SHARED_TTL_MS = 60_000;

export interface SharedScanEntry {
  found: boolean;
  setup?: ValidatedSetup;
}

export async function readSharedScan(cacheKey: string): Promise<SharedScanEntry | null> {
  const since = new Date(Date.now() - SHARED_TTL_MS).toISOString();
  const { data, error } = await supabase
    .from("scan_cache")
    .select("found, payload, scanned_at")
    .eq("cache_key", cacheKey)
    .gte("scanned_at", since)
    .maybeSingle();
  if (error || !data) return null;
  return {
    found: Boolean(data.found),
    setup: (data.payload as ValidatedSetup | null) ?? undefined,
  };
}

export async function writeSharedScan(
  cacheKey: string,
  parts: { symbol: string; matrix: string; mode: string },
  entry: SharedScanEntry,
): Promise<void> {
  await supabase.from("scan_cache").upsert(
    {
      cache_key: cacheKey,
      symbol: parts.symbol,
      matrix: parts.matrix,
      mode: parts.mode,
      found: entry.found,
      payload: (entry.setup ?? null) as never,
      scanned_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "cache_key" },
  );
}
