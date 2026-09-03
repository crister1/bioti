/**
 * Deriv / Binary.com data adapter (zero-UI data layer).
 *
 * Fully isolated from the Pyth / MEXC / Bitget adapters: it owns its own
 * socket, its own parsing and its own error handling. Every failure is
 * swallowed and logged so the main engine loop and the other providers are
 * never affected.
 */

import type { Candle } from "@/lib/smc/types";
import { DERIV_GRANULARITY, DERIV_WS_URL, derivSymbolId } from "./deriv-catalog";

/** Raw Deriv candle payload. */
export interface DerivRawCandle {
  epoch: number;
  open: number | string;
  high: number | string;
  low: number | string;
  close: number | string;
}

export interface DerivCandle extends Candle {
  source: "deriv";
}

/**
 * Normalization mapper: Deriv `{epoch, open, high, low, close}` -> engine OHLCV.
 * Synthetic indices carry no transaction volume, so volume defaults to 0
 * (or the tick count when Deriv supplies one).
 */
export function normalizeDerivCandle(c: DerivRawCandle & { tick_count?: number }): DerivCandle {
  return {
    ts: Number(c.epoch) * 1000,
    open: Number(c.open),
    high: Number(c.high),
    low: Number(c.low),
    close: Number(c.close),
    volume: Number(c.tick_count ?? 0),
    source: "deriv",
  };
}

type SocketLike = {
  send(data: string): void;
  close(): void;
  addEventListener(type: string, cb: (ev: any) => void): void;
};

/** Open a Deriv socket in whichever runtime we're in (browser / node / worker). */
export async function openDerivSocket(): Promise<SocketLike> {
  const WS = (globalThis as any).WebSocket;
  if (typeof WS === "function") {
    const ws = new WS(DERIV_WS_URL) as SocketLike;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Deriv WS open timeout")), 10_000);
      ws.addEventListener("open", () => {
        clearTimeout(t);
        resolve();
      });
      ws.addEventListener("error", () => {
        clearTimeout(t);
        reject(new Error("Deriv WS error"));
      });
    });
    return ws;
  }
  // Edge runtime (Cloudflare workerd): upgrade through fetch.
  const res = await fetch(DERIV_WS_URL.replace("wss://", "https://"), { headers: { Upgrade: "websocket" } });
  const ws = (res as unknown as { webSocket?: any }).webSocket;
  if (!ws) throw new Error("Deriv WS upgrade unavailable");
  ws.accept();
  return ws as SocketLike;
}

function parse(ev: any): any {
  try {
    return JSON.parse(typeof ev?.data === "string" ? ev.data : String(ev?.data ?? ""));
  } catch {
    return null;
  }
}

/**
 * One-shot historical OHLCV fetch through `ticks_history` + `style: "candles"`.
 * Returns [] on any failure — never throws into the engine.
 */
export async function fetchDerivCandles(symbol: string, timeframe: string, limit: number): Promise<DerivCandle[]> {
  const id = derivSymbolId(symbol);
  const granularity = DERIV_GRANULARITY[timeframe];
  if (!id || !granularity) return [];

  let ws: SocketLike | null = null;
  try {
    ws = await openDerivSocket();
    const socket = ws;
    const out = await new Promise<DerivCandle[]>((resolve) => {
      const done = (v: DerivCandle[]) => resolve(v);
      const timer = setTimeout(() => done([]), 15_000);
      socket.addEventListener("message", (ev: any) => {
        const msg = parse(ev);
        if (!msg) return;
        if (msg.error) {
          clearTimeout(timer);
          console.warn("[deriv] api error", msg.error?.message);
          done([]);
          return;
        }
        if (Array.isArray(msg.candles)) {
          clearTimeout(timer);
          done((msg.candles as DerivRawCandle[]).map(normalizeDerivCandle).sort((a, b) => a.ts - b.ts));
        }
      });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        done([]);
      });
      socket.addEventListener("close", () => {
        clearTimeout(timer);
        done([]);
      });
      socket.send(
        JSON.stringify({
          ticks_history: id,
          adjust_start_time: 1,
          count: Math.min(Math.max(limit, 1), 5000),
          end: "latest",
          granularity,
          style: "candles",
        }),
      );
    });
    return out;
  } catch (e) {
    console.warn("[deriv] history failed", symbol, (e as Error).message);
    return [];
  } finally {
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
  }
}
