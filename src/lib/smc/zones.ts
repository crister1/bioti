import type { Candle, Direction } from "./types";

/**
 * Institutional Order Block / Supply-Demand zone engine.
 *
 * A zone is only VALID when all four criteria hold:
 *  1. Displacement causing a BOS/CHoCH — a body close past the previous swing high/low.
 *  2. Imbalance — a 3-candle FVG created by the expansion leg within 3 candles of the OB.
 *  3. Lifecycle — any wick/body penetration marks a zone tapped; only a source-timeframe
 *     candle close strictly beyond the far zone boundary invalidates it.
 *  4. Liquidity sweep (quality booster) — the OB candle wiped the high/low of the
 *     immediately preceding 1-3 candles before reversing.
 *
 * Single forward pass; swing levels are maintained incrementally so the scan is O(n).
 */
export interface SMCZone {
  /** Bullish = demand, bearish = supply. */
  direction: Direction;
  kind: "DEMAND" | "SUPPLY";
  /** Zone boundaries = full range of the origin candle block. */
  high: number;
  low: number;
  /** Origin-block body midpoint retained for reference; not an invalidation threshold. */
  mid: number;
  /** Index/timestamp of the first candle of the origin block. */
  startIndex: number;
  endIndex: number;
  ts: number;
  /** Index of the candle whose body close confirmed the BOS/CHoCH. */
  displacementIndex: number;
  brokenLevel: number;
  structure: "BOS" | "CHOCH";
  fvg: { high: number; low: number; index: number };
  /** A later wick has traded into the zone; the zone may still be valid. */
  tapped: boolean;
  /** A source-timeframe candle closed strictly beyond the far zone boundary. */
  invalidated: boolean;
  /** Backward-compatible alias for `tapped`. */
  mitigated: boolean;
  mitigatedIndex?: number;
  sweptLiquidity: boolean;
  sweptCount: number;
  /** 0-100 quality score. */
  score: number;
}

export interface ZoneScanOptions {
  /** Swing pivot lookback/lookforward, default 2. */
  swingLookback?: number;
  /** Max candles after the OB in which the FVG must appear, default 3. */
  fvgWindow?: number;
  /** Max consecutive origin candles allowed in a block, default 3. */
  maxBlockCandles?: number;
}

export interface ZoneScanResult {
  zones: SMCZone[];
  unmitigated: SMCZone[];
  demand: SMCZone[];
  supply: SMCZone[];
}

const isBull = (c: Candle) => c.close > c.open;
const isBear = (c: Candle) => c.close < c.open;

/** Confirmed pivots, computed once in O(n). */
function pivots(candles: Candle[], k: number) {
  const highs: number[] = [];
  const lows: number[] = [];
  const n = candles.length;
  for (let i = k; i < n - k; i++) {
    const c = candles[i];
    let ph = true;
    let pl = true;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      if (candles[j].high >= c.high) ph = false;
      if (candles[j].low <= c.low) pl = false;
      if (!ph && !pl) break;
    }
    if (ph) highs.push(i);
    if (pl) lows.push(i);
  }
  return { highs, lows };
}

export function detectSMCZones(candles: Candle[], options: ZoneScanOptions = {}): ZoneScanResult {
  const k = options.swingLookback ?? 2;
  const fvgWindow = options.fvgWindow ?? 3;
  const maxBlock = options.maxBlockCandles ?? 3;
  const n = candles.length;
  const empty: ZoneScanResult = { zones: [], unmitigated: [], demand: [], supply: [] };
  if (n < 2 * k + 6) return empty;

  const { highs, lows } = pivots(candles, k);
  // Pivot becomes "known" only k bars after it prints (confirmation delay).
  const lastHighAt = new Float64Array(n).fill(NaN);
  const lastLowAt = new Float64Array(n).fill(NaN);
  let hp = 0;
  let lp = 0;
  let curH = NaN;
  let curL = NaN;
  for (let i = 0; i < n; i++) {
    while (hp < highs.length && highs[hp] + k <= i) curH = candles[highs[hp++]].high;
    while (lp < lows.length && lows[lp] + k <= i) curL = candles[lows[lp++]].low;
    lastHighAt[i] = curH;
    lastLowAt[i] = curL;
  }

  const zones: SMCZone[] = [];
  let lastStructure: "UP" | "DOWN" | null = null;

  for (let d = 1; d < n; d++) {
    const disp = candles[d];
    const prevHigh = lastHighAt[d];
    const prevLow = lastLowAt[d];

    const brokeUp = Number.isFinite(prevHigh) && disp.close > prevHigh;
    const brokeDown = Number.isFinite(prevLow) && disp.close < prevLow;
    if (!brokeUp && !brokeDown) continue;

    const dir: Direction = brokeUp ? "LONG" : "SHORT";
    const structure: "BOS" | "CHOCH" =
      lastStructure == null ? "BOS" : (brokeUp && lastStructure === "DOWN") || (brokeDown && lastStructure === "UP") ? "CHOCH" : "BOS";
    lastStructure = brokeUp ? "UP" : "DOWN";

    // 1. Origin block: last consecutive opposing candle(s) before the expansion leg.
    let end = d - 1;
    while (end >= 0 && (dir === "LONG" ? !isBear(candles[end]) : !isBull(candles[end])) && end > d - 1 - maxBlock) end--;
    if (end < 0 || (dir === "LONG" ? !isBear(candles[end]) : !isBull(candles[end]))) continue;
    let start = end;
    while (start > 0 && start > end - (maxBlock - 1) && (dir === "LONG" ? isBear(candles[start - 1]) : isBull(candles[start - 1]))) start--;

    let zHigh = -Infinity;
    let zLow = Infinity;
    let bodyTop = -Infinity;
    let bodyBottom = Infinity;
    for (let i = start; i <= end; i++) {
      const c = candles[i];
      if (c.high > zHigh) zHigh = c.high;
      if (c.low < zLow) zLow = c.low;
      bodyTop = Math.max(bodyTop, c.open, c.close);
      bodyBottom = Math.min(bodyBottom, c.open, c.close);
    }
    const mid = (bodyTop + bodyBottom) / 2;

    // 2. Imbalance: 3-candle FVG created by the expansion leg within `fvgWindow` candles.
    let fvg: SMCZone["fvg"] | null = null;
    const limit = Math.min(n - 1, end + fvgWindow + 1);
    for (let i = end + 2; i <= limit; i++) {
      const a = candles[i - 2];
      const c = candles[i];
      if (dir === "LONG" && c.low > a.high) { fvg = { high: c.low, low: a.high, index: i }; break; }
      if (dir === "SHORT" && c.high < a.low) { fvg = { high: a.low, low: c.high, index: i }; break; }
    }
    if (!fvg) continue;

    // 3. Separate wick interaction from full-boundary invalidation.
    let tapped = false;
    let mitigatedIndex: number | undefined;
    for (let i = d + 1; i < n; i++) {
      const c = candles[i];
      if (c.low <= zHigh && c.high >= zLow) { tapped = true; mitigatedIndex = i; break; }
    }
    let invalidated = false;
    for (let i = end + 1; i < n; i++) {
      const c = candles[i];
      if (dir === "LONG" ? c.close < zLow : c.close > zHigh) { invalidated = true; break; }
    }

    // 4. Liquidity sweep by the origin block over the previous 1-3 candles.
    let sweptCount = 0;
    for (let back = 1; back <= 3; back++) {
      const ref = candles[start - back];
      if (!ref) break;
      if (dir === "LONG" ? zLow < ref.low : zHigh > ref.high) sweptCount++;
      else break;
    }
    const sweptLiquidity = sweptCount > 0;

    let score = 60;
    if (structure === "CHOCH") score += 10;
    if (!tapped) score += 15;
    if (sweptLiquidity) score += 5 + sweptCount * 5;
    if (score > 100) score = 100;

    zones.push({
      direction: dir,
      kind: dir === "LONG" ? "DEMAND" : "SUPPLY",
      high: zHigh,
      low: zLow,
      mid,
      startIndex: start,
      endIndex: end,
      ts: candles[start].ts,
      displacementIndex: d,
      brokenLevel: brokeUp ? prevHigh : prevLow,
      structure,
      fvg,
      tapped,
      invalidated,
      mitigated: tapped,
      mitigatedIndex,
      sweptLiquidity,
      sweptCount,
      score,
    });
  }

  const unmitigated = zones.filter((z) => !z.tapped && !z.invalidated);
  return {
    zones,
    unmitigated,
    demand: zones.filter((z) => z.kind === "DEMAND"),
    supply: zones.filter((z) => z.kind === "SUPPLY"),
  };
}

/** Fresh untouched zone first; otherwise the freshest tapped zone still valid within its full boundary. */
export function bestZone(candles: Candle[], direction: Direction, options?: ZoneScanOptions): SMCZone | null {
  const { zones } = detectSMCZones(candles, options);
  const matching = zones.filter((z) => z.direction === direction && !z.invalidated);
  if (matching.length === 0) return null;
  return matching.sort((a, b) =>
    Number(a.tapped) - Number(b.tapped) ||
    b.displacementIndex - a.displacementIndex ||
    b.score - a.score,
  )[0];
}