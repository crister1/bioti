/**
 * Server-side Active Execution scanner.
 *
 * Called every minute by a scheduled database job, so scanning continues while the user is
 * offline. Each run advances a per-user cursor through that user's pair list (favourites, or
 * the whole Bióti universe when auto-favourites is on) and persists validated setups.
 * The Bióti engine itself is consumed as-is and never modified here.
 */
import { createFileRoute } from "@tanstack/react-router";
import { getOhlcv } from "@/lib/market/ohlcv.functions";
import { getSymbolUniverse } from "@/lib/market/symbols.functions";
import { scanUniverse, type OhlcvFetcher, type ValidatedSetup } from "@/lib/scanner/orchestrator";
import type { MarketSymbol } from "@/lib/market/symbol-types";
import type { Mode } from "@/lib/smc";

/** Bounded work per run so a single invocation always finishes inside the request window. */
const PAIRS_PER_USER = 8;
const MAX_USERS_PER_RUN = 5;

interface SettingsRow {
  user_id: string;
  mode: string;
  volume_multiplier: number;
  auto_favorites?: boolean;
}

export const Route = createFileRoute("/api/public/scan")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        const provided = request.headers.get("x-scan-key") ?? "";
        const { data: keyRow } = await supabaseAdmin.from("scan_cron_key").select("key").eq("id", 1).maybeSingle();
        const expected = (keyRow as { key?: string } | null)?.key ?? "";
        if (!expected || provided !== expected) return new Response("Unauthorized", { status: 401 });

        const { data: settings } = await supabaseAdmin
          .from("user_settings")
          .select("user_id, mode, volume_multiplier, auto_favorites");

        const byUser = new Map<string, SettingsRow>();
        for (const r of (settings ?? []) as unknown as SettingsRow[]) byUser.set(r.user_id, r);

        // Users who favourited pairs but never saved settings still get scanned, on defaults.
        const { data: favUsers } = await supabaseAdmin.from("watchlist_assets").select("user_id").eq("favorite", true);
        for (const f of (favUsers ?? []) as Array<{ user_id: string }>) {
          if (!byUser.has(f.user_id)) byUser.set(f.user_id, { user_id: f.user_id, mode: "strict", volume_multiplier: 1 });
        }

        const rows = [...byUser.values()].slice(0, MAX_USERS_PER_RUN);
        if (rows.length === 0) return Response.json({ ok: true, users: 0 });

        const fetchOhlcv = getOhlcv as unknown as OhlcvFetcher;
        let universe: MarketSymbol[] | null = null;
        let scanned = 0;
        let emitted = 0;

        for (const s of rows) {
          try {
            let pairs: MarketSymbol[] = [];
            if (s.auto_favorites) {
              if (!universe) {
                const u = (await (getSymbolUniverse as unknown as () => Promise<{ items: MarketSymbol[] }>)());
                universe = u.items;
              }
              pairs = universe;
            } else {
              const { data: favs } = await supabaseAdmin
                .from("watchlist_assets")
                .select("symbol, asset_type, list_name")
                .eq("user_id", s.user_id)
                .eq("favorite", true)
                .order("created_at", { ascending: true });
              pairs = (favs ?? []).map((f) => ({
                symbol: f.symbol as string,
                type: f.asset_type as MarketSymbol["type"],
                venue: (f.list_name as string) || "auto",
              }));
            }
            if (pairs.length === 0) continue;

            const { data: st } = await supabaseAdmin.from("scan_state").select("cursor").eq("user_id", s.user_id).maybeSingle();
            const start = ((st as { cursor?: number } | null)?.cursor ?? 0) % pairs.length;
            const slice: MarketSymbol[] = [];
            for (let i = 0; i < Math.min(PAIRS_PER_USER, pairs.length); i++) slice.push(pairs[(start + i) % pairs.length]);

            const mode = (s.mode === "frequency" ? "frequency" : "strict") as Mode;
            for await (const ev of scanUniverse({
              pairs: slice,
              mode,
              volumeMultiplier: Number(s.volume_multiplier) || 1,
              fetchOhlcv,
              concurrency: 6,
            })) {
              if (ev.type !== "setup") continue;
              const setup: ValidatedSetup = ev.setup;
              emitted++;
              await supabaseAdmin.from("active_setups").upsert(
                {
                  user_id: s.user_id,
                  setup_key: setup.setupKey,
                  symbol: setup.symbol,
                  asset_type: setup.assetType,
                  pyth_symbol: setup.pythSymbol ?? null,
                  matrix: setup.matrix,
                  ltf: setup.ltf,
                  mode: setup.mode,
                  direction: setup.direction,
                  score: setup.score,
                  win_rate: setup.winRate,
                  entry: setup.entry,
                  stop_loss: setup.stopLoss,
                  tp1: setup.tp1,
                  tp2: setup.tp2,
                  rr: setup.rr,
                  updated_at: new Date().toISOString(),
                },
                { onConflict: "user_id,setup_key" },
              );
            }

            scanned += slice.length;
            await supabaseAdmin
              .from("scan_state")
              .upsert({ user_id: s.user_id, cursor: start + slice.length, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
          } catch (e) {
            console.error("[scan-cron] user", s.user_id, e);
          }
        }

        return Response.json({ ok: true, users: rows.length, scanned, emitted });
      },
    },
  },
});
