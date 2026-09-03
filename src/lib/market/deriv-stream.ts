/**
 * Persistent Deriv synthetic-indices candle stream (zero-UI data layer).
 *
 * One socket per (symbol, timeframe) subscription, heartbeat pings and
 * exponential-backoff reconnection (1s -> 60s, reset on open). Completely
 * isolated from the Pyth / MEXC / Bitget streams: an outage here can never
 * throw into the engine event loop.
 */

import { DERIV_GRANULARITY, derivSymbolId } from "./deriv-catalog";
import { normalizeDerivCandle, openDerivSocket, type DerivCandle, type DerivRawCandle } from "./deriv";

type Listener = (candle: DerivCandle) => void;

const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;
const HEARTBEAT_MS = 20_000;

class DerivSubscription {
  private ws: Awaited<ReturnType<typeof openDerivSocket>> | null = null;
  private backoff = BACKOFF_MIN_MS;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  readonly listeners = new Set<Listener>();

  constructor(
    private readonly id: string,
    private readonly granularity: number,
  ) {
    void this.connect();
  }

  private emit(c: DerivCandle) {
    for (const l of this.listeners) {
      try {
        l(c);
      } catch (e) {
        console.warn("[deriv-stream] listener failed", (e as Error).message);
      }
    }
  }

  private schedule() {
    if (this.closed) return;
    const wait = this.backoff;
    this.backoff = Math.min(this.backoff * 2, BACKOFF_MAX_MS);
    this.retry = setTimeout(() => void this.connect(), wait);
  }

  private async connect() {
    if (this.closed) return;
    try {
      const ws = await openDerivSocket();
      this.ws = ws;
      this.backoff = BACKOFF_MIN_MS;

      ws.addEventListener("message", (ev: any) => {
        try {
          const msg = JSON.parse(typeof ev?.data === "string" ? ev.data : String(ev?.data ?? ""));
          if (msg?.error) {
            console.warn("[deriv-stream] api error", msg.error?.message);
            return;
          }
          if (Array.isArray(msg?.candles)) {
            for (const c of msg.candles as DerivRawCandle[]) this.emit(normalizeDerivCandle(c));
          } else if (msg?.ohlc) {
            const o = msg.ohlc;
            this.emit(
              normalizeDerivCandle({ epoch: Number(o.open_time ?? o.epoch), open: o.open, high: o.high, low: o.low, close: o.close }),
            );
          }
        } catch (e) {
          console.warn("[deriv-stream] parse failed", (e as Error).message);
        }
      });
      ws.addEventListener("close", () => this.onDrop());
      ws.addEventListener("error", () => this.onDrop());

      ws.send(
        JSON.stringify({
          ticks_history: this.id,
          adjust_start_time: 1,
          count: 500,
          end: "latest",
          granularity: this.granularity,
          style: "candles",
          subscribe: 1,
        }),
      );

      this.heartbeat = setInterval(() => {
        try {
          this.ws?.send(JSON.stringify({ ping: 1 }));
        } catch {
          /* ignore */
        }
      }, HEARTBEAT_MS);
    } catch (e) {
      console.warn("[deriv-stream] connect failed", (e as Error).message);
      this.schedule();
    }
  }

  private onDrop() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.ws = null;
    this.schedule();
  }

  destroy() {
    this.closed = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.retry) clearTimeout(this.retry);
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
  }
}

const subs = new Map<string, DerivSubscription>();

/**
 * Subscribe to live normalized candles for a synthetic index.
 * Returns an unsubscribe function; a no-op when the symbol isn't a Deriv asset.
 */
export function subscribeDerivCandles(symbol: string, timeframe: string, onCandle: Listener): () => void {
  const id = derivSymbolId(symbol);
  const granularity = DERIV_GRANULARITY[timeframe];
  if (!id || !granularity) return () => {};

  const key = `${id}:${granularity}`;
  let sub = subs.get(key);
  if (!sub) {
    sub = new DerivSubscription(id, granularity);
    subs.set(key, sub);
  }
  sub.listeners.add(onCandle);

  return () => {
    const s = subs.get(key);
    if (!s) return;
    s.listeners.delete(onCandle);
    if (s.listeners.size === 0) {
      s.destroy();
      subs.delete(key);
    }
  };
}
