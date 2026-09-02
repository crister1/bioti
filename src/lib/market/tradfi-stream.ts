/**
 * Unified persistent WebSocket kline stream manager for the TradFi providers:
 * Bybit (linear perps), Bitget (USDT-M futures), WEEX (tokenized perps) and
 * XBTFX (institutional hybrid feed).
 *
 * Zero-UI data-layer module. It normalises every provider payload into the
 * engine's native tuple/record shape and pipes it into the Bióti ingestion
 * adapter (see `onCandle`). Crypto pairs are filtered out by design.
 *
 * Reliability: heartbeat ping/pong per provider protocol + exponential-backoff
 * auto-reconnect (1s → 60s, reset on open). Failures are contained per
 * provider socket, never thrown into the app.
 */

import type { Candle } from "@/lib/smc/types";
import {
  buildNativeIndex,
  isCryptoSymbol,
  nativeSymbols,
  type StreamCategory,
  type StreamProvider,
  type TradfiAsset,
} from "./tradfi-catalog";

export interface NormalizedCandle {
  provider: StreamProvider;
  category: StreamCategory;
  /** Display symbol, e.g. "EUR/USD". */
  symbol: string;
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** `[provider, category, symbol, timestamp, open, high, low, close, volume]` */
export type CandleTuple = [StreamProvider, StreamCategory, string, number, number, number, number, number, number];

export function toTuple(c: NormalizedCandle): CandleTuple {
  return [c.provider, c.category, c.symbol, c.ts, c.open, c.high, c.low, c.close, c.volume];
}

export function toEngineCandle(c: NormalizedCandle): Candle {
  return { ts: c.ts, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume };
}

type Interval = "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d";

const PROVIDER_INTERVAL: Record<StreamProvider, Record<Interval, string>> = {
  bybit: { "1m": "1", "5m": "5", "15m": "15", "30m": "30", "1h": "60", "4h": "240", "1d": "D" },
  bitget: { "1m": "candle1m", "5m": "candle5m", "15m": "candle15m", "30m": "candle30m", "1h": "candle1H", "4h": "candle4H", "1d": "candle1D" },
  weex: { "1m": "candle1m", "5m": "candle5m", "15m": "candle15m", "30m": "candle30m", "1h": "candle1H", "4h": "candle4H", "1d": "candle1D" },
  xbtfx: { "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m", "1h": "1h", "4h": "4h", "1d": "1d" },
};

const ENDPOINT: Record<StreamProvider, string> = {
  bybit: "wss://stream.bybit.com/v5/public/linear",
  bitget: "wss://ws.bitget.com/v2/ws/public",
  weex: "wss://ws-api.weex.com/openapi/ws",
  xbtfx: "wss://api.xbtfx.io/ws",
};

const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;
const HEARTBEAT_MS = 20_000;

type Listener = (candles: NormalizedCandle[]) => void;

const num = (v: unknown) => Number(v ?? 0);

class ProviderSocket {
  private ws: WebSocket | null = null;
  private backoff = BACKOFF_MIN_MS;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private index: Map<string, TradfiAsset>;

  constructor(
    private provider: StreamProvider,
    private interval: Interval,
    private emit: (c: NormalizedCandle) => void,
  ) {
    this.index = buildNativeIndex(provider);
  }

  start(): void {
    if (typeof window === "undefined" || this.ws || this.closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(ENDPOINT[this.provider]);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.backoff = BACKOFF_MIN_MS;
      this.subscribe();
      this.startHeartbeat();
    };
    ws.onmessage = (ev) => {
      try {
        this.handle(ev.data as string);
      } catch {
        /* malformed frame — ignore, stream continues */
      }
    };
    ws.onerror = () => ws.close();
    ws.onclose = () => {
      this.ws = null;
      this.stopHeartbeat();
      this.scheduleReconnect();
    };
  }

  stop(): void {
    this.closed = true;
    this.stopHeartbeat();
    this.timers.forEach(clearTimeout);
    this.timers = [];
    this.ws?.close();
    this.ws = null;
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    const wait = this.backoff;
    this.backoff = Math.min(this.backoff * 2, BACKOFF_MAX_MS);
    this.timers.push(setTimeout(() => this.start(), wait));
  }

  private send(payload: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(typeof payload === "string" ? payload : JSON.stringify(payload));
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeat = setInterval(() => {
      if (this.provider === "bybit") this.send({ op: "ping" });
      else if (this.provider === "xbtfx") this.send({ op: "ping", ts: Date.now() });
      else this.send("ping");
    }, HEARTBEAT_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  private subscribe(): void {
    const symbols = nativeSymbols(this.provider).filter((s) => !isCryptoSymbol(s));
    if (symbols.length === 0) return;
    const iv = PROVIDER_INTERVAL[this.provider][this.interval];
    const CHUNK = 50;

    for (let i = 0; i < symbols.length; i += CHUNK) {
      const batch = symbols.slice(i, i + CHUNK);
      if (this.provider === "bybit") {
        this.send({ op: "subscribe", args: batch.map((s) => `kline.${iv}.${s}`) });
      } else if (this.provider === "bitget" || this.provider === "weex") {
        this.send({
          op: "subscribe",
          args: batch.map((s) => ({ instType: "USDT-FUTURES", channel: iv, instId: s })),
        });
      } else {
        this.send({ op: "subscribe", channel: "kline", interval: iv, symbols: batch });
      }
    }
  }

  private push(nativeSymbol: string, ts: number, o: number, h: number, l: number, c: number, v: number): void {
    if (isCryptoSymbol(nativeSymbol)) return;
    const asset = this.index.get(nativeSymbol.toUpperCase());
    if (!asset) return;
    if (!Number.isFinite(ts) || !Number.isFinite(c)) return;
    this.emit({
      provider: this.provider,
      category: asset.category,
      symbol: asset.display,
      ts,
      open: o,
      high: h,
      low: l,
      close: c,
      volume: v,
    });
  }

  private handle(raw: string): void {
    if (raw === "pong" || raw === "ping") {
      if (raw === "ping") this.send("pong");
      return;
    }
    const msg = JSON.parse(raw) as Record<string, unknown>;

    // Bybit: { topic: "kline.5.EURUSDT", data: [{ start, open, high, low, close, volume }] }
    if (this.provider === "bybit") {
      const topic = String(msg.topic ?? "");
      if (!topic.startsWith("kline.")) return;
      const sym = topic.split(".")[2] ?? "";
      for (const k of (msg.data as Array<Record<string, unknown>>) ?? []) {
        this.push(sym, num(k.start), num(k.open), num(k.high), num(k.low), num(k.close), num(k.volume));
      }
      return;
    }

    // Bitget / WEEX: { arg: { instId }, data: [[ts, o, h, l, c, baseVol, ...]] }
    if (this.provider === "bitget" || this.provider === "weex") {
      const arg = msg.arg as { instId?: string } | undefined;
      const sym = arg?.instId;
      if (!sym || !Array.isArray(msg.data)) return;
      for (const row of msg.data as unknown[][]) {
        this.push(sym, num(row[0]), num(row[1]), num(row[2]), num(row[3]), num(row[4]), num(row[5]));
      }
      return;
    }

    // XBTFX: { channel: "kline", symbol, data: { t, o, h, l, c, v } | [...] }
    if (msg.channel !== "kline") return;
    const rows = Array.isArray(msg.data) ? (msg.data as Array<Record<string, unknown>>) : [msg.data as Record<string, unknown>];
    for (const k of rows) {
      if (!k) continue;
      const sym = String(msg.symbol ?? k.s ?? k.symbol ?? "");
      this.push(sym, num(k.t ?? k.ts ?? k.time), num(k.o ?? k.open), num(k.h ?? k.high), num(k.l ?? k.low), num(k.c ?? k.close), num(k.v ?? k.volume));
    }
  }
}

class TradfiStreamManager {
  private sockets = new Map<string, ProviderSocket>();
  private listeners = new Set<Listener>();
  private latest = new Map<string, NormalizedCandle>();
  private pending: NormalizedCandle[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  /** Open (idempotently) the provider sockets for a given interval. */
  start(providers: StreamProvider[] = ["bybit", "bitget", "weex", "xbtfx"], interval: Interval = "1m"): void {
    if (typeof window === "undefined") return;
    for (const p of providers) {
      const key = `${p}:${interval}`;
      if (this.sockets.has(key)) continue;
      const s = new ProviderSocket(p, interval, (c) => this.ingest(c));
      this.sockets.set(key, s);
      s.start();
    }
  }

  stop(): void {
    for (const s of this.sockets.values()) s.stop();
    this.sockets.clear();
  }

  /** Latest normalized candle for a display symbol (optionally provider-scoped). */
  latestFor(symbol: string, provider?: StreamProvider): NormalizedCandle | undefined {
    if (provider) return this.latest.get(`${provider}:${symbol}`);
    for (const [k, v] of this.latest) if (k.endsWith(`:${symbol}`)) return v;
    return undefined;
  }

  snapshot(): NormalizedCandle[] {
    return [...this.latest.values()];
  }

  /** Bióti ingestion hook — receives coalesced normalized candles. */
  onCandle(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private ingest(c: NormalizedCandle): void {
    this.latest.set(`${c.provider}:${c.symbol}`, c);
    this.pending.push(c);
    // Non-blocking dispatch: network loop never waits on consumers.
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      const batch = this.pending;
      this.pending = [];
      for (const fn of this.listeners) {
        try {
          fn(batch);
        } catch {
          /* consumer error must not kill the pipe */
        }
      }
    }, 100);
  }
}

export const tradfiStream = new TradfiStreamManager();
