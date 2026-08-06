import { getPythFeedIds } from "./pyth-feeds.functions";

/**
 * Persistent Pyth Hermes WebSocket price stream.
 *
 * Replaces recurring REST polling of `/v2/updates/price/latest` for live quotes:
 * one socket, batched subscriptions for 4,000+ feeds, exponential-backoff
 * reconnection, and a non-blocking ingest loop. Emitted quotes keep the exact
 * shape the engine already consumes: { symbol, price, confidence, ts }.
 */

export interface PythQuote {
  symbol: string;
  price: number;
  confidence: number;
  ts: number;
}

const WS_URL = "wss://hermes.pyth.network/ws";
/** Hermes accepts large id arrays, but batching keeps frames small so the free endpoint doesn't drop us. */
const SUBSCRIBE_BATCH = 100;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;

type Listener = (quotes: PythQuote[]) => void;

interface HermesPriceUpdate {
  type?: string;
  price_feed?: {
    id: string;
    price: { price: string; conf: string; expo: number; publish_time: number };
  };
}

class PythStream {
  private ws: WebSocket | null = null;
  private backoff = BACKOFF_MIN_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  /** feedId -> display symbol */
  private idToSymbol = new Map<string, string>();
  /** feedIds we intend to be subscribed to */
  private wanted = new Set<string>();
  /** feedIds already sent on the current socket */
  private sent = new Set<string>();

  private latest = new Map<string, PythQuote>();
  private pending = new Map<string, PythQuote>();
  private listeners = new Set<Listener>();

  /** Register display symbols; resolves their feed IDs and subscribes on the shared socket. */
  async track(symbols: string[]): Promise<void> {
    if (typeof window === "undefined" || symbols.length === 0) return;
    const unknown = symbols.filter((s) => !this.hasSymbol(s));
    if (unknown.length > 0) {
      try {
        const { map } = await getPythFeedIds({ data: { symbols: unknown } });
        for (const [sym, id] of Object.entries(map)) {
          this.idToSymbol.set(id.toLowerCase(), sym);
          this.wanted.add(id.toLowerCase());
        }
      } catch {
        // Registry hiccup — retried on the next track() call.
      }
    }
    this.connect();
    this.flushSubscriptions();
  }

  private hasSymbol(symbol: string): boolean {
    for (const s of this.idToSymbol.values()) if (s === symbol) return true;
    return false;
  }

  latestFor(symbol: string): PythQuote | undefined {
    return this.latest.get(symbol);
  }

  snapshot(): PythQuote[] {
    return [...this.latest.values()];
  }

  onQuotes(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  stop(): void {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = null;
  }

  private connect(): void {
    if (typeof window === "undefined" || this.closed) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;

    let ws: WebSocket;
    try {
      ws = new WebSocket(WS_URL);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.sent.clear();

    ws.onopen = () => {
      this.backoff = BACKOFF_MIN_MS; // healthy connection -> reset backoff
      this.flushSubscriptions();
    };
    // Ingestion only parses and buffers; downstream work happens on the flush tick.
    ws.onmessage = (ev) => {
      try {
        this.ingest(typeof ev.data === "string" ? ev.data : "");
      } catch {
        /* malformed frame — ignore, never break the loop */
      }
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        /* already closing */
      }
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    const wait = this.backoff;
    this.backoff = Math.min(this.backoff * 2, BACKOFF_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, wait);
  }

  /** Send only the ids not yet subscribed on this socket, in bounded batches. */
  private flushSubscriptions(): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const todo: string[] = [];
    for (const id of this.wanted) if (!this.sent.has(id)) todo.push(id);
    if (todo.length === 0) return;

    for (let i = 0; i < todo.length; i += SUBSCRIBE_BATCH) {
      const batch = todo.slice(i, i + SUBSCRIBE_BATCH);
      // Yield between frames so a 4k-feed subscribe never blocks the event loop.
      setTimeout(() => {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        try {
          this.ws.send(JSON.stringify({ type: "subscribe", ids: batch, verbose: false, binary: false }));
          for (const id of batch) this.sent.add(id);
        } catch {
          /* socket died mid-flush; onclose will reconnect and re-send */
        }
      }, 0);
    }
  }

  private ingest(raw: string): void {
    if (!raw) return;
    const msg = JSON.parse(raw) as HermesPriceUpdate;
    if (msg.type !== "price_update" || !msg.price_feed) return;
    const feed = msg.price_feed;
    const id = (feed.id.startsWith("0x") ? feed.id : `0x${feed.id}`).toLowerCase();
    const symbol = this.idToSymbol.get(id);
    if (!symbol) return;
    const p = feed.price;
    const scale = Math.pow(10, p.expo);
    const quote: PythQuote = {
      symbol,
      price: Number(p.price) * scale,
      confidence: Number(p.conf) * scale,
      ts: p.publish_time * 1000,
    };
    this.latest.set(symbol, quote);
    this.pending.set(symbol, quote);
    this.scheduleFlush();
  }

  /** Coalesce bursts so consumers are never called per-tick. */
  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (this.pending.size === 0) return;
      const batch = [...this.pending.values()];
      this.pending.clear();
      for (const fn of this.listeners) {
        try {
          fn(batch);
        } catch {
          /* a bad consumer must not kill ingestion */
        }
      }
    }, 250);
  }
}

export const pythStream = new PythStream();
