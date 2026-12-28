// BIÓTI — Headless Premium/Discount Array Matrix engine.
// Pure, isolated, side-effect-free. Does not touch existing engine modules.
import type { Candle } from "./types";
import { fibRatio } from "./fib";

export type PDArrayType = "Breaker" | "Mitigation" | "OrderBlock" | "FVG" | "VolumeGap" | "Cluster";

export interface PDArray {
  id: string;
  type: PDArrayType;
  priority: number;
  upperBound: number;
  lowerBound: number;
  midpoint: number;
  isMitigated: boolean;
  isValidated: boolean;
}

export interface DealingRangeState {
  highestHigh: number;
  lowestLow: number;
  equilibrium: number;
  currentFibLevel: number;
  marketCondition: "PREMIUM" | "DISCOUNT" | "EQUILIBRIUM";
  activeArrays: PDArray[];
}

export interface InducementState {
  price: number;
  side: "high" | "low";
  index: number;
  isSwept: boolean;
}

export interface PDEngineOptions {
  swingStrength?: number; // fractal pivot radius (default 3)
  volumeMultiplier?: number; // default 1.5
  volumePeriod?: number; // default 20
  displacementAtrMult?: number; // body >= k * ATR (default 1.2)
  atrPeriod?: number; // default 14
  equilibriumTolerance?: number; // fib-space band treated as EQ (default 1e-4)
  oteLevel?: number; // deep zone threshold (default 0.79 / 0.21)
  /** Explicit directional dealing range. When supplied, this range is authoritative. */
  dealingRange?: {
    protectedLevel: number;
    externalRange: number;
    direction: "LONG" | "SHORT";
  };
}

export interface PDEngineResult {
  state: DealingRangeState;
  inducement: InducementState | null;
  lastStructureEvent: { kind: "BOS" | "MSS"; direction: "bull" | "bear"; index: number } | null;
  signals: {
    premiumArraysEnabled: boolean;
    discountArraysEnabled: boolean;
    inOTE: boolean;
    priceInsideArray: PDArray | null;
    clusterCount: number;
  };
}

const PRIORITY: Record<PDArrayType, number> = {
  Breaker: 1, Mitigation: 2, OrderBlock: 3, FVG: 4, VolumeGap: 5, Cluster: 0,
};

/* ---------- numeric helpers ---------- */
function decimalsOf(n: number): number {
  if (!Number.isFinite(n) || n === 0) return 8;
  const mag = Math.floor(Math.log10(Math.abs(n)));
  return Math.min(12, Math.max(2, 6 - mag)); // ~7 significant digits
}
function roundTo(n: number, d: number): number {
  const f = 10 ** d;
  return Math.round((n + Number.EPSILON * Math.sign(n)) * f) / f;
}
const gt = (a: number, b: number, eps: number) => a - b > eps;
const lt = (a: number, b: number, eps: number) => b - a > eps;
const isValidCandle = (c: Candle) =>
  Number.isFinite(c.open) && Number.isFinite(c.high) && Number.isFinite(c.low) &&
  Number.isFinite(c.close) && c.high >= c.low;

function atrSeries(c: Candle[], p: number): Float64Array {
  const out = new Float64Array(c.length);
  let sum = 0;
  for (let i = 0; i < c.length; i++) {
    const pc = i > 0 ? c[i - 1].close : c[i].close;
    const tr = Math.max(c[i].high - c[i].low, Math.abs(c[i].high - pc), Math.abs(c[i].low - pc));
    if (i < p) { sum += tr; out[i] = sum / (i + 1); }
    else out[i] = (out[i - 1] * (p - 1) + tr) / p;
  }
  return out;
}
function volSma(c: Candle[], p: number): Float64Array {
  const out = new Float64Array(c.length);
  let sum = 0;
  for (let i = 0; i < c.length; i++) {
    sum += c[i].volume || 0;
    if (i >= p) sum -= c[i - p].volume || 0;
    out[i] = i >= p - 1 ? sum / p : 0; // 0 => insufficient history
  }
  return out;
}

interface Pivot { index: number; price: number; kind: "high" | "low" }
function pivots(c: Candle[], k: number): Pivot[] {
  const out: Pivot[] = [];
  for (let i = k; i < c.length - k; i++) {
    let isH = true, isL = true;
    for (let j = 1; j <= k && (isH || isL); j++) {
      if (c[i - j].high >= c[i].high || c[i + j].high > c[i].high) isH = false;
      if (c[i - j].low <= c[i].low || c[i + j].low < c[i].low) isL = false;
    }
    if (isH) out.push({ index: i, price: c[i].high, kind: "high" });
    if (isL) out.push({ index: i, price: c[i].low, kind: "low" });
  }
  return out;
}

/* ---------- engine ---------- */
export function runPDArrayEngine(input: Candle[], opts: PDEngineOptions = {}): PDEngineResult | null {
  const candles = input.filter(isValidCandle);
  const k = opts.swingStrength ?? 3;
  if (candles.length < k * 2 + 5) return null;
  const volMult = opts.volumeMultiplier ?? 1.5;
  const dispK = opts.displacementAtrMult ?? 1.2;
  const eqTol = opts.equilibriumTolerance ?? 1e-4;
  const ote = opts.oteLevel ?? 0.79;

  const last = candles[candles.length - 1];
  const dp = decimalsOf(last.close);
  const eps = Math.max(10 ** -(dp + 1), Math.abs(last.close) * 1e-10);
  const r = (n: number) => roundTo(n, dp);

  const atr = atrSeries(candles, opts.atrPeriod ?? 14);
  const vma = volSma(candles, opts.volumePeriod ?? 20);
  const piv = pivots(candles, k);

  const isDisplacement = (i: number) => {
    const c = candles[i];
    const body = Math.abs(c.close - c.open);
    const volOk = vma[i] > 0 ? (c.volume || 0) >= volMult * vma[i] - eps : false;
    return body >= dispK * atr[i] && volOk;
  };
  // allow volume confirmation anywhere in a 3-candle displacement sequence
  const displacementSeq = (i: number) => {
    for (let j = Math.max(0, i - 2); j <= i; j++) if (isDisplacement(j)) return true;
    return false;
  };

  /* --- 1. Structure walk: body-close breaks of confirmed pivots --- */
  let lastHigh: Pivot | null = null, lastLow: Pivot | null = null;
  let trend: "bull" | "bear" | null = null;
  let event: PDEngineResult["lastStructureEvent"] = null;
  let anchorHigh: Pivot | null = null, anchorLow: Pivot | null = null;
  let pIdx = 0;
  const breaks: { index: number; dir: "bull" | "bear"; level: Pivot }[] = [];

  for (let i = 0; i < candles.length; i++) {
    while (pIdx < piv.length && piv[pIdx].index + k <= i) {
      const p = piv[pIdx++];
      if (p.kind === "high") lastHigh = p; else lastLow = p;
    }
    const c = candles[i];
    if (lastHigh && gt(c.close, lastHigh.price, eps) && c.close > c.open && i > lastHigh.index) {
      const kind = trend === "bear" ? "MSS" : "BOS";
      trend = "bull";
      event = { kind, direction: "bull", index: i };
      breaks.push({ index: i, dir: "bull", level: lastHigh });
      // leg low = lowest low between broken high and break candle
      let lo = lastHigh.index;
      for (let j = lastHigh.index; j <= i; j++) if (candles[j].low < candles[lo].low) lo = j;
      anchorLow = { index: lo, price: candles[lo].low, kind: "low" };
      anchorHigh = null;
      lastHigh = null;
    } else if (lastLow && lt(c.close, lastLow.price, eps) && c.close < c.open && i > lastLow.index) {
      const kind = trend === "bull" ? "MSS" : "BOS";
      trend = "bear";
      event = { kind, direction: "bear", index: i };
      breaks.push({ index: i, dir: "bear", level: lastLow });
      let hi = lastLow.index;
      for (let j = lastLow.index; j <= i; j++) if (candles[j].high > candles[hi].high) hi = j;
      anchorHigh = { index: hi, price: candles[hi].high, kind: "high" };
      anchorLow = null;
      lastLow = null;
    }
  }

  // Complete the open side of the dealing range with the running leg extreme.
  const lastBreak = breaks[breaks.length - 1];
  const from = lastBreak ? Math.min(lastBreak.level.index, anchorLow?.index ?? anchorHigh?.index ?? 0) : 0;
  let hiIdx = from, loIdx = from;
  for (let j = from; j < candles.length; j++) {
    if (candles[j].high > candles[hiIdx].high) hiIdx = j;
    if (candles[j].low < candles[loIdx].low) loIdx = j;
  }
  const structuralHigh = anchorHigh?.price ?? candles[hiIdx].high;
  const structuralLow = anchorLow?.price ?? candles[loIdx].low;
  const explicitRange = opts.dealingRange;
  if (explicitRange && (
    !Number.isFinite(explicitRange.protectedLevel) ||
    !Number.isFinite(explicitRange.externalRange) ||
    (explicitRange.direction === "LONG"
      ? explicitRange.externalRange <= explicitRange.protectedLevel
      : explicitRange.externalRange >= explicitRange.protectedLevel)
  )) return null;
  // Directional institutional range: protected level is the origin and the external
  // range boundary (the exact TP2 price) is the opposing endpoint.
  const H = explicitRange
    ? (explicitRange.direction === "LONG" ? explicitRange.externalRange : explicitRange.protectedLevel)
    : structuralHigh;
  const L = explicitRange
    ? (explicitRange.direction === "LONG" ? explicitRange.protectedLevel : explicitRange.externalRange)
    : structuralLow;
  const span = H - L;
  const eq = r((H + L) / 2);
  const fib = span > eps ? Math.min(1.5, Math.max(-0.5, fibRatio(last.close, H, L))) : 0.5;
  const fibR = roundTo(fib, 6);
  const cond: DealingRangeState["marketCondition"] =
    Math.abs(fibR - 0.5) <= eqTol ? "EQUILIBRIUM" : fibR > 0.5 ? "PREMIUM" : "DISCOUNT";

  /* --- 2. Inducement: first internal pullback pivot inside current leg --- */
  let inducement: InducementState | null = null;
  if (lastBreak) {
    const wantKind = lastBreak.dir === "bull" ? "low" : "high";
    const internal = pivots(candles.slice(lastBreak.index), 1)
      .find((p) => p.kind === wantKind);
    if (internal) {
      const idx = internal.index + lastBreak.index;
      let swept = false;
      for (let j = idx + 2; j < candles.length && !swept; j++) {
        swept = wantKind === "low" ? lt(candles[j].low, internal.price, eps) : gt(candles[j].high, internal.price, eps);
      }
      inducement = { price: r(internal.price), side: wantKind, index: idx, isSwept: swept };
    }
  }

  /* --- 3. Array detection --- */
  const arrays: (PDArray & { dir: "bull" | "bear"; born: number; swept: boolean })[] = [];
  const mk = (type: PDArrayType, up: number, lo: number, dir: "bull" | "bear", born: number, swept = false, validated = true) => {
    const u = r(Math.max(up, lo)), l = r(Math.min(up, lo));
    if (u - l <= eps) return;
    arrays.push({
      id: `${type}-${dir}-${candles[born].ts}`, type, priority: PRIORITY[type],
      upperBound: u, lowerBound: l, midpoint: r((u + l) / 2),
      isMitigated: false, isValidated: validated, dir, born, swept,
    });
  };

  // Order blocks: from each validated structure break, last opposite candle sequence before displacement.
  for (const b of breaks) {
    if (!displacementSeq(b.index)) continue; // volume/displacement gateway
    const bull = b.dir === "bull";
    let j = b.index - 1;
    while (j > 0 && (bull ? candles[j].close >= candles[j].open : candles[j].close <= candles[j].open)) j--;
    if (j < 0) continue;
    let s = j;
    while (s - 1 >= 0 && (bull ? candles[s - 1].close < candles[s - 1].open : candles[s - 1].close > candles[s - 1].open)) s--;
    const seq = candles.slice(s, j + 1);
    const open = seq[0].open;
    const extreme = bull ? Math.min(...seq.map((c) => c.low)) : Math.max(...seq.map((c) => c.high));
    // liquidity sweep: OB sequence took out a prior pivot on its side
    const prior = piv.filter((p) => p.index < s && p.kind === (bull ? "low" : "high")).pop();
    const swept = !!prior && (bull ? extreme < prior.price : extreme > prior.price);
    // Bounding box: open → mean threshold of the full candle range.
    const mean = (extreme + open) / 2;
    mk("OrderBlock", bull ? open : mean, bull ? mean : open, b.dir, j, swept);
  }

  // FVGs and volume gaps.
  for (let i = 2; i < candles.length; i++) {
    const a = candles[i - 2], m = candles[i - 1], c = candles[i];
    if (gt(c.low, a.high, eps) && m.close > m.open) mk("FVG", c.low, a.high, "bull", i - 1);
    else if (lt(c.high, a.low, eps) && m.close < m.open) mk("FVG", a.low, c.high, "bear", i - 1);
    const p = candles[i - 1];
    const pBodyHi = Math.max(p.open, p.close), pBodyLo = Math.min(p.open, p.close);
    const cBodyHi = Math.max(c.open, c.close), cBodyLo = Math.min(c.open, c.close);
    if (gt(cBodyLo, pBodyHi, eps)) mk("VolumeGap", cBodyLo, pBodyHi, "bull", i);
    else if (lt(cBodyHi, pBodyLo, eps)) mk("VolumeGap", pBodyLo, cBodyHi, "bear", i);
  }

  /* --- 4. Forward state mutation & GC --- */
  const alive: typeof arrays = [];
  for (const a of arrays) {
    let dead = false;
    for (let j = a.born + 1; j < candles.length && !dead; j++) {
      const cl = candles[j].close;
      if (a.type === "OrderBlock") {
        const broken = a.dir === "bull" ? lt(cl, a.lowerBound, eps) : gt(cl, a.upperBound, eps);
        if (broken && displacementSeq(j)) {
          a.type = a.swept ? "Breaker" : "Mitigation";
          a.priority = PRIORITY[a.type];
          a.dir = a.dir === "bull" ? "bear" : "bull"; // polarity flips
          a.id = `${a.type}-${a.dir}-${candles[a.born].ts}`;
        } else if (broken) dead = true;
      } else if (a.type === "FVG" || a.type === "VolumeGap") {
        dead = a.dir === "bull" ? !gt(cl, a.lowerBound, eps) : !lt(cl, a.upperBound, eps);
      } else {
        // Breaker/Mitigation invalidation: close through far side
        dead = a.dir === "bull" ? lt(cl, a.lowerBound, eps) : gt(cl, a.upperBound, eps);
      }
    }
    if (dead) { a.isMitigated = true; continue; }
    // bound inside dealing range
    if (a.upperBound < L - eps || a.lowerBound > H + eps) continue;
    alive.push(a);
  }

  // Zone gating: premium → bearish arrays above EQ, discount → bullish arrays below EQ.
  const zoneOk = (a: (typeof alive)[number]) =>
    cond === "PREMIUM" ? a.dir === "bear" && a.upperBound > eq
    : cond === "DISCOUNT" ? a.dir === "bull" && a.lowerBound < eq
    : true;
  const gated = alive.filter(zoneOk);

  // Overlap solver: OB ∩ FVG → Cluster.
  const clusters: PDArray[] = [];
  const obs = gated.filter((a) => a.type === "OrderBlock");
  const fvgs = gated.filter((a) => a.type === "FVG");
  for (const o of obs) for (const f of fvgs) {
    if (o.dir !== f.dir) continue;
    const up = Math.min(o.upperBound, f.upperBound), lo = Math.max(o.lowerBound, f.lowerBound);
    if (up - lo <= eps) continue;
    clusters.push({
      id: `Cluster-${o.id}-${f.id}`, type: "Cluster", priority: 0,
      upperBound: r(up), lowerBound: r(lo), midpoint: r((up + lo) / 2),
      isMitigated: false, isValidated: o.isValidated && f.isValidated,
    });
  }

  const strip = ({ dir: _d, born: _b, swept: _s, ...rest }: (typeof alive)[number]): PDArray => rest;
  const activeArrays = [...clusters, ...gated.map(strip)].sort((x, y) =>
    x.priority - y.priority || Math.abs(x.midpoint - last.close) - Math.abs(y.midpoint - last.close));

  const priceInside = activeArrays.find((a) => last.close >= a.lowerBound - eps && last.close <= a.upperBound + eps) ?? null;

  return {
    state: {
      highestHigh: r(H), lowestLow: r(L), equilibrium: eq,
      currentFibLevel: fibR, marketCondition: cond, activeArrays,
    },
    inducement,
    lastStructureEvent: event,
    signals: {
      premiumArraysEnabled: cond === "PREMIUM",
      discountArraysEnabled: cond === "DISCOUNT",
      inOTE: cond === "PREMIUM" ? fibR >= ote : cond === "DISCOUNT" ? fibR <= 1 - ote : false,
      priceInsideArray: priceInside,
      clusterCount: clusters.length,
    },
  };
}
