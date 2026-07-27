import type { Candle, CHoCHResult, Direction, Mode } from "./types";
import { findSwings } from "./liquidity";
import { detectLiquiditySweep } from "./sweep";

/**
 * FREQUENCY MODE — Signature A (shared wick-only raid) + Signature B (body close through
 * the EXACT minor swing that immediately preceded the raid).
 */
function chochFrequency(candles: Candle[], direction: Direction): CHoCHResult {
  const sweep = detectLiquiditySweep(candles, direction);
  if (!sweep.swept || sweep.index == null) {
    return { valid: false, validationType: "NONE", message: "Whales haven't raided the honey pot yet" };
  }
  const preRaidOpposite = sweep.preRaidMinor;
  if (preRaidOpposite == null) {
    return { valid: false, validationType: "NONE", preRaidLevel: sweep.level, sweepPrice: sweep.price, message: "No pre-raid minor level" };
  }

  for (let i = sweep.index + 1; i < candles.length; i++) {
    const c = candles[i];
    if (direction === "SHORT" && c.close < preRaidOpposite) {
      return { valid: true, validationType: "BODY_CHOCH_FREQUENCY", preRaidLevel: preRaidOpposite, sweepPrice: sweep.price, message: "A+ still valid" };
    }
    if (direction === "LONG" && c.close > preRaidOpposite) {
      return { valid: true, validationType: "BODY_CHOCH_FREQUENCY", preRaidLevel: preRaidOpposite, sweepPrice: sweep.price, message: "A+ still valid" };
    }
  }
  return { valid: false, validationType: "NONE", preRaidLevel: preRaidOpposite, sweepPrice: sweep.price, message: "Sweep locked, awaiting body close" };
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