import type { Candle, Direction } from "./types";

/**
 * Closed-candle institutional structure state machine.
 *
 * The caller MUST pass only completed candles, in ascending timestamp order.
 * No current/forming candle is read. A pivot at i is not observable until
 * i + pivotRadius has closed.
 */
export type StructureEventKind = "BOS" | "CHoCH";
export interface ConfirmedPivot {
  index: number;
  confirmedAt: number;
  ts: number;
  price: number;
  side: "HIGH" | "LOW";
}
export interface ProtectedSwing {
  pivot: ConfirmedPivot;
  confirmedAt: number;
  breakLevel: number;
  breakTs: number;
}
export interface InstitutionalOrderBlock {
  direction: Direction;
  high: number;
  low: number;
  ts: number;
  index: number;
  fvg: { high: number; low: number; ts: number };
  liquiditySweepTs: number;
  mitigated: boolean;
  invalidated: boolean;
  firstTapTs?: number;
  inducement?: { price: number; ts: number; sweptAt?: number };
}
export interface StructureEvent {
  kind: StructureEventKind;
  direction: Direction;
  index: number;
  ts: number;
  brokenLevel: number;
  protectedLevel?: number;
}
export interface InstitutionalStateMachineResult {
  trend: Direction | null;
  protectedHigh?: ProtectedSwing;
  protectedLow?: ProtectedSwing;
  weakHighs: ConfirmedPivot[];
  weakLows: ConfirmedPivot[];
  events: StructureEvent[];
  orderBlocks: InstitutionalOrderBlock[];
  latestBullishFvg?: { high: number; low: number; ts: number };
  latestBearishFvg?: { high: number; low: number; ts: number };
}
export interface InstitutionalExecutionPlan {
  eligible: boolean;
  reason: string;
  direction: Direction;
  entry?: number;
  stopLoss?: number;
  tp1?: number;
  tp2?: number;
  rr?: number;
  killzone: "LONDON" | "NEW_YORK" | "OFF";
  orderBlockTs?: number;
  inducementPrice?: number;
  inducementSweepTs?: number;
  poiTapTs?: number;
  confirmationTs?: number;
}
export interface InstitutionalStateMachineOptions {
  pivotRadius?: number;
  direction: Direction;
  /** Optional absolute tick/pip buffer. Defaults to a small price-scaled epsilon. */
  stopBuffer?: number;
  /** A caller can provide the latest closed execution timestamp for killzone gating. */
  executionTs?: number;
}

const validCandle = (c: Candle) =>
  Number.isFinite(c.ts) && Number.isFinite(c.open) && Number.isFinite(c.high) &&
  Number.isFinite(c.low) && Number.isFinite(c.close) &&
  c.high >= Math.max(c.open, c.close, c.low) &&
  c.low <= Math.min(c.open, c.close, c.high);

function confirmedPivots(candles: Candle[], radius: number): ConfirmedPivot[] {
  const pivots: ConfirmedPivot[] = [];
  for (let i = radius; i < candles.length - radius; i++) {
    let high = true;
    let low = true;
    for (let d = 1; d <= radius; d++) {
      if (candles[i - d].high >= candles[i].high || candles[i + d].high > candles[i].high) high = false;
      if (candles[i - d].low <= candles[i].low || candles[i + d].low < candles[i].low) low = false;
    }
    const confirmedAt = i + radius;
    if (high) pivots.push({ index: i, confirmedAt, ts: candles[i].ts, price: candles[i].high, side: "HIGH" });
    if (low) pivots.push({ index: i, confirmedAt, ts: candles[i].ts, price: candles[i].low, side: "LOW" });
  }
  return pivots.sort((a, b) => a.confirmedAt - b.confirmedAt || a.index - b.index);
}

function isBullFvg(c: Candle[], i: number): boolean {
  return i >= 2 && c[i].low > c[i - 2].high;
}
function isBearFvg(c: Candle[], i: number): boolean {
  return i >= 2 && c[i].high < c[i - 2].low;
}
function killzoneAt(ts: number): "LONDON" | "NEW_YORK" | "OFF" {
  const d = new Date(ts);
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (m >= 7 * 60 && m < 10 * 60) return "LONDON";
  if (m >= 12 * 60 && m < 15 * 60) return "NEW_YORK";
  return "OFF";
}

/**
 * Reconstructs structure chronologically. Protected swings require both a
 * genuine prior-pivot sweep and a later body-close through the intervening
 * opposite pivot. Swings that never complete that sequence remain weak pools.
 */
export function runInstitutionalStateMachine(
  input: Candle[],
  options: Pick<InstitutionalStateMachineOptions, "pivotRadius"> = {},
): InstitutionalStateMachineResult {
  const candles = input.filter(validCandle);
  for (let i = 1; i < candles.length; i++) {
    if (candles[i].ts <= candles[i - 1].ts) throw new Error("Candles must be strictly timestamp-ascending.");
  }
  const radius = Math.max(1, Math.floor(options.pivotRadius ?? 2));
  const pivots = confirmedPivots(candles, radius);
  const result: InstitutionalStateMachineResult = {
    trend: null, weakHighs: [], weakLows: [], events: [], orderBlocks: [],
  };
  let pivotCursor = 0;
  const highs: ConfirmedPivot[] = [];
  const lows: ConfirmedPivot[] = [];
  const pendingLow: Array<{ pivot: ConfirmedPivot; prior: ConfirmedPivot; intervening: ConfirmedPivot }> = [];
  const pendingHigh: Array<{ pivot: ConfirmedPivot; prior: ConfirmedPivot; intervening: ConfirmedPivot }> = [];
  const sweeps: Array<{ side: "HIGH" | "LOW"; ts: number; index: number; level: number; extreme: number }> = [];
  let lastBullBreak = -1;
  let lastBearBreak = -1;
  let lastSwingHigh: ConfirmedPivot | undefined;
  let lastSwingLow: ConfirmedPivot | undefined;

  for (let i = 0; i < candles.length; i++) {
    const candle = candles[i];
    while (pivotCursor < pivots.length && pivots[pivotCursor].confirmedAt <= i) {
      const p = pivots[pivotCursor++];
      if (p.side === "HIGH") {
        const previous = highs.at(-1);
        if (previous && p.price > previous.price) {
          const between = highs.filter(x => x.index > previous.index && x.index < p.index).at(-1);
          if (between) pendingHigh.push({ pivot: p, prior: previous, intervening: between });
        }
        highs.push(p);
        lastSwingHigh = p;
      } else {
        const previous = lows.at(-1);
        if (previous && p.price < previous.price) {
          const between = highs.filter(x => x.index > previous.index && x.index < p.index).at(-1);
          if (between) pendingLow.push({ pivot: p, prior: previous, intervening: between });
        }
        lows.push(p);
        lastSwingLow = p;
      }
    }

    // A confirmed swing wick that breaches the previous same-side swing is a raid.
    const priorLow = lows.length >= 2 ? lows[lows.length - 2] : undefined;
    const priorHigh = highs.length >= 2 ? highs[highs.length - 2] : undefined;
    if (priorLow && candle.low < priorLow.price && candle.close >= priorLow.price) {
      sweeps.push({ side: "LOW", ts: candle.ts, index: i, level: priorLow.price, extreme: candle.low });
    }
    if (priorHigh && candle.high > priorHigh.price && candle.close <= priorHigh.price) {
      sweeps.push({ side: "HIGH", ts: candle.ts, index: i, level: priorHigh.price, extreme: candle.high });
    }

    // Protected low: sweep of an earlier low, then body close above the intervening high.
    for (let n = pendingLow.length - 1; n >= 0; n--) {
      const candidate = pendingLow[n];
      if (i <= candidate.pivot.confirmedAt) continue;
      if (candle.close < candidate.pivot.price) { pendingLow.splice(n, 1); continue; }
      if (candle.close > candidate.intervening.price) {
        result.protectedLow = {
          pivot: candidate.pivot, confirmedAt: i,
          breakLevel: candidate.intervening.price, breakTs: candle.ts,
        };
        pendingLow.splice(n, 1);
      }
    }
    // Protected high: sweep of an earlier high, then body close below the intervening low.
    for (let n = pendingHigh.length - 1; n >= 0; n--) {
      const candidate = pendingHigh[n];
      if (i <= candidate.pivot.confirmedAt) continue;
      if (candle.close > candidate.pivot.price) { pendingHigh.splice(n, 1); continue; }
      if (candle.close < candidate.intervening.price) {
        result.protectedHigh = {
          pivot: candidate.pivot, confirmedAt: i,
          breakLevel: candidate.intervening.price, breakTs: candle.ts,
        };
        pendingHigh.splice(n, 1);
      }
    }

    // Full candle-body close beyond a confirmed swing is the only BOS/CHoCH trigger.
    if (lastSwingHigh && i > lastSwingHigh.confirmedAt && candle.close > lastSwingHigh.price) {
      const priorTrend = result.trend;
      const kind: StructureEventKind = priorTrend === "SHORT" ? "CHoCH" : "BOS";
      let lowest = i;
      const from = Math.max(0, lastBullBreak + 1);
      for (let j = from; j <= i; j++) if (candles[j].low < candles[lowest].low) lowest = j;
      result.trend = "LONG";
      result.events.push({ kind, direction: "LONG", index: i, ts: candle.ts, brokenLevel: lastSwingHigh.price,
        protectedLevel: candles[lowest].low });
      if (kind === "BOS") {
        result.protectedLow = {
          pivot: { index: lowest, confirmedAt: i, ts: candles[lowest].ts, price: candles[lowest].low, side: "LOW" },
          confirmedAt: i, breakLevel: lastSwingHigh.price, breakTs: candle.ts,
        };
      }
      lastBullBreak = i;
      lastSwingHigh = undefined;
    } else if (lastSwingLow && i > lastSwingLow.confirmedAt && candle.close < lastSwingLow.price) {
      const priorTrend = result.trend;
      const kind: StructureEventKind = priorTrend === "LONG" ? "CHoCH" : "BOS";
      let highest = i;
      const from = Math.max(0, lastBearBreak + 1);
      for (let j = from; j <= i; j++) if (candles[j].high > candles[highest].high) highest = j;
      result.trend = "SHORT";
      result.events.push({ kind, direction: "SHORT", index: i, ts: candle.ts, brokenLevel: lastSwingLow.price,
        protectedLevel: candles[highest].high });
      if (kind === "BOS") {
        result.protectedHigh = {
          pivot: { index: highest, confirmedAt: i, ts: candles[highest].ts, price: candles[highest].high, side: "HIGH" },
          confirmedAt: i, breakLevel: lastSwingLow.price, breakTs: candle.ts,
        };
      }
      lastBearBreak = i;
      lastSwingLow = undefined;
    }

    if (isBullFvg(candles, i)) result.latestBullishFvg = { high: candle.low, low: candles[i - 2].high, ts: candle.ts };
    if (isBearFvg(candles, i)) result.latestBearishFvg = { high: candles[i - 2].low, low: candle.high, ts: candle.ts };

    // An OB is born only when the same closed impulse confirms sweep + FVG + structure.
    const event = result.events.at(-1);
    const bullishFvg = isBullFvg(candles, i);
    const bearishFvg = isBearFvg(candles, i);
    if (event?.index === i && event.direction === "LONG" && bullishFvg) {
      const sweep = sweeps.filter(s => s.side === "LOW" && s.index <= i && s.index >= Math.max(0, i - 3)).at(-1);
      const origin = sweep ? findLastOppositeCandle(candles, sweep.index, i, "LONG") : -1;
      if (sweep && origin >= 0) result.orderBlocks.push(makeOb(candles, origin, i, "LONG", sweep.ts, { high: candle.low, low: candles[i - 2].high, ts: candle.ts }));
    } else if (event?.index === i && event.direction === "SHORT" && bearishFvg) {
      const sweep = sweeps.filter(s => s.side === "HIGH" && s.index <= i && s.index >= Math.max(0, i - 3)).at(-1);
      const origin = sweep ? findLastOppositeCandle(candles, sweep.index, i, "SHORT") : -1;
      if (sweep && origin >= 0) result.orderBlocks.push(makeOb(candles, origin, i, "SHORT", sweep.ts, { high: candles[i - 2].low, low: candle.high, ts: candle.ts }));
    }

    // A completed candle that trades into an active OB marks its first mitigation.
    for (const ob of result.orderBlocks) {
      if (ob.invalidated || ob.mitigated || i <= ob.index) continue;
      if (candle.high >= ob.low && candle.low <= ob.high) {
        ob.mitigated = true;
        ob.firstTapTs = candle.ts;
      }
      if (ob.direction === "LONG" ? candle.close < ob.low : candle.close > ob.high) ob.invalidated = true;
    }
  }

  const protectedHighIndex = result.protectedHigh?.pivot.index ?? -1;
  const protectedLowIndex = result.protectedLow?.pivot.index ?? -1;
  result.weakHighs = highs.filter(p => p.index !== protectedHighIndex);
  result.weakLows = lows.filter(p => p.index !== protectedLowIndex);
  return result;
}

function findLastOppositeCandle(c: Candle[], from: number, to: number, direction: Direction): number {
  for (let i = to - 1; i >= from; i--) {
    if (direction === "LONG" ? c[i].close < c[i].open : c[i].close > c[i].open) return i;
  }
  return -1;
}
function makeOb(
  candles: Candle[], index: number, born: number, direction: Direction, liquiditySweepTs: number,
  fvg: { high: number; low: number; ts: number },
): InstitutionalOrderBlock {
  return {
    direction, high: candles[index].high, low: candles[index].low,
    ts: candles[index].ts, index, fvg, liquiditySweepTs, mitigated: false, invalidated: false,
  };
}

/**
 * Builds an execution decision from a validated HTF OB and closed LTF candles.
 * IDM must be swept before the first POI tap; the LTF body-close shift must
 * occur after that tap. A missing condition always returns eligible=false.
 */
export function buildInstitutionalExecutionPlan(
  htfCandles: Candle[],
  ltfCandles: Candle[],
  options: InstitutionalStateMachineOptions,
): InstitutionalExecutionPlan {
  const direction = options.direction;
  const htf = runInstitutionalStateMachine(htfCandles);
  const ts = options.executionTs ?? ltfCandles.at(-1)?.ts ?? htfCandles.at(-1)?.ts ?? 0;
  const killzone = killzoneAt(ts);
  const fail = (reason: string): InstitutionalExecutionPlan => ({ eligible: false, reason, direction, killzone });
  if (killzone === "OFF") return fail("Outside London (07:00–10:00 UTC) and New York (12:00–15:00 UTC) killzones.");
  const ob = [...htf.orderBlocks].reverse().find(x => x.direction === direction && !x.invalidated && !x.mitigated);
  if (!ob) return fail("No active, unmitigated sweep + FVG + BOS/CHoCH order block.");
  const pivots = confirmedPivots(htfCandles.filter(validCandle), 2);
  const obIndex = htfCandles.findIndex(c => c.ts === ob.ts);
  const idm = pivots.filter(p => p.index > obIndex && (direction === "LONG"
    ? p.side === "LOW" && p.price > ob.high
    : p.side === "HIGH" && p.price < ob.low)).at(-1);
  if (!idm) return fail("No confirmed internal inducement swing on the correct side of the order block.");
  const idmSweepIndex = ltfCandles.findIndex(c => direction === "LONG" ? c.low < idm.price : c.high > idm.price);
  if (idmSweepIndex < 0) return fail("Inducement has not been swept.");
  const poiTapIndex = ltfCandles.findIndex((c, i) => i > idmSweepIndex && c.low <= ob.high && c.high >= ob.low);
  if (poiTapIndex < 0) return fail("Waiting for the post-inducement order-block tap.");
  const ltfPivots = confirmedPivots(ltfCandles, 2);
  const shift = ltfPivots.find(p => p.index > poiTapIndex && p.confirmedAt < ltfCandles.length &&
    (direction === "LONG" ? p.side === "HIGH" : p.side === "LOW") &&
    ltfCandles.slice(p.confirmedAt + 1).some(c => direction === "LONG" ? c.close > p.price : c.close < p.price));
  if (!shift) return fail("Waiting for a confirmed LTF body-close CHoCH after the POI tap.");
  const confirmationIndex = ltfCandles.findIndex((c, i) => i > shift.confirmedAt &&
    (direction === "LONG" ? c.close > shift.price : c.close < shift.price));
  if (confirmationIndex < 0) return fail("LTF structure shift is not body-close confirmed.");
  const entry = (ob.high + ob.low) / 2;
  const buffer = options.stopBuffer ?? Math.max(Number.EPSILON * Math.max(1, Math.abs(entry)) * 16, Math.abs(entry) * 1e-8);
  const stopAnchor = direction === "LONG" ? (htf.protectedLow?.pivot.price ?? ob.low) : (htf.protectedHigh?.pivot.price ?? ob.high);
  const stopLoss = direction === "LONG" ? stopAnchor - buffer : stopAnchor + buffer;
  const risk = Math.abs(entry - stopLoss);
  if (!(risk > 0) || (direction === "LONG" ? stopLoss >= entry : stopLoss <= entry)) return fail("Invalid structural stop geometry.");
  const weakTargets = direction === "LONG" ? htf.weakHighs.map(p => p.price) : htf.weakLows.map(p => p.price);
  const currentSwingTarget = direction === "LONG"
    ? Math.max(...htfCandles.map(c => c.high))
    : Math.min(...htfCandles.map(c => c.low));
  const externalCandidates = weakTargets.filter(p => direction === "LONG" ? p > entry : p < entry);
  const tp2 = direction === "LONG"
    ? Math.min(...[...externalCandidates, currentSwingTarget].filter(p => p > entry))
    : Math.max(...[...externalCandidates, currentSwingTarget].filter(p => p < entry));
  if (!Number.isFinite(tp2)) return fail("No valid external liquidity target beyond entry.");
  const rr = Math.abs(tp2 - entry) / risk;
  if (rr < 3) return fail(`External-liquidity reward is ${rr.toFixed(2)}R; minimum is 3.00R.`);
  const opposingFvg = direction === "LONG" ? htf.latestBearishFvg : htf.latestBullishFvg;
  const twoR = direction === "LONG" ? entry + 2 * risk : entry - 2 * risk;
  const fvgTarget = opposingFvg ? (opposingFvg.high + opposingFvg.low) / 2 : undefined;
  const tp1Candidates = [fvgTarget, twoR].filter((p): p is number => p != null && Number.isFinite(p) &&
    (direction === "LONG" ? p > entry && p < tp2 : p < entry && p > tp2));
  const tp1 = direction === "LONG" ? Math.min(...tp1Candidates) : Math.max(...tp1Candidates);
  if (!Number.isFinite(tp1)) return fail("No valid TP1 target at opposing internal FVG or 1:2R.");
  const confirmationTs = ltfCandles[confirmationIndex].ts;
  return {
    eligible: true, reason: "HTF OB + pre-tap IDM raid + post-tap LTF body-close CHoCH + killzone + RR≥3.",
    direction, entry, stopLoss, tp1, tp2, rr, killzone,
    orderBlockTs: ob.ts, inducementPrice: idm.price, inducementSweepTs: ltfCandles[idmSweepIndex].ts,
    poiTapTs: ltfCandles[poiTapIndex].ts, confirmationTs,
  };
}
