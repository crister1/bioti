import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { findSwings } from "./liquidity";
import {
  pipSize,
  validateProtectedLevels,
  type ProtectedLevels,
  type StructuralLevel,
} from "./institutional";

const REJECT_BARS = 3;

/** Deliberately straightforward copy of the pre-optimization algorithm for differential tests. */
function referenceValidateProtectedLevels(candles: Candle[]): ProtectedLevels {
  const out: ProtectedLevels = { engineered: [] };
  if (candles.length < 10) return out;
  const { highs, lows } = findSwings(candles);
  const tol = 0.1 * pipSize(candles[candles.length - 1].close);

  const evalSide = (side: "LOW" | "HIGH") => {
    const pivots = side === "LOW" ? lows : highs;
    const opp = side === "LOW" ? highs : lows;
    const ext = (c: Candle) => (side === "LOW" ? c.low : c.high);
    const beyond = (a: number, b: number) => (side === "LOW" ? b - a >= tol : a - b >= tol);
    const protectedC: StructuralLevel[] = [];
    const bosOrigins: StructuralLevel[] = [];

    for (const pi of pivots) {
      const tip = ext(candles[pi]);
      let swept = false;
      for (const qi of pivots) {
        if (qi >= pi) break;
        const pool = ext(candles[qi]);
        if (!beyond(tip, pool)) continue;
        let priorExtreme = side === "LOW" ? Infinity : -Infinity;
        for (let j = qi + 1; j < pi; j++) {
          priorExtreme = side === "LOW"
            ? Math.min(priorExtreme, ext(candles[j]))
            : Math.max(priorExtreme, ext(candles[j]));
        }
        if (beyond(priorExtreme, pool)) continue;
        for (let k = pi; k < Math.min(candles.length, pi + 1 + REJECT_BARS); k++) {
          const close = candles[k].close;
          if (side === "LOW" ? close > pool : close < pool) {
            swept = true;
            break;
          }
        }
        if (swept) break;
      }

      let oi = -1;
      for (const index of opp) if (index < pi) oi = index;
      let bos = false;
      if (oi >= 0) {
        const level = side === "LOW" ? candles[oi].high : candles[oi].low;
        for (let j = pi + 1; j < candles.length; j++) {
          if (beyond(ext(candles[j]), tip)) break;
          if (side === "LOW" ? candles[j].close > level : candles[j].close < level) {
            bos = true;
            break;
          }
        }
      }

      const protectedLevel = swept && bos;
      const level: StructuralLevel = {
        price: tip,
        index: pi,
        ts: candles[pi].ts,
        side,
        tag: protectedLevel
          ? (side === "LOW" ? "PROTECTED_LOW" : "PROTECTED_HIGH")
          : "ENGINEERED_LIQUIDITY",
        idmTarget: !protectedLevel,
      };
      if (protectedLevel) protectedC.push(level);
      else out.engineered.push(level);
      if (bos) bosOrigins.push(level);
    }

    const closedThrough = (from: number, price: number) => {
      for (let i = from; i < candles.length; i++) {
        if (side === "LOW" ? candles[i].close < price : candles[i].close > price) return true;
      }
      return false;
    };
    for (let i = protectedC.length - 1; i >= 0; i--) {
      if (!closedThrough(protectedC[i].index + 1, protectedC[i].price)) return protectedC[i];
    }
    const intact = bosOrigins.filter((level) => !closedThrough(level.index + 1, level.price));
    if (!intact.length) return undefined;
    const anchor = intact.reduce((a, b) =>
      side === "LOW" ? (b.price < a.price ? b : a) : (b.price > a.price ? b : a),
    );
    out.engineered = out.engineered.filter((level) => level !== anchor);
    return {
      ...anchor,
      tag: side === "LOW" ? "PROTECTED_LOW" : "PROTECTED_HIGH",
      idmTarget: false,
    } as StructuralLevel;
  };

  out.protectedLow = evalSide("LOW");
  out.protectedHigh = evalSide("HIGH");
  return out;
}

function seededCandles(seed: number, count: number): Candle[] {
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
  let price = 60_000;
  return Array.from({ length: count }, (_, i) => {
    const open = price;
    const close = Math.round((open + (random() - 0.5) * 60) * 10) / 10;
    const high = Math.round((Math.max(open, close) + random() * 30) * 10) / 10;
    const low = Math.round((Math.min(open, close) - random() * 30) * 10) / 10;
    price = close;
    return {
      ts: 1_700_000_000_000 + i * 300_000,
      open,
      high,
      low,
      close,
      volume: 100 + random() * 50,
    };
  });
}

describe("Protected-level active-pool optimization parity", () => {
  it("matches the previous nested-pool implementation for every growing candle prefix", () => {
    for (let seed = 1; seed <= 24; seed++) {
      const candles = seededCandles(seed, 70 + (seed % 31));
      for (let length = 10; length <= candles.length; length++) {
        const prefix = candles.slice(0, length);
        expect(validateProtectedLevels(prefix)).toEqual(referenceValidateProtectedLevels(prefix));
      }
    }
  });
});
