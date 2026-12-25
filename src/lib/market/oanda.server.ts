/** OANDA v20 Practice REST adapter (server-only). Mid-price ("M") candles -> engine Candle shape. */
import type { Candle } from "@/lib/smc/types";

const REST = "https://api-fxpractice.oanda.com/v3";
type TF = "M1" | "M5" | "M15" | "M30" | "1H" | "4H" | "1D";
const GRAN: Record<TF, string> = { M1: "M1", M5: "M5", M15: "M15", M30: "M30", "1H": "H1", "4H": "H4", "1D": "D" };
const TF_MS: Record<TF, number> = { M1: 60_000, M5: 300_000, M15: 900_000, M30: 1_800_000, "1H": 3_600_000, "4H": 14_400_000, "1D": 86_400_000 };

function token(): string {
  const t = process.env["OANDA_API_TOKEN"];
  if (!t) throw new Error("OANDA_API_TOKEN not configured");
  return t;
}

async function oandaGet<T>(path: string): Promise<T> {
  const res = await fetch(`${REST}${path}`, {
    headers: { Authorization: `Bearer ${token()}`, "Accept-Datetime-Format": "RFC3339" },
  });
  if (!res.ok) throw new Error(`OANDA ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

interface OCandle { time: string; volume: number; complete: boolean; mid?: { o: string; h: string; l: string; c: string } }

export async function fetchOandaCandles(instrument: string, tf: TF, limit: number): Promise<Candle[]> {
  const target = Math.max(1, Math.min(50_000, Math.floor(limit)));
  const pageSize = 5_000;
  const byTs = new Map<number, Candle>();
  const deadline = Date.now() + 120_000;
  let from = Date.now() - TF_MS[tf] * target;
  let page = 0;

  // OANDA caps each candle response at 5,000 rows. Page forward from the
  // requested 30-day start so LTF history is not silently truncated.
  while (byTs.size < target && Date.now() < deadline) {
    const count = Math.min(pageSize, target - byTs.size);
    const query = new URLSearchParams({
      price: "M",
      granularity: GRAN[tf],
      from: new Date(from).toISOString(),
      count: String(count),
      includeFirst: page === 0 ? "true" : "false",
    });
    let j: { candles?: OCandle[] };
    try {
      j = await oandaGet<{ candles?: OCandle[] }>(
        `/instruments/${encodeURIComponent(instrument)}/candles?${query.toString()}`,
      );
    } catch (error) {
      if (byTs.size > 0) break;
      throw error;
    }
    const rows = j.candles ?? [];
    if (!rows.length) break;
    let newest = from;
    for (const c of rows) {
      if (!c.mid) continue;
      const candle: Candle = {
        ts: Date.parse(c.time),
        open: Number(c.mid.o),
        high: Number(c.mid.h),
        low: Number(c.mid.l),
        close: Number(c.mid.c),
        volume: Number(c.volume) || 0,
      };
      if (Number.isFinite(candle.ts) && Number.isFinite(candle.close)) {
        byTs.set(candle.ts, candle);
        newest = Math.max(newest, candle.ts);
      }
    }
    if (newest <= from || rows.length < count) break;
    from = newest;
    page++;
  }

  if (byTs.size < target) {
    console.warn("[ohlcv] OANDA returned partial native candle coverage", {
      instrument, timeframe: tf, requested: target, received: byTs.size,
    });
  }
  return [...byTs.values()].sort((a, b) => a.ts - b.ts).slice(-target);
}

/** Live midpoints from the pricing endpoint: (best bid + best ask) / 2. */
export async function fetchOandaMidPrices(instruments: string[]): Promise<Array<{ instrument: string; price: number; ts: number }>> {
  const acct = process.env["OANDA_ACCOUNT_ID"];
  if (!acct || instruments.length === 0) return [];
  const j = await oandaGet<{ prices?: Array<{ instrument: string; time: string; bids?: { price: string }[]; asks?: { price: string }[] }> }>(
    `/accounts/${encodeURIComponent(acct)}/pricing?instruments=${instruments.map(encodeURIComponent).join(",")}`,
  );
  return (j.prices ?? []).flatMap((p) => {
    const b = Number(p.bids?.[0]?.price), a = Number(p.asks?.[0]?.price);
    return Number.isFinite(b) && Number.isFinite(a) ? [{ instrument: p.instrument, price: (a + b) / 2, ts: Date.parse(p.time) }] : [];
  });
}
