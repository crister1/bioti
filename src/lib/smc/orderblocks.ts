import type { Candle } from "./types";
import { findSwings } from "./liquidity";

export type OBType = "BULLISH" | "BEARISH";
export type OBStatus = "ACTIVE" | "MITIGATED" | "INVALID";

export interface OrderBlockZone {
  type: OBType;
  /** Upper boundary = High of candle i. */
  upper: number;
  /** Lower boundary = Low of candle i. */
  lower: number;
  /** 50% midpoint of candle i's BODY (mean threshold). */
  mean: number;
  index: number;
  ts: number;
  status: OBStatus;
}

/** Rolling Wilder-free ATR series (simple mean of true range over `period`). */
function atrSeries(candles: Candle[], period = 14): number[] {
  const out: number[] = new Array(candles.length).fill(0);
  const trs: number[] = [0];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  let sum = 0;
  for (let i = 1; i < candles.length; i++) {
    sum += trs[i];
    if (i > period) sum -= trs[i - period];
    out[i] = i >= period ? sum / period : 0;
  }
  return out;
}

/**
 * High-probability Order Block engine.
 *
 * BULLISH (candle i is bearish, followed by bullish displacement):
 *  R1 sweep        low[i]  < low[i-1]
 *  R2 displacement body(i+1) bullish and |close-open| > 1.5 * ATR14
 *  R3 imbalance    low[i+2] > high[i]
 *  R4 BOS          a close after i above the highest swing high of the prior 20 periods
 *  R5 unmitigated  no later candle low has touched high[i]
 *  R6 invalidation any later close below the 50% midpoint of candle i's body
 *
 * BEARISH is the exact mirror.
 */
export function detectOrderBlocks(candles: Candle[], period = 14): OrderBlockZone[] {
  const zones: OrderBlockZone[] = [];
  if (candles.length < period + 6) return zones;
  const atrs = atrSeries(candles, period);
  const { highs, lows } = findSwings(candles);

  for (let i = Math.max(1, period); i < candles.length - 2; i++) {
    const c = candles[i];
    const prev = candles[i - 1];
    const next = candles[i + 1];
    const next2 = candles[i + 2];
    const a = atrs[i];
    if (!a) continue;

    const bodyMid = (c.open + c.close) / 2;
    const swingWindowStart = Math.max(0, i - 20);
    const priorSwingHighs = highs.filter((h) => h >= swingWindowStart && h < i).map((h) => candles[h].high);
    const priorSwingLows = lows.filter((l) => l >= swingWindowStart && l < i).map((l) => candles[l].low);

    // ---------------- BULLISH ----------------
    const bullish =
      c.close < c.open && // candle i bearish
      c.low < prev.low && // R1 sweep of sell-side liquidity
      next.close > next.open &&
      Math.abs(next.close - next.open) > 1.5 * a && // R2 displacement
      next2.low > c.high; // R3 imbalance

    if (bullish) {
      const bosLevel = priorSwingHighs.length ? Math.max(...priorSwingHighs) : Math.max(...candles.slice(swingWindowStart, i).map((x) => x.high));
      let bosIdx = -1;
      for (let j = i + 1; j < candles.length; j++) {
        if (candles[j].close > bosLevel) { bosIdx = j; break; }
      }
      if (bosIdx !== -1) {
        let status: OBStatus = "ACTIVE";
        for (let j = i + 1; j < candles.length; j++) {
          if (candles[j].close < bodyMid) { status = "INVALID"; break; } // R6
          if (candles[j].low <= c.high) status = "MITIGATED"; // R5
        }
        zones.push({ type: "BULLISH", upper: c.high, lower: c.low, mean: bodyMid, index: i, ts: c.ts, status });
        continue;
      }
    }

    // ---------------- BEARISH ----------------
    const bearish =
      c.close > c.open && // candle i bullish
      c.high > prev.high && // R1 sweep of buy-side liquidity
      next.close < next.open &&
      Math.abs(next.open - next.close) > 1.5 * a && // R2 displacement
      next2.high < c.low; // R3 imbalance

    if (bearish) {
      const bosLevel = priorSwingLows.length ? Math.min(...priorSwingLows) : Math.min(...candles.slice(swingWindowStart, i).map((x) => x.low));
      let bosIdx = -1;
      for (let j = i + 1; j < candles.length; j++) {
        if (candles[j].close < bosLevel) { bosIdx = j; break; }
      }
      if (bosIdx === -1) continue;
      let status: OBStatus = "ACTIVE";
      for (let j = i + 1; j < candles.length; j++) {
        if (candles[j].close > bodyMid) { status = "INVALID"; break; } // R6
        if (candles[j].high >= c.low) status = "MITIGATED"; // R5
      }
      zones.push({ type: "BEARISH", upper: c.high, lower: c.low, mean: bodyMid, index: i, ts: c.ts, status });
    }
  }

  return zones;
}

/** Zones still tradable (unmitigated / mitigated but never closed past the mean threshold). */
export function activeOrderBlocks(candles: Candle[], type?: OBType): OrderBlockZone[] {
  return detectOrderBlocks(candles).filter((z) => z.status !== "INVALID" && (!type || z.type === type));
}
