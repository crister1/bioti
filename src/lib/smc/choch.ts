import type { Candle, CHoCHResult, Direction, Mode } from "./types";
import { findSwings } from "./liquidity";
import { detectLiquiditySweep } from "./sweep";
import { structureLevelDepth, structurePointDepth } from "./structure-depth";

/**
 * FREQUENCY MODE (diagram 2) — Signature A: wick-only liquidity raid of the range extreme.
 * Signature B: a BODY CLOSE through the EXACT minor swing that immediately preceded the raid.
 * A close through any other internal minor level (diagram 3) is NOT a CHoCH.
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

  // SHALLOW STRUCTURE FILTER — breaking a micro pullback is a trap, not a CHoCH.
  const depth = structureLevelDepth(candles, preRaidOpposite, direction === "SHORT" ? "HL" : "LH", sweep.index);
  if (!depth.isValidForChoch) {
    return { valid: false, validationType: "NONE", preRaidLevel: preRaidOpposite, sweepPrice: sweep.price, message: `Invalid CHoCH — ${depth.reason}` };
  }

  for (let i = sweep.index + 1; i < candles.length; i++) {
    const c = candles[i];
    // Strict body close beyond the pre-raid minor level — a wick through it is only a sweep.
    if (direction === "SHORT" && c.close < preRaidOpposite) {
      return { valid: true, validationType: "BODY_CHOCH_FREQUENCY", preRaidLevel: preRaidOpposite, sweepPrice: sweep.price, message: "A+ still valid", index: i, ts: c.ts, direction };
    }
    if (direction === "LONG" && c.close > preRaidOpposite) {
      return { valid: true, validationType: "BODY_CHOCH_FREQUENCY", preRaidLevel: preRaidOpposite, sweepPrice: sweep.price, message: "A+ still valid", index: i, ts: c.ts, direction };
    }
  }
  return { valid: false, validationType: "NONE", preRaidLevel: preRaidOpposite, sweepPrice: sweep.price, message: "Sweep locked, awaiting body close" };
}

/**
 * "No wick blocking" break test.
 * The breaking candle must (a) be a real directional body candle, and
 * (b) close fully beyond the level — never merely wick through it.
 */
function bodyBreaks(c: Candle, level: number, dir: Direction): boolean {
  if (dir === "SHORT") return c.close < c.open && c.close < level;
  return c.close > c.open && c.close > level;
}

/**
 * STRICT MODE (diagram 1).
 *
 * Bearish path:
 *  1. Find the MOST RECENT bullish BOS — a body close above a prior swing high.
 *  2. The valid Higher Low is the lowest wick of the pullback phase that produced that BOS
 *     (between the broken swing high and the breaking candle). Internal minor lows printed
 *     later never qualify (diagram 3 = invalid).
 *  3. Bearish CHoCH triggers only on a subsequent BODY CLOSE below that valid_HL_price.
 *     A wick below it with a close back above is a Liquidity Sweep, not a CHoCH.
 *
 * Bullish path is the exact mirror (valid_LH_price after the most recent bearish BOS).
 */
function chochStrict(candles: Candle[], direction: Direction): CHoCHResult {
  const { highs, lows } = findSwings(candles);

  if (direction === "SHORT") {
    // 1. Most recent bullish BOS: candle body closes ABOVE prior swing high, forming/confirming the Higher High (HH)
    let bos: { swing: number; at: number } | null = null;
    for (const h of highs) {
      const level = candles[h].high;
      for (let i = h + 1; i < candles.length; i++) {
        if (bodyBreaks(candles[i], level, "LONG")) {
          if (!bos || i > bos.at) bos = { swing: h, at: i };
          break;
        }
      }
    }
    if (!bos) return { valid: false, validationType: "NONE", message: "No confirmed bullish BOS — no valid Higher Low locked yet" };

    // 2. Lock the valid Higher Low (HL) that produced the run to that Higher High
    let validHL = Infinity;
    let validHLIdx = -1;
    for (let j = bos.swing + 1; j <= bos.at; j++) {
      if (candles[j].low < validHL) { validHL = candles[j].low; validHLIdx = j; }
    }
    if (!Number.isFinite(validHL) || validHLIdx === -1) {
      const priorLows = lows.filter((l) => l < bos.at);
      if (priorLows.length > 0) {
        const lastL = priorLows[priorLows.length - 1];
        validHL = candles[lastL].low;
        validHLIdx = lastL;
      }
    }
    if (!Number.isFinite(validHL)) return { valid: false, validationType: "NONE", message: "No valid Higher Low locked yet" };

    // SHALLOW STRUCTURE FILTER
    const hlDepth = structurePointDepth(candles, validHLIdx, "HL");
    if (!hlDepth.isValidForChoch) {
      return { valid: false, validationType: "NONE", preRaidLevel: validHL, message: `Invalid CHoCH — ${hlDepth.reason}` };
    }

    // 3. Bearish CHoCH: Candle body closes BELOW the valid Higher Low (HL)
    for (let i = bos.at + 1; i < candles.length; i++) {
      if (bodyBreaks(candles[i], validHL, "SHORT")) {
        return { valid: true, validationType: "BODY_CHOCH_STRICT", preRaidLevel: validHL, message: "Strict CHoCH — body close below the valid Higher Low", index: i, ts: candles[i].ts, direction };
      }
    }
    return { valid: false, validationType: "NONE", preRaidLevel: validHL, message: "Valid HL locked — awaiting body close below it" };
  }

  // 1. Most recent bearish BOS: candle body closes BELOW prior swing low, forming/confirming the Lower Low (LL)
  let bos: { swing: number; at: number } | null = null;
  for (const l of lows) {
    const level = candles[l].low;
    for (let i = l + 1; i < candles.length; i++) {
      if (bodyBreaks(candles[i], level, "SHORT")) {
        if (!bos || i > bos.at) bos = { swing: l, at: i };
        break;
      }
    }
  }
  if (!bos) return { valid: false, validationType: "NONE", message: "No confirmed bearish BOS — no valid Lower High locked yet" };

  // 2. Lock the valid Lower High (LH) that produced the run to that Lower Low
  let validLH = -Infinity;
  let validLHIdx = -1;
  for (let j = bos.swing + 1; j <= bos.at; j++) {
    if (candles[j].high > validLH) { validLH = candles[j].high; validLHIdx = j; }
  }
  if (!Number.isFinite(validLH) || validLHIdx === -1) {
    const priorHighs = highs.filter((h) => h < bos.at);
    if (priorHighs.length > 0) {
      const lastH = priorHighs[priorHighs.length - 1];
      validLH = candles[lastH].high;
      validLHIdx = lastH;
    }
  }
  if (!Number.isFinite(validLH)) return { valid: false, validationType: "NONE", message: "No valid Lower High locked yet" };

  const lhDepth = structurePointDepth(candles, validLHIdx, "LH");
  if (!lhDepth.isValidForChoch) {
    return { valid: false, validationType: "NONE", preRaidLevel: validLH, message: `Invalid CHoCH — ${lhDepth.reason}` };
  }

  // 3. Bullish CHoCH: Candle body closes ABOVE the valid Lower High (LH)
  for (let i = bos.at + 1; i < candles.length; i++) {
    if (bodyBreaks(candles[i], validLH, "LONG")) {
      return { valid: true, validationType: "BODY_CHOCH_STRICT", preRaidLevel: validLH, message: "Strict CHoCH — body close above the valid Lower High", index: i, ts: candles[i].ts, direction };
    }
  }
  return { valid: false, validationType: "NONE", preRaidLevel: validLH, message: "Valid LH locked — awaiting body close above it" };
      }

export function detectCHoCH(candles: Candle[], direction: Direction, mode: Mode): CHoCHResult {
  if (candles.length < 20) return { valid: false, validationType: "NONE", message: "Insufficient candles" };
  return mode === "frequency" ? chochFrequency(candles, direction) : chochStrict(candles, direction);
}

/**
 * Most recent CHoCH of EITHER direction. Used to reject a bias-direction CHoCH that has
 * since been superseded by an opposing CHoCH printed on the same bias.
 */
export function detectLatestCHoCH(candles: Candle[], mode: Mode): CHoCHResult {
  const long = detectCHoCH(candles, "LONG", mode);
  const short = detectCHoCH(candles, "SHORT", mode);
  if (long.valid && short.valid) return (long.index ?? -1) >= (short.index ?? -1) ? long : short;
  if (long.valid) return long;
  if (short.valid) return short;
  return { valid: false, validationType: "NONE", message: "No CHoCH in either direction" };
}
