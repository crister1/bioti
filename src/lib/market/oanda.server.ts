/** OANDA v20 Practice REST adapter (server-only). Mid-price ("M") candles -> engine Candle shape. */
import type { Candle } from "@/lib/smc/types";

const REST = "https://api-fxpractice.oanda.com/v3";
type TF = "M1" | "M5" | "M15" | "M30" | "1H" | "4H" | "1D";
const GRAN: Record<TF, string> = { M1: "M1", M5: "M5", M15: "M15", M30: "M30", "1H": "H1", "4H": "H4", "1D": "D" };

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
  const target=Math.max(1,Math.floor(limit)),byTs=new Map<number,Candle>();
  let to:string|undefined,previousOldest=Infinity;
  while(byTs.size<target){
    const params=new URLSearchParams({price:"M",granularity:GRAN[tf],count:String(Math.min(5000,target-byTs.size))});
    if(to)params.set("to",to);
    const j=await oandaGet<{candles?:OCandle[]}>(`/instruments/${encodeURIComponent(instrument)}/candles?${params}`);
    const rows=j.candles??[];if(!rows.length)break;
    for(const c of rows){if(!c.mid)continue;const candle={ts:Date.parse(c.time),open:Number(c.mid.o),high:Number(c.mid.h),low:Number(c.mid.l),close:Number(c.mid.c),volume:Number(c.volume)||0};if(Number.isFinite(candle.ts)&&Number.isFinite(candle.close))byTs.set(candle.ts,candle as Candle);}
    const oldest=Math.min(...rows.map(c=>Date.parse(c.time)));
    if(!Number.isFinite(oldest)||oldest>=previousOldest)break;
    previousOldest=oldest;to=new Date(oldest-1).toISOString();
    if(rows.length<Math.min(5000,target-byTs.size+rows.length))break;
  }
  return [...byTs.values()].sort((a,b)=>a.ts-b.ts).slice(-target);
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
