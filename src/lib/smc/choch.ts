import type { Candle, CHoCHResult, Direction, Mode } from "./types";
import { findSwings } from "./liquidity";

function detectWickSweep(candles: Candle[], preRaidLevel: number, direction: Direction): { sweptAt: number; sweepPrice: number } | null {
  for (let i = 2; i < candles.length; i++) {
    const c = candles[i];
    if (direction === "SHORT") {
      if (c.high > preRaidLevel && c.close <= preRaidLevel) return { sweptAt: i, sweepPrice: c.high };
    } else {
      if (c.low < preRaidLevel && c.close >= preRaidLevel) return { sweptAt: i, sweepPrice: c.low };
    }
  }
  return null;
}

function chochFrequency(candles: Candle[], direction: Direction): CHoCHResult {
  const { highs, lows } = findSwings(candles);
  const preRaidLevel = direction === "SHORT" ? candles[highs.at(-1) ?? -1]?.high : candles[lows.at(-1) ?? -1]?.low;
  if (preRaidLevel == null) return { valid: false, validationType: "NONE", message: "No pre-raid anchor found" };
  const sweep = detectWickSweep(candles, preRaidLevel, direction);
  if (!sweep) return { valid: false, validationType: "NONE", preRaidLevel, message: "Whales haven't raided the honey pot yet" };

  const preRaidOpposite = direction === "SHORT"
    ? lows.filter((i) => i < sweep.sweptAt).map((i) => candles[i].low).at(-1)
    : highs.filter((i) => i < sweep.sweptAt).map((i) => candles[i].high).at(-1);
  if (preRaidOpposite == null) return { valid: false, validationType: "NONE", preRaidLevel, message: "No pre-raid minor level" };

  for (let i = sweep.sweptAt + 1; i < candles.length; i++) {
    const c = candles[i];
    if (direction === "SHORT" && c.close < preRaidOpposite) {
      return { valid: true, validationType: "BODY_CHOCH_FREQUENCY", preRaidLevel: preRaidOpposite, sweepPrice: sweep.sweepPrice, message: "A+ still valid" };
    }
    if (direction === "LONG" && c.close > preRaidOpposite) {
      return { valid: true, validationType: "BODY_CHOCH_FREQUENCY", preRaidLevel: preRaidOpposite, sweepPrice: sweep.sweepPrice, message: "A+ still valid" };
    }
  }
  return { valid: false, validationType: "NONE", preRaidLevel: preRaidOpposite, sweepPrice: sweep.sweepPrice, message: "Sweep locked, awaiting body close" };
}

function chochStrict(candles: Candle[], direction: Direction): CHoCHResult {
  const { highs, lows } = findSwings(candles);
  if (direction === "SHORT") {
    for (const lowIdx of lows) {
      const priorHighIdx = highs.filter((h) => h < lowIdx).at(-1);
      if (priorHighIdx == null) continue;
      const priorHigh = candles[priorHighIdx].high;
      let confirmed = false;
      for (let i = lowIdx + 1; i < candles.length; i++) if (candles[i].close > priorHigh) { confirmed = true; break; }
      if (!confirmed) continue;
      const hlPrice = candles[lowIdx].low;
      for (let i = lowIdx + 1; i < candles.length; i++) {
        if (candles[i].close < hlPrice) return { valid: true, validationType: "BODY_CHOCH_STRICT", preRaidLevel: hlPrice, message: "Strict CHoCH confirmed by body close" };
      }
    }
    return { valid: false, validationType: "NONE", message: "No strict bearish CHoCH — waiting for body close" };
  }
  for (const highIdx of highs) {
    const priorLowIdx = lows.filter((l) => l < highIdx).at(-1);
    if (priorLowIdx == null) continue;
    const priorLow = candles[priorLowIdx].low;
    let confirmed = false;
    for (let i = highIdx + 1; i < candles.length; i++) if (candles[i].close < priorLow) { confirmed = true; break; }
    if (!confirmed) continue;
    const lhPrice = candles[highIdx].high;
    for (let i = highIdx + 1; i < candles.length; i++) {
      if (candles[i].close > lhPrice) return { valid: true, validationType: "BODY_CHOCH_STRICT", preRaidLevel: lhPrice, message: "Strict CHoCH confirmed by body close" };
    }
  }
  return { valid: false, validationType: "NONE", message: "No strict bullish CHoCH — waiting for body close" };
}

export function detectCHoCH(candles: Candle[], direction: Direction, mode: Mode): CHoCHResult {
  if (candles.length < 20) return { valid: false, validationType: "NONE", message: "Insufficient candles" };
  return mode === "frequency" ? chochFrequency(candles, direction) : chochStrict(candles, direction);
}