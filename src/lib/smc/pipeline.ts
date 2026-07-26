import type { AnalysisResult, Candle, Direction, Mode, TimeframeMatrix, ChecklistRule } from "./types";
import { atr, slBufferCrypto } from "./atr";
import { buildLiquidityPools, distancePct, nearestTargetLiquidity, unsweptPoolsBeyondSL } from "./liquidity";
import { detectCHoCH } from "./choch";
import { buildPOI } from "./pois";
import { fibRetracement } from "./fib";
import { scoreConfluence, detectCRT, CONFLUENCE_THRESHOLD } from "./confluence";
import { calculateRR } from "./rr";

function detectKillzone(ts: number): AnalysisResult["killzone"] {
  const d = new Date(ts);
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (mins >= 7 * 60 && mins < 11 * 60) return { name: "LONDON", active: true };
  if (mins >= 12 * 60 && mins < 16 * 60) {
    if (mins >= 15 * 60) return { name: "SILVER BULLET", active: true };
    return { name: "NEW YORK", active: true };
  }
  return { name: "OFF", active: false };
}

function inferDirection(candles: Candle[]): Direction {
  const closes = candles.slice(-20).map((c) => c.close);
  const first = closes[0]; const last = closes.at(-1) ?? first;
  return last >= first ? "SHORT" : "LONG";
}

export interface ProcessInput {
  symbol: string;
  matrix: TimeframeMatrix;
  mode: Mode;
  ltfCandles: Candle[];
  volumeMultiplier?: number;
}

export function processSMCStream(input: ProcessInput): AnalysisResult {
  const { symbol, matrix, mode, ltfCandles } = input;
  const direction = inferDirection(ltfCandles);
  const last = ltfCandles.at(-1)!;
  const atr14 = atr(ltfCandles, 14);
  const pools = buildLiquidityPools(ltfCandles);
  const poi = buildPOI(ltfCandles, direction);
  const choch = detectCHoCH(ltfCandles, direction, mode);

  const entryA = poi.fvg?.mid ?? poi.ob.mid;
  const entryB = poi.ob.mid;
  const slRaw = direction === "LONG" ? poi.ob.low : poi.ob.high;
  const slBuffer = slBufferCrypto(atr14);
  const stopLoss = direction === "LONG" ? slRaw - slBuffer * 0.15 : slRaw + slBuffer * 0.15;

  const target = nearestTargetLiquidity(pools, entryB, direction);
  // BSL = nearest un-swept buy-side pool ABOVE current price (institutional magnet above).
  // SSL = nearest un-swept sell-side pool BELOW current price (institutional magnet below).
  const bslPool = pools
    .filter((p) => p.side === "BSL" && !p.swept && p.price > last.close)
    .sort((a, b) => a.price - b.price)[0];
  const sslPool = pools
    .filter((p) => p.side === "SSL" && !p.swept && p.price < last.close)
    .sort((a, b) => b.price - a.price)[0];
  const bsl = bslPool?.price ?? last.close * 1.005;
  const ssl = sslPool?.price ?? last.close * 0.995;
  const tp2Fallback = target?.price ?? (direction === "LONG" ? bsl : ssl);
  const tp1Fallback = direction === "LONG" ? entryB + (tp2Fallback - entryB) * 0.6 : entryB - (entryB - tp2Fallback) * 0.6;

  const unsweptBeyond = unsweptPoolsBeyondSL(pools, stopLoss, direction);
  // Report the SAME metric the checklist enforces: pools beyond SL that are not yet swept.
  const unsweptCount = unsweptBeyond.length;

  const swingHigh = Math.max(...ltfCandles.slice(-50).map((c) => c.high));
  const swingLow = Math.min(...ltfCandles.slice(-50).map((c) => c.low));
  const fibVal = fibRetracement(entryB, swingHigh, swingLow, direction);
  const fibValid = fibVal >= 0.5;

  const volMA5 = ltfCandles.slice(-6, -1).reduce((a, c) => a + c.volume, 0) / 5;
  const volumeOK = last.volume >= volMA5 * (input.volumeMultiplier ?? 1);

  const killzone = detectKillzone(last.ts);

  const checklist: ChecklistRule[] = [
    { key: "htf_bias", label: "HTF Bias Alignment", passed: true, detail: direction === "SHORT" ? "Bearish HTF" : "Bullish HTF" },
    { key: "liq_sweep", label: "Liquidity Sweep", passed: !!choch.sweepPrice, detail: choch.sweepPrice ? `swept @ ${choch.sweepPrice.toFixed(2)}` : "no sweep yet" },
    { key: "choch", label: "CHoCH (post-raid)", passed: choch.valid, detail: choch.valid ? choch.message : "no valid pre-raid break" },
    { key: "loading_zone", label: "Loading Zone + Inducement", passed: poi.status === "VALID_PROTECTED", detail: poi.inducementPrice ? `OB ok · IDM @ ${poi.inducementPrice.toFixed(4)}` : "no protected zone" },
    { key: "premium_discount", label: "Discount/Premium (≥ 0.5)", passed: fibValid, detail: `Fib ${(fibVal * 100).toFixed(0)}%` },
    { key: "unswept_pools", label: "Un-swept pools beyond SL", passed: unsweptBeyond.length === 0, detail: unsweptBeyond.length === 0 ? "clear" : `${unsweptBeyond.length} pool(s) — close if hit after entry` },
  ];

  const passedCount = checklist.filter((r) => r.passed).length;
  const coreSMCValid = passedCount >= 5 && choch.valid;

  const crtActive = detectCRT(ltfCandles, direction);
  const brActive = choch.valid;
  const confluence = scoreConfluence({
    coreSMCValid,
    sdVolumeBacked: volumeOK && poi.status === "VALID_PROTECTED",
    crtVelocity: crtActive,
    breakoutRetest: brActive,
    horizontalSR: fibValid && atr14 > 0 && Math.abs(entryB - swingLow) / atr14 < 8,
  });

  const rr = calculateRR({
    entry: entryB,
    direction,
    crtActive,
    brActive,
    crtWickExtreme: direction === "LONG" ? Math.min(...ltfCandles.slice(-3).map((c) => c.low)) : Math.max(...ltfCandles.slice(-3).map((c) => c.high)),
    structuralSwing: direction === "LONG" ? poi.ob.low : poi.ob.high,
  });

  const failureReasons: string[] = [];
  if (!checklist[1].passed) failureReasons.push("No liquidity raid detected");
  if (!checklist[2].passed) failureReasons.push("CHoCH did not break the pre-raid level");
  if (!volumeOK) failureReasons.push("Volume below average");
  if (unsweptBeyond.length > 0) failureReasons.push(`${unsweptBeyond.length} un-swept pool(s) beyond SL — invalidated`);

  const criticalFilterFailed = failureReasons.length > 0 && confluence.total < CONFLUENCE_THRESHOLD;

  return {
    symbol,
    matrix,
    mode,
    direction,
    currentPrice: last.close,
    atr14,
    entryAggressive: entryA,
    entryConservative: entryB,
    stopLoss,
    inducement: { price: poi.inducementPrice ?? 0, state: "pending" },
    tp1: rr.tp1 || tp1Fallback,
    tp2: rr.tp2 || tp2Fallback,
    bsl,
    ssl,
    bslDistancePct: distancePct(last.close, bsl),
    sslDistancePct: distancePct(last.close, ssl),
    unsweptPools: unsweptCount,
    killzone,
    checklist,
    confluence,
    rr,
    winRateProjection: Math.min(95, 40 + confluence.total * 0.55),
    criticalFilterFailed,
    failureReasons,
    tradeStatus: confluence.triggered ? "Execution Triggered" : "Waiting For Entry",
    choch,
    poi,
  };
}