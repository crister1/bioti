/**
 * Institutional structural validation + Dual-POI routing + 3-Bar SCOB + adaptive risk.
 *
 * Pure, headless helpers consumed by pipeline.ts. Every function only reads CLOSED candles,
 * except the SCOB evaluator, which may additionally receive the forming LTF bar (Candle 3).
 */
import type { Candle, Direction, POI, TimeframeMatrix } from "./types";
import { atr } from "./atr";
import { findSwings } from "./liquidity";
import { detectSMCZones, type SMCZone } from "./zones";

// ---------------------------------------------------------------------------------------
// Pip / IDM tolerance
// ---------------------------------------------------------------------------------------

/** Price-scaled pip: EURUSD 1.08 → 0.0001, USDJPY 150 → 0.01, XAU 2400 → 0.1, BTC 60k → 1. */
export function pipSize(price: number): number {
  if (!(price > 0) || !Number.isFinite(price)) return 0.0001;
  return Math.pow(10, Math.floor(Math.log10(price)) - 4);
}

/** IDM sweep = wick strictly beyond the pivot by at least 0.1 pip. Equal-level touches fail. */
export function idmSwept(pivot: number, wickExtreme: number, direction: Direction, pip: number): boolean {
  const tol = 0.1 * pip;
  // LONG setups sweep an IDM low (wick below); SHORT setups sweep an IDM high (wick above).
  return direction === "LONG" ? pivot - wickExtreme >= tol : wickExtreme - pivot >= tol;
}

// ---------------------------------------------------------------------------------------
// Protected High / Protected Low validation
// ---------------------------------------------------------------------------------------

export type StructuralTag = "PROTECTED_LOW" | "PROTECTED_HIGH" | "ENGINEERED_LIQUIDITY";
export interface StructuralLevel {
  price: number;
  index: number;
  ts: number;
  side: "LOW" | "HIGH";
  tag: StructuralTag;
  /** Every non-protected swing is an IDM target usable by Setup 1. */
  idmTarget: boolean;
}

export interface ProtectedLevels {
  protectedLow?: StructuralLevel;
  protectedHigh?: StructuralLevel;
  engineered: StructuralLevel[];
}

/**
 * Track A (LOW) / Track B (HIGH):
 *  1. Liquidity hunt: the swing's wick sweeps beyond the prior structural swing on the same side.
 *  2. Entry origin: the swing's wick tip.
 *  3. Displacement: a later candle BODY CLOSE beyond the previous opposite structural swing (BOS).
 *  4. Both → PROTECTED_*; anything failing → ENGINEERED_LIQUIDITY / IDM_TARGET.
 */
export function validateProtectedLevels(candles: Candle[]): ProtectedLevels {
  const out: ProtectedLevels = { engineered: [] };
  if (candles.length < 10) return out;
  const { highs, lows } = findSwings(candles);
  const prevBefore = (arr: number[], idx: number) => {
    let r = -1;
    for (const i of arr) { if (i < idx) r = i; else break; }
    return r;
  };

  for (const li of lows) {
    const priorLow = prevBefore(lows, li);
    const priorHigh = prevBefore(highs, li);
    const swept = priorLow >= 0 && candles[li].low < candles[priorLow].low;
    let bos = false;
    if (swept && priorHigh >= 0) {
      const lvl = candles[priorHigh].high;
      for (let j = li + 1; j < candles.length; j++) {
        if (candles[j].low < candles[li].low) break; // origin violated before the BOS
        if (candles[j].close > lvl) { bos = true; break; }
      }
    }
    const lvl: StructuralLevel = {
      price: candles[li].low, index: li, ts: candles[li].ts, side: "LOW",
      tag: swept && bos ? "PROTECTED_LOW" : "ENGINEERED_LIQUIDITY", idmTarget: !(swept && bos),
    };
    if (lvl.tag === "PROTECTED_LOW") out.protectedLow = lvl; else out.engineered.push(lvl);
  }
  for (const hi of highs) {
    const priorHigh = prevBefore(highs, hi);
    const priorLow = prevBefore(lows, hi);
    const swept = priorHigh >= 0 && candles[hi].high > candles[priorHigh].high;
    let bos = false;
    if (swept && priorLow >= 0) {
      const lvl = candles[priorLow].low;
      for (let j = hi + 1; j < candles.length; j++) {
        if (candles[j].high > candles[hi].high) break;
        if (candles[j].close < lvl) { bos = true; break; }
      }
    }
    const lvl: StructuralLevel = {
      price: candles[hi].high, index: hi, ts: candles[hi].ts, side: "HIGH",
      tag: swept && bos ? "PROTECTED_HIGH" : "ENGINEERED_LIQUIDITY", idmTarget: !(swept && bos),
    };
    if (lvl.tag === "PROTECTED_HIGH") out.protectedHigh = lvl; else out.engineered.push(lvl);
  }
  // A protected level that a later candle has CLOSED through is no longer protecting anything.
  if (out.protectedLow && candles.slice(out.protectedLow.index + 1).some((c) => c.close < out.protectedLow!.price)) out.protectedLow = undefined;
  if (out.protectedHigh && candles.slice(out.protectedHigh.index + 1).some((c) => c.close > out.protectedHigh!.price)) out.protectedHigh = undefined;
  return out;
}

// ---------------------------------------------------------------------------------------
// Dual-POI routing
// ---------------------------------------------------------------------------------------

export type POITrack = "DECISIONAL" | "EXTREME";
export type SetupModel = "SETUP_1_INDUCED_OB" | "SETUP_2_LIQUIDITY_RAID" | "NONE";
export type SetupState =
  | "AWAITING_LTF_CONFIRMATION"
  | "AWAITING_LTF_CHOCH"
  | "VALID_LIQUIDITY_RAID"
  | "TRACKING"
  | "INVALIDATED";

/** Price closed completely through the zone (beyond its far boundary). */
export function pushedThrough(candles: Candle[], high: number, low: number, direction: Direction, fromTs = 0): boolean {
  for (const c of candles) {
    if (c.ts < fromTs) continue;
    if (direction === "LONG" ? c.close < low : c.close > high) return true;
  }
  return false;
}

export interface Setup1Result {
  state: SetupState;
  idm?: number;
  idmTf?: string;
  detail: string;
}

/**
 * Setup 1 — Induced OB Mitigation.
 *  1. Reaction: price touches the FVG boundary OR the parent block's outer boundary and prints a
 *     local reaction low (LONG) / high (SHORT) on the IDM tracking TF → that pivot is the IDM.
 *  2. Displacement: price moves cleanly away (≥ 1·ATR of the tracking TF) from the IDM.
 *  3. Liquidity raid: price returns, wicks beyond the IDM by ≥ 0.1 pip and taps the block body.
 *  → AWAITING_LTF_CONFIRMATION.
 */
export function evaluateSetup1(
  idmFeeds: { tf: string; candles: Candle[] }[],
  poi: POI,
  direction: Direction,
): Setup1Result {
  if (poi.status !== "VALID_PROTECTED") return { state: "TRACKING", detail: "no valid POI" };
  const touchLevel = direction === "LONG"
    ? Math.max(poi.fvg?.high ?? -Infinity, poi.ob.high)
    : Math.min(poi.fvg?.low ?? Infinity, poi.ob.low);
  let best: Setup1Result = { state: "TRACKING", detail: "waiting for POI reaction" };
  for (const feed of idmFeeds) {
    const c = feed.candles;
    if (c.length < 10) continue;
    const a = atr(c, 14) || Math.abs(poi.ob.high - poi.ob.low) || 0;
    const pip = pipSize(c[c.length - 1].close);
    const startIdx = c.findIndex((k) => k.ts >= poi.ob.ts);
    if (startIdx < 0) continue;
    // 1. First touch of the zone boundary after the zone formed.
    let touch = -1;
    for (let i = Math.max(startIdx + 1, 1); i < c.length; i++) {
      if (direction === "LONG" ? c[i].low <= touchLevel : c[i].high >= touchLevel) { touch = i; break; }
    }
    if (touch < 0) continue;
    // Reaction pivot: lowest low (LONG) / highest high (SHORT) of the reaction, confirmed by two
    // following bars that do not exceed it.
    let pivotIdx = -1;
    for (let i = touch; i < c.length - 2; i++) {
      const ok = direction === "LONG"
        ? c[i].low <= c[i + 1].low && c[i].low <= c[i + 2].low && (i === touch || c[i].low <= c[i - 1].low)
        : c[i].high >= c[i + 1].high && c[i].high >= c[i + 2].high && (i === touch || c[i].high >= c[i - 1].high);
      if (ok) { pivotIdx = i; break; }
    }
    if (pivotIdx < 0) { best = { state: "TRACKING", detail: `${feed.tf} reaction forming at POI` }; continue; }
    const idm = direction === "LONG" ? c[pivotIdx].low : c[pivotIdx].high;
    // 2. Clean displacement away from the IDM.
    let disp = -1;
    for (let i = pivotIdx + 1; i < c.length; i++) {
      if (direction === "LONG" ? c[i].high - idm >= a : idm - c[i].low >= a) { disp = i; break; }
    }
    if (disp < 0) { best = { state: "TRACKING", idm, idmTf: feed.tf, detail: `${feed.tf} IDM @ ${idm} · awaiting displacement` }; continue; }
    // 3. Return, strict ≥0.1-pip sweep of the IDM, and a tap into the parent block body.
    for (let i = disp + 1; i < c.length; i++) {
      const k = c[i];
      const wick = direction === "LONG" ? k.low : k.high;
      if (!idmSwept(idm, wick, direction, pip)) continue;
      const tapsBody = direction === "LONG" ? k.low <= poi.ob.high : k.high >= poi.ob.low;
      if (tapsBody) {
        return { state: "AWAITING_LTF_CONFIRMATION", idm, idmTf: feed.tf, detail: `${feed.tf} IDM ${idm} swept ≥0.1 pip · POI body tapped` };
      }
    }
    best = { state: "TRACKING", idm, idmTf: feed.tf, detail: `${feed.tf} IDM @ ${idm} · not swept yet` };
  }
  return best;
}

export interface Setup2Result {
  state: SetupState;
  protectedLevel?: number;
  raidExtreme?: number;
  detail: string;
}

/**
 * Setup 2 — Liquidity Raid / Failed OB.
 *  1. Price closes completely through the Extreme OB.
 *  2. Price extends to test the PROTECTED_LOW / PROTECTED_HIGH.
 *  3. HTF candle lock: only the matrix HTF CLOSE matters. Wick-only breach with the HTF close
 *     strictly inside → VALID_LIQUIDITY_RAID → AWAITING_LTF_CHOCH. HTF body close outside →
 *     INVALIDATED (dealing range reset).
 */
export function evaluateSetup2(
  ltf: Candle[],
  htf: Candle[],
  zone: SMCZone | null,
  levels: ProtectedLevels,
  direction: Direction,
): Setup2Result {
  if (!zone) return { state: "TRACKING", detail: "no extreme OB" };
  const prot = direction === "LONG" ? levels.protectedLow?.price : levels.protectedHigh?.price;
  if (prot == null) return { state: "TRACKING", detail: "no validated protected level" };
  const breachTs = ltf.find((c) => c.ts > zone.ts && (direction === "LONG" ? c.close < zone.low : c.close > zone.high))?.ts;
  if (breachTs == null) return { state: "TRACKING", protectedLevel: prot, detail: "extreme OB holding" };
  let raidExtreme: number | undefined;
  for (const c of ltf) {
    if (c.ts < breachTs) continue;
    if (direction === "LONG" ? c.low <= prot : c.high >= prot) {
      raidExtreme = raidExtreme == null ? (direction === "LONG" ? c.low : c.high)
        : direction === "LONG" ? Math.min(raidExtreme, c.low) : Math.max(raidExtreme, c.high);
    }
  }
  if (raidExtreme == null) return { state: "TRACKING", protectedLevel: prot, detail: "OB breached · extending toward protected level" };
  // HTF candle lock — LTF/MTF body closes during the HTF bar never invalidate.
  const htfBreak = htf.some((c) => c.ts >= breachTs - 1 && (direction === "LONG" ? c.close < prot : c.close > prot));
  if (htfBreak) return { state: "INVALIDATED", protectedLevel: prot, raidExtreme, detail: "HTF body closed beyond protected level · dealing range reset" };
  return { state: "AWAITING_LTF_CHOCH", protectedLevel: prot, raidExtreme, detail: "VALID_LIQUIDITY_RAID · HTF close held inside protected level" };
}

/** Most recent directional zone INCLUDING mitigated ones (Setup 2 needs the broken OB). */
export function latestZone(candles: Candle[], direction: Direction): SMCZone | null {
  if (candles.length < 12) return null;
  const zs = detectSMCZones(candles).zones.filter((z) => z.direction === direction);
  return zs.length ? zs.reduce((a, b) => (b.displacementIndex > a.displacementIndex ? b : a)) : null;
}

// ---------------------------------------------------------------------------------------
// 3-Bar SCOB sequence (Dual-Confirmation LTF engine)
// ---------------------------------------------------------------------------------------

export type ScobPhase = "NONE" | "PRE_ENTRY" | "TRIGGERED" | "CANCELLED";
export interface ScobResult {
  phase: ScobPhase;
  direction?: Direction;
  candle1?: Candle;
  candle2?: Candle;
  /** Limit entry = candle1.low (bearish) / candle1.high (bullish). */
  entry?: number;
  /** SCOB anchor for the stop: candle1.high (bearish) / candle1.low (bullish). */
  anchor?: number;
  reason: string;
}

const condAB = (c1: Candle, c2: Candle, d: Direction) =>
  d === "SHORT"
    ? c2.close < c1.low && c2.high < c1.low // A: displacement close · B: FVG between c1.low and c2.high
    : c2.close > c1.high && c2.low > c1.high; // A · B: FVG between c1.high and c2.low

const condC = (c1: Candle, c2: Candle, c3: Candle, d: Direction) =>
  d === "SHORT" ? c3.high >= c1.low || c3.high >= c2.high : c3.low <= c1.high || c3.low <= c2.low;

const condDBreach = (c2: Candle, c3: Candle, d: Direction) =>
  d === "SHORT" ? c3.low < c2.low : c3.high > c2.high;

/**
 * Evaluates the most recent 3-bar memory buffer.
 *  - Closed …c1,c2 (+ optional forming c3): PRE_ENTRY at c2 close; c3 live tap → TRIGGERED;
 *    c3 live breach beyond c2 before mitigation → CANCELLED.
 *  - Closed …c1,c2,c3: c3 satisfied C → TRIGGERED; otherwise 1-bar expiry → CANCELLED.
 */
export function evaluateScob(closed: Candle[], direction: Direction, forming?: Candle): ScobResult {
  const n = closed.length;
  if (n >= 2) {
    const c1 = closed[n - 2], c2 = closed[n - 1];
    if (condAB(c1, c2, direction)) {
      const base = { direction, candle1: c1, candle2: c2, entry: direction === "SHORT" ? c1.low : c1.high, anchor: direction === "SHORT" ? c1.high : c1.low };
      if (forming && forming.ts > c2.ts) {
        if (condC(c1, c2, forming, direction)) return { ...base, phase: "TRIGGERED", reason: "Candle 3 tapped the SCOB level" };
        if (condDBreach(c2, forming, direction)) return { ...base, phase: "CANCELLED", reason: "Candle 3 ran beyond Candle 2 before mitigation" };
      }
      return { ...base, phase: "PRE_ENTRY", reason: "Candle 2 closed with displacement + FVG" };
    }
  }
  if (n >= 3) {
    const c1 = closed[n - 3], c2 = closed[n - 2], c3 = closed[n - 1];
    if (condAB(c1, c2, direction)) {
      const base = { direction, candle1: c1, candle2: c2, entry: direction === "SHORT" ? c1.low : c1.high, anchor: direction === "SHORT" ? c1.high : c1.low };
      // OHLC cannot order the tap vs. the breach inside c3: a breach without a tap cancels.
      if (condC(c1, c2, c3, direction)) return { ...base, phase: "TRIGGERED", reason: "Candle 3 mitigated the SCOB level" };
      return { ...base, phase: "CANCELLED", reason: "Candle 3 closed without mitigation (1-bar expiry)" };
    }
  }
  return { phase: "NONE", reason: "no 3-bar SCOB sequence" };
}

// ---------------------------------------------------------------------------------------
// Timeframe-adaptive risk
// ---------------------------------------------------------------------------------------

/** Estimated bid/ask spread when no live quote is available (fraction of price). */
export function estimatedSpread(price: number, symbol: string, assetType?: string): number {
  const s = symbol.toUpperCase();
  const t = assetType ?? (/(USDT|USDC|BTC|ETH)/.test(s) ? "crypto" : "forex");
  const bps = t === "crypto" ? 2 : /XAU|XAG|GOLD|SILVER|OIL|WTI|BCO|NATGAS/.test(s) || t === "commodity" ? 2.5 : t === "index" || t === "stock" ? 1.5 : 1;
  return price * bps * 1e-4;
}

/** Existing spread buffer rule: 1.5× spread. */
export const spreadBuffer = (spread: number) => spread * 1.5;

/**
 * Route 1 (A/B): 2.0 × ATR(MTF). Route 2 (C/D): 1.8 × ATR(LTF). Plus the spread buffer.
 */
export function riskBuffer(matrix: TimeframeMatrix, ltf: Candle[], mtf: Candle[], spread: number): { atrBuffer: number; total: number; route: 1 | 2 } {
  const route1 = matrix.name === "A" || matrix.name === "B";
  const atrBuffer = route1 ? 2.0 * (atr(mtf, 14) || atr(ltf, 14)) : 1.8 * atr(ltf, 14);
  return { atrBuffer, total: atrBuffer + spreadBuffer(spread), route: route1 ? 1 : 2 };
}

/** Flat round-trip transaction fee in fractional terms (4 bps). */
export const ROUND_TRIP_FEE = 0.0004;
