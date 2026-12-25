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

/* ---------------------------------------------------------------------------
 * Persistent multiplexed history client.
 *
 * One shared WebSocket serves every ticks_history request (Deriv correlates
 * responses by req_id), so a scan that touches many synthetic pairs across
 * many timeframes no longer pays a full socket handshake per fetch — which
 * was both slow (10 s open timeout each) and rate-limit prone. Reconnects use
 * exponential backoff (1 s → 60 s, reset on successful open).
 * ------------------------------------------------------------------------- */

interface PendingHistory {
  resolve: (candles: DerivRawCandle[]) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class DerivHistoryClient {
  private ws: SocketLike | null = null;
  private connecting: Promise<SocketLike> | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingHistory>();
  private backoff = 1_000;
  private dropAt = 0;

  private async socket(): Promise<SocketLike> {
    if (this.ws) return this.ws;
    if (!this.connecting) {
      this.connecting = (async () => {
        // Respect the backoff window after a drop before re-opening.
        const wait = this.dropAt + this.backoff - Date.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        const ws = await openDerivSocket();
        ws.addEventListener("message", (ev: any) => this.onMessage(ev));
        ws.addEventListener("close", () => this.onDrop());
        ws.addEventListener("error", () => this.onDrop());
        this.ws = ws;
        this.backoff = 1_000;
        return ws;
      })().catch((e) => {
        this.dropAt = Date.now();
        this.backoff = Math.min(this.backoff * 2, 60_000);
        throw e;
      });
      try {
        return await this.connecting;
      } finally {
        this.connecting = null;
      }
    }
    return this.connecting;
  }

  private onMessage(ev: any) {
    const msg = parse(ev);
    if (!msg || typeof msg.req_id !== "number") return;
    const p = this.pending.get(msg.req_id);
    if (!p) return;
    this.pending.delete(msg.req_id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(String(msg.error?.message ?? "deriv api error")));
    else if (Array.isArray(msg.candles)) p.resolve(msg.candles as DerivRawCandle[]);
    else p.reject(new Error("deriv response missing candles"));
  }

  private onDrop() {
    this.dropAt = Date.now();
    this.backoff = Math.min(this.backoff * 2, 60_000);
    this.ws = null;
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("deriv socket dropped"));
      this.pending.delete(id);
    }
  }

  /** One correlated history request; rejects on timeout / drop / API error. */
  async candles(symbolId: string, granularity: number, count: number, start?: number, end: string | number = "latest"): Promise<DerivRawCandle[]> {
    const ws = await this.socket();
    const reqId = this.nextId++;
    return new Promise<DerivRawCandle[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error("deriv history timeout"));
      }, 15_000);
      this.pending.set(reqId, { resolve, reject, timer });
      try {
        ws.send(
          JSON.stringify({
            ticks_history: symbolId,
            adjust_start_time: 1,
            count,
            end: String(end),
            ...(start != null ? { start } : {}),
            granularity,
            style: "candles",
            req_id: reqId,
          }),
        );
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(e instanceof Error ? e : new Error("deriv send failed"));
      }
    });
  }
}

const historyClient = new DerivHistoryClient();
/** Consecutive persistent-socket failures before we degrade to the legacy one-shot socket. */
let historyFailures = 0;

/**
 * One-shot historical OHLCV fetch through `ticks_history` + `style: "candles"`.
 * Returns [] on any failure — never throws into the engine.
 */
export async function fetchDerivCandles(symbol: string, timeframe: string, limit: number): Promise<DerivCandle[]> {
  const id = derivSymbolId(symbol);
  const granularity = DERIV_GRANULARITY[timeframe];
  if (!id || !granularity) return [];
  const target = Math.min(Math.max(1, Math.floor(limit)), 50_000);
  const pageSize = 5_000;
  const intervalSeconds = granularity;
  const deadline = Date.now() + 90_000;
  const byEpoch = new Map<number, DerivRawCandle>();
  const normalize = (rows: DerivRawCandle[]) =>
    rows.map(normalizeDerivCandle).sort((a, b) => a.ts - b.ts);

  // Deriv supports explicit start/end epoch windows. Request bounded native
  // candle pages backwards instead of silently truncating at 5,000 bars.
  // The shared socket correlates each page by req_id.
  if (historyFailures < 3) {
    try {
      let end: string | number = "latest";
      for (let page = 0; page < Math.ceil(target / pageSize) + 2 && byEpoch.size < target && Date.now() < deadline; page++) {
        const endEpoch = end === "latest" ? Math.floor(Date.now() / 1000) : Number(end);
        const startEpoch = Math.max(0, endEpoch - pageSize * intervalSeconds);
        const rows = await historyClient.candles(id, granularity, pageSize, startEpoch, end);
        historyFailures = 0;
        if (!rows.length) break;
        for (const row of rows) byEpoch.set(Number(row.epoch), row);
        const oldest = Math.min(...rows.map((row) => Number(row.epoch)));
        if (!Number.isFinite(oldest) || oldest <= 0 || oldest >= endEpoch) break;
        end = oldest - 1;
        if (page > 0) await new Promise((resolve) => setTimeout(resolve, 250));
      }
      if (byEpoch.size > 0) {
        if (byEpoch.size < target) console.warn("[deriv] returned partial native candle coverage", {
          symbol, timeframe, requested: target, received: byEpoch.size,
        });
        return normalize([...byEpoch.values()]);
      }
    } catch (e) {
      historyFailures++;
      console.warn("[deriv] multiplexed history failed", symbol, (e as Error).message);
    }
  }

  // Degraded path: dedicated socket per request (legacy one-page fallback).
  // Keep the fallback bounded; it is used only after shared-client failures.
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
          done(normalize(msg.candles as DerivRawCandle[]));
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
          count: Math.min(target, pageSize),
          end: "latest",
          start: Math.max(0, Math.floor(Date.now() / 1000) - Math.min(target, pageSize) * intervalSeconds),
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
