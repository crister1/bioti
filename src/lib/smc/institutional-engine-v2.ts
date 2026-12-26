import type { Candle, Direction } from "./types";

export interface InstitutionalSMCConfig {
  pivotLookback: number;
  minRiskReward: number;
  slBufferPercent: number;
  enforceKillzones: boolean;
  /** Duration of the execution candle; UTC session checks use its close timestamp. */
  candleDurationMs: number;
  structureCandleDurationMs: number;
  /** Absolute volatility/liquidity buffer supplied by the adapter; never used as a trend filter. */
  stopBufferPrice?: number;
}

export interface ConfirmedPivot {
  index: number;
  ts: number;
  /** Timestamp of the candle close that made this pivot knowable. */
  confirmedTs: number;
  price: number;
  kind: "HIGH" | "LOW";
}

export interface InstitutionalOrderBlock {
  direction: Direction;
  high: number;
  low: number;
  ts: number;
  index: number;
  mitigated: boolean;
  invalidated: boolean;
  displacementTs: number;
  /** External-liquidity sweep that anchors this OB's displacement leg. */
  sweepIndex: number;
  /** Confirmed directional FVG completing the same displacement leg. */
  fvgIndex: number;
  /** BOS/CHoCH candle that confirms the displacement leg. */
  structureBreakIndex: number;
}

export interface InstitutionalStructureEvent {
  kind: "BOS" | "CHoCH";
  direction: Direction;
  index: number;
  ts: number;
  level: number;
  close: number;
}

export interface InstitutionalSweep {
  side: "BSL" | "SSL";
  level: number;
  wick: number;
  index: number;
  ts: number;
}

export interface RestingLimitLifecycle {
  status: "ARMED" | "FILLED" | "CANCELLED";
  fillTs?: number;
  fillIndex?: number;
  reason?: string;
}

/** Shared closed-candle order lifecycle used by live engine and backtest. */
export function evaluateRestingLimitLifecycle(candles: Candle[], direction: Direction, entry: number, stopLoss: number, obHigh: number, obLow: number): RestingLimitLifecycle {
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (direction === "LONG" ? c.close < obLow : c.close > obHigh) return { status: "CANCELLED", reason: "Selected order block invalidated by a closed candle before the limit entry filled." };
    if (direction === "LONG" ? c.close <= stopLoss : c.close >= stopLoss) return { status: "CANCELLED", reason: "Structural stop invalidated by a closed candle before the limit entry filled." };
    const entryTouched = c.low <= entry && c.high >= entry;
    const stopTouched = direction === "LONG" ? c.low <= stopLoss : c.high >= stopLoss;
    if (entryTouched && stopTouched) return { status: "CANCELLED", reason: "Ambiguous OHLC path crossed both resting entry and stop; conservatively cancelled." };
    if (entryTouched) return { status: "FILLED", fillTs: c.ts, fillIndex: i };
  }
  return { status: "ARMED" };
}

export interface InstitutionalExecutionOrderBlock {
  direction: Direction;
  high: number;
  low: number;
  ts: number;
  index: number;
  confirmationTs: number;
}

export interface InstitutionalTradePlan {
  direction: Direction;
  /** Original HTF POI; never replaced by the execution-timeframe block. */
  ob: InstitutionalOrderBlock;
  /** Fresh post-tap LTF execution block used only to price the resting entry. */
  executionOb: InstitutionalExecutionOrderBlock;
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp1Source: "OPPOSING_INTERNAL_FVG" | "TWO_R_FALLBACK";
  tp2Ts: number;
  riskReward: number;
  entryTs: number;
  inducement: { level: number; sweptTs: number; pivotTs: number };
  /** Exact external-liquidity sweep that formed this OB's displacement leg. */
  sweptLiquidity: InstitutionalSweep;
  /** Resting limit lifecycle as observed through the latest closed execution candle. */
  executionStatus: "ARMED" | "FILLED";
  fillTs?: number;
}

export interface InstitutionalSMCResult {
  trend: -1 | 0 | 1;
  protectedHigh: ConfirmedPivot | null;
  protectedLow: ConfirmedPivot | null;
  /** Confirmed external HTF dealing range paired with the directional protected swing. */
  externalDealingRange: { high: ConfirmedPivot; low: ConfirmedPivot } | null;
  pivots: ConfirmedPivot[];
  weakHighs: ConfirmedPivot[];
  weakLows: ConfirmedPivot[];
  events: InstitutionalStructureEvent[];
  sweeps: InstitutionalSweep[];
  orderBlocks: InstitutionalOrderBlock[];
  inducement: { level: number; pivotTs: number; sweptTs: number } | null;
  poiTapTs?: number;
  ltfConfirmationTs?: number;
  plan: InstitutionalTradePlan | null;
  authorized: boolean;
  blockedReasons: string[];
}

const DEFAULT_CONFIG: InstitutionalSMCConfig = {
  pivotLookback: 3,
  minRiskReward: 3,
  slBufferPercent: 0.0003,
  enforceKillzones: true,
  candleDurationMs: 0,
  structureCandleDurationMs: 0,
};

function isFiniteCandle(c: Candle): boolean {
  return [c.ts, c.open, c.high, c.low, c.close].every(Number.isFinite) &&
    c.high >= Math.max(c.open, c.close, c.low) &&
    c.low <= Math.min(c.open, c.close, c.high);
}

function pivotAt(candles: Candle[], index: number, radius: number, availableThrough = candles.length - 1): "HIGH" | "LOW" | null {
  if (index - radius < 0 || index + radius > availableThrough || index + radius >= candles.length) return null;
  const candidate = candles[index];
  let isHigh = true;
  let isLow = true;
  for (let offset = 1; offset <= radius; offset++) {
    const left = candles[index - offset];
    const right = candles[index + offset];
    if (candidate.high <= left.high || candidate.high < right.high) isHigh = false;
    if (candidate.low >= left.low || candidate.low > right.low) isLow = false;
  }
  if (isHigh && !isLow) return "HIGH";
  if (isLow && !isHigh) return "LOW";
  return null;
}

function inKillzone(ts: number, candleDurationMs = 0): boolean {
  const date = new Date(ts + candleDurationMs);
  const minute = date.getUTCHours() * 60 + date.getUTCMinutes();
  return (minute >= 7 * 60 && minute < 10 * 60) ||
    (minute >= 12 * 60 && minute < 15 * 60);
}

function bullishFvg(candles: Candle[], index: number): boolean {
  return index >= 2 && candles[index].low > candles[index - 2].high;
}

function bearishFvg(candles: Candle[], index: number): boolean {
  return index >= 2 && candles[index].high < candles[index - 2].low;
}

/**
 * Find the latest directional FVG in the confirmed impulse between the
 * liquidity sweep and the structure-break close. The FVG may form several
 * closed candles before BOS/CHoCH; limiting this search to three candles
 * incorrectly rejects otherwise valid, temporally linked displacement legs.
 */
function displacementFvgForBreak(
  candles: Candle[],
  breakIndex: number,
  sweepIndex: number,
  direction: Direction,
): number {
  // An FVG needs its two left-hand candles after the sweep pivot. Search
  // the entire sweep→break impulse, newest first, without imposing an
  // arbitrary three-candle lookback that truncates valid HTF history.
  const firstCandidate = Math.max(2, sweepIndex + 2);
  for (let index = breakIndex; index >= firstCandidate; index--) {
    const formed = direction === "LONG"
      ? bullishFvg(candles, index)
      : bearishFvg(candles, index);
    if (formed) return index;
  }
  return -1;
}

function lastOpposingCandle(candles: Candle[], endIndex: number, direction: Direction, startIndex = 0): number {
  for (let i = endIndex - 1; i >= Math.max(0, startIndex); i--) {
    const c = candles[i];
    if (direction === "LONG" ? c.close < c.open : c.close > c.open) return i;
  }
  return -1;
}

function confirmedLtfShift(
  candles: Candle[],
  fromTs: number,
  direction: Direction,
  radius: number,
): { confirmation: Candle; executionOb: InstitutionalExecutionOrderBlock } | null {
  // Exclude the POI-tap candle: execution OB formation must begin on a
  // later closed LTF candle, never on the candle that touched the HTF POI.
  const start = candles.findIndex((c) => c.ts > fromTs);
  if (start < 0) return null;
  for (let i = Math.max(start + 1, 1); i < candles.length; i++) {
    const c = candles[i];
    const previous = candles[i - 1];
    const engulfing = direction === "LONG"
      ? c.close > c.open && previous.close < previous.open && c.close > previous.open && c.open <= previous.close
      : c.close < c.open && previous.close > previous.open && c.close < previous.open && c.open >= previous.close;
    let structureBreak = false;
    for (let p = Math.max(start + radius, i - 2 * radius - 2); p < i - radius; p++) {
      const kind = pivotAt(candles, p, radius, i - 1);
      if (direction === "LONG" && kind === "HIGH" && c.close > candles[p].high) structureBreak = true;
      if (direction === "SHORT" && kind === "LOW" && c.close < candles[p].low) structureBreak = true;
    }
    if (!engulfing && !structureBreak) continue;

    // The execution OB must be a new opposing candle formed after the HTF POI
    // tap and before this closed-candle LTF shift. The HTF POI remains untouched.
    const originIndex = lastOpposingCandle(candles, i, direction, start);
    if (originIndex < start) continue;
    const origin = candles[originIndex];
    return {
      confirmation: c,
      executionOb: {
        direction,
        high: origin.high,
        low: origin.low,
        ts: origin.ts,
        index: originIndex,
        confirmationTs: c.ts,
      },
    };
  }
  return null;
}

/**
 * Deterministic, closed-candle SMC state machine.
 * The caller must supply completed candles only; pivots are not visible until their
 * right-hand confirmation candles have closed.
 */
export function evaluateInstitutionalSMC(
  structureCandles: Candle[],
  executionCandles: Candle[] = structureCandles,
  overrides: Partial<InstitutionalSMCConfig> = {},
  precomputedStructure?: InstitutionalSMCResult,
): InstitutionalSMCResult {
  const config = { ...DEFAULT_CONFIG, ...overrides };
  const candles = precomputedStructure ? [] : structureCandles.filter(isFiniteCandle).slice().sort((a, b) => a.ts - b.ts);
  const execution = executionCandles.filter(isFiniteCandle).slice().sort((a, b) => a.ts - b.ts);
  const radius = Math.max(1, Math.floor(config.pivotLookback));
  const pivots: ConfirmedPivot[] = precomputedStructure ? [...precomputedStructure.pivots] : [];
  const weakHighs: ConfirmedPivot[] = precomputedStructure ? [...precomputedStructure.weakHighs] : [];
  const weakLows: ConfirmedPivot[] = precomputedStructure ? [...precomputedStructure.weakLows] : [];
  const events: InstitutionalStructureEvent[] = precomputedStructure ? [...precomputedStructure.events] : [];
  const sweeps: InstitutionalSweep[] = precomputedStructure ? [...precomputedStructure.sweeps] : [];
  const orderBlocks: InstitutionalOrderBlock[] = precomputedStructure
    ? precomputedStructure.orderBlocks.map((ob) => ({ ...ob }))
    : [];
  let protectedHigh: ConfirmedPivot | null = precomputedStructure?.protectedHigh ?? null;
  let protectedLow: ConfirmedPivot | null = precomputedStructure?.protectedLow ?? null;
  let externalDealingRange: InstitutionalSMCResult["externalDealingRange"] =
    precomputedStructure?.externalDealingRange ?? null;
  let trend: -1 | 0 | 1 = precomputedStructure?.trend ?? 0;
  let lastSwingHigh: ConfirmedPivot | null = [...pivots].reverse().find((pivot) => pivot.kind === "HIGH") ?? null;
  let lastSwingLow: ConfirmedPivot | null = [...pivots].reverse().find((pivot) => pivot.kind === "LOW") ?? null;

  // When the matrix HTF stream has not advanced, reuse its confirmed structure
  // snapshot and process only the execution stream below.
  if (!precomputedStructure) {
    let pendingLow: { pivot: ConfirmedPivot; interveningHigh: ConfirmedPivot } | null = null;
    let pendingHigh: { pivot: ConfirmedPivot; interveningLow: ConfirmedPivot } | null = null;
    // External structure is measured from confirmed HTF pivots inside the active
    // dealing-range leg (since the previous external BOS). Internal pivots may
    // still be recorded as liquidity, but cannot independently define protected
    // levels or trigger an external structure break.
    let lastBreakIndex = 0;

    for (let i = 0; i < candles.length; i++) {
      const current = candles[i];
      const confirmedIndex = i - radius;
      if (confirmedIndex >= radius) {
        const kind = pivotAt(candles, confirmedIndex, radius, i);
        if (kind) {
          const pivot: ConfirmedPivot = {
            index: confirmedIndex,
            ts: candles[confirmedIndex].ts,
            confirmedTs: current.ts + config.structureCandleDurationMs,
            price: kind === "HIGH" ? candles[confirmedIndex].high : candles[confirmedIndex].low,
            kind,
          };
          // Capture the prior external boundary BEFORE adding this new pivot.
          // The boundary is the highest/lowest confirmed HTF swing in the current
          // external leg, not the immediately preceding internal pivot.
          const activeLegPivots = pivots.filter((p) => p.index > lastBreakIndex);
          const priorExternalHigh = activeLegPivots
            .filter((p) => p.kind === "HIGH")
            .sort((a, b) => b.price - a.price)[0];
          const priorExternalLow = activeLegPivots
            .filter((p) => p.kind === "LOW")
            .sort((a, b) => a.price - b.price)[0];

          pivots.push(pivot);

          // Keep the active external dealing range synchronized with confirmed
          // HTF continuation extremes. After a bearish external BOS, the next
          // confirmed lower HTF swing low extends the range while the protected
          // high remains its anchor. Bullish continuation is the exact mirror.
          // Never use an unconfirmed wick or an LTF/internal pivot for this edge.
          if (trend === -1 && protectedHigh && externalDealingRange &&
              kind === "LOW" && pivot.index > lastBreakIndex &&
              pivot.price < externalDealingRange.low.price) {
            // Extend the opposing range boundary without relabelling it as a
            // protected LOW. Protected levels are created only by the
            // sweep + intervening-swing body-close sequence below.
            externalDealingRange = { high: protectedHigh, low: pivot };
          } else if (trend === 1 && protectedLow && externalDealingRange &&
              kind === "HIGH" && pivot.index > lastBreakIndex &&
              pivot.price > externalDealingRange.high.price) {
            // Extend the opposing range boundary without relabelling it as a
            // protected HIGH. Protected levels are created only by the
            // sweep + intervening-swing body-close sequence below.
            externalDealingRange = { high: pivot, low: protectedLow };
          }

          if (kind === "HIGH") {
            if (lastSwingHigh) weakHighs.push(pivot);
            if (priorExternalHigh && pivot.price > priorExternalHigh.price) {
              const intervening = [...pivots].reverse().find((p) =>
                p.kind === "LOW" && p.index > priorExternalHigh.index && p.index < pivot.index
              );
              if (intervening) {
                sweeps.push({ side: "BSL", level: priorExternalHigh.price, wick: pivot.price, index: pivot.index, ts: pivot.ts });
                pendingHigh = { pivot, interveningLow: intervening };
              }
            }
            lastSwingHigh = pivot;
          } else {
            if (lastSwingLow) weakLows.push(pivot);
            if (priorExternalLow && pivot.price < priorExternalLow.price) {
              const intervening = [...pivots].reverse().find((p) =>
                p.kind === "HIGH" && p.index > priorExternalLow.index && p.index < pivot.index
              );
              if (intervening) {
                sweeps.push({ side: "SSL", level: priorExternalLow.price, wick: pivot.price, index: pivot.index, ts: pivot.ts });
                pendingLow = { pivot, interveningHigh: intervening };
              }
            }
            lastSwingLow = pivot;
          }
        }
      }

      if (pendingHigh && current.close > pendingHigh.pivot.price) {
        const weakIndex = weakHighs.findIndex((pivot) => pivot.index === pendingHigh!.pivot.index);
        if (weakIndex >= 0) weakHighs.splice(weakIndex, 1);
        pendingHigh = null;
      }
      if (pendingLow && current.close < pendingLow.pivot.price) {
        const weakIndex = weakLows.findIndex((pivot) => pivot.index === pendingLow!.pivot.index);
        if (weakIndex >= 0) weakLows.splice(weakIndex, 1);
        pendingLow = null;
      }

      if (pendingLow && i > pendingLow.pivot.index && current.close > pendingLow.interveningHigh.price) {
        protectedLow = pendingLow.pivot;
        externalDealingRange = { high: pendingLow.interveningHigh, low: pendingLow.pivot };
        const weakIndex = weakLows.findIndex((pivot) => pivot.index === pendingLow!.pivot.index);
        if (weakIndex >= 0) weakLows.splice(weakIndex, 1);
        pendingLow = null;
      }
      if (pendingHigh && i > pendingHigh.pivot.index && current.close < pendingHigh.interveningLow.price) {
        protectedHigh = pendingHigh.pivot;
        externalDealingRange = { high: pendingHigh.pivot, low: pendingHigh.interveningLow };
        const weakIndex = weakHighs.findIndex((pivot) => pivot.index === pendingHigh!.pivot.index);
        if (weakIndex >= 0) weakHighs.splice(weakIndex, 1);
        pendingHigh = null;
      }

      const priorBreakIndex = lastBreakIndex;
      let event: InstitutionalStructureEvent | null = null;
      if (trend === 1 && protectedLow && current.close < protectedLow.price) {
        event = { kind: "CHoCH", direction: "SHORT", index: i, ts: current.ts, level: protectedLow.price, close: current.close };
        trend = -1;
      } else if (trend === -1 && protectedHigh && current.close > protectedHigh.price) {
        event = { kind: "CHoCH", direction: "LONG", index: i, ts: current.ts, level: protectedHigh.price, close: current.close };
        trend = 1;
      } else {
        // A BOS must close beyond the outermost confirmed HTF swing of the active
        // external leg. Smaller internal pivots inside that leg are not BOS levels.
        const legPivots = pivots.filter((pivot) => pivot.index > lastBreakIndex && pivot.index < i);
        const externalHigh = legPivots
          .filter((pivot) => pivot.kind === "HIGH")
          .sort((a, b) => b.price - a.price)[0];
        const externalLow = legPivots
          .filter((pivot) => pivot.kind === "LOW")
          .sort((a, b) => a.price - b.price)[0];

        if (trend >= 0 && externalHigh && current.close > externalHigh.price) {
          event = { kind: "BOS", direction: "LONG", index: i, ts: current.ts, level: externalHigh.price, close: current.close };
          trend = 1;
          // Protected Low is only established by the external SSL-sweep +
          // intervening-swing body-close sequence above. Never substitute the
          // lowest raw candle in the leg: that can be a one-bar/internal extreme.
          const brokenWeakIndex = weakHighs.findIndex((pivot) => pivot.index === externalHigh.index);
          if (brokenWeakIndex >= 0) weakHighs.splice(brokenWeakIndex, 1);
          lastBreakIndex = i;
        } else if (trend <= 0 && externalLow && current.close < externalLow.price) {
          event = { kind: "BOS", direction: "SHORT", index: i, ts: current.ts, level: externalLow.price, close: current.close };
          trend = -1;
          // Protected High follows the mirrored external BSL-sweep sequence;
          // never derive it from a single candle's high.
          const brokenWeakIndex = weakLows.findIndex((pivot) => pivot.index === externalLow.index);
          if (brokenWeakIndex >= 0) weakLows.splice(brokenWeakIndex, 1);
          lastBreakIndex = i;
        }
      }

      if (event) {
        if (event.kind === "CHoCH") {
          // A CHoCH does not create a protected level by itself. The new
          // directional range may only reuse the protected pivot already
          // established by the external-liquidity-sweep + intervening-swing
          // body-close sequence in this active leg. Selecting the highest or
          // lowest convenient pivot here would manufacture institutional
          // structure from an unrelated internal swing.
          const confirmedThrough = current.ts + config.structureCandleDurationMs;
          if (event.direction === "SHORT") {
            const high = protectedHigh;
            const low = externalDealingRange?.low;
            const isSweepAnchoredRange = !!high && !!low &&
              high.index > priorBreakIndex &&
              high.kind === "HIGH" && low.kind === "LOW" &&
              low.index < high.index &&
              high.confirmedTs <= confirmedThrough &&
              low.confirmedTs <= confirmedThrough &&
              externalDealingRange?.high.index === high.index &&
              high.price > low.price;
            externalDealingRange = isSweepAnchoredRange ? { high: high!, low: low! } : null;
          } else {
            const low = protectedLow;
            const high = externalDealingRange?.high;
            const isSweepAnchoredRange = !!low && !!high &&
              low.index > priorBreakIndex &&
              low.kind === "LOW" && high.kind === "HIGH" &&
              high.index > low.index &&
              low.confirmedTs <= confirmedThrough &&
              high.confirmedTs <= confirmedThrough &&
              externalDealingRange?.low.index === low.index &&
              high.price > low.price;
            externalDealingRange = isSweepAnchoredRange ? { high: high!, low: low! } : null;
          }
        }
        events.push(event);
        // Pair the break with a directional external-liquidity sweep and the
        // FVG formed by its displacement leg. The FVG may precede the BOS close;
        // it does not have to form on the exact same candle as the structure event.
        const requiredSweepSide = event.direction === "LONG" ? "SSL" : "BSL";
        // OB discovery is constrained by the active protected pivot from the
        // outset. Do not generate candidates from unrelated sweeps or search
        // for an origin candle on the forbidden side of that structural level.
        const protectedAnchor = event.direction === "LONG" ? protectedLow : protectedHigh;
        const qualifyingSweeps = protectedAnchor
          ? sweeps
              .filter((sweep) => sweep.side === requiredSweepSide &&
                sweep.index === protectedAnchor.index &&
                sweep.index > priorBreakIndex && sweep.index < i)
              .sort((a, b) => b.index - a.index)
          : [];

        let qualifiedOriginIndex = -1;
        let qualifiedSweepIndex = -1;
        let qualifiedFvgIndex = -1;
        for (const sweep of qualifyingSweeps) {
          const fvgIndex = displacementFvgForBreak(candles, i, sweep.index, event.direction);
          if (fvgIndex < 0) continue;

          // The OB is the last opposing candle at or after the sweep and before
          // the FVG's first candle. This ties the origin to the actual impulse,
          // instead of accidentally selecting a later counter candle before BOS.
          const originIndex = lastOpposingCandle(
            candles,
            fvgIndex,
            event.direction,
            sweep.index,
          );
          // Keep explicit provenance for the complete institutional chain:
          // sweep < opposing origin < directional FVG completion. The FVG
          // may complete on the same HTF candle whose close confirms BOS/CHoCH;
          // both become knowable together at that candle close.
          const origin = originIndex >= 0 ? candles[originIndex] : undefined;
          const originRespectsProtectedLevel = !!origin && !!protectedAnchor &&
            (event.direction === "LONG"
              ? origin.low > protectedAnchor.price
              : origin.high < protectedAnchor.price);
          if (originRespectsProtectedLevel &&
              originIndex >= sweep.index && originIndex < fvgIndex && fvgIndex <= i) {
            qualifiedOriginIndex = originIndex;
            qualifiedSweepIndex = sweep.index;
            qualifiedFvgIndex = fvgIndex;
            break;
          }
        }

        if (qualifiedOriginIndex >= 0) {
          const origin = candles[qualifiedOriginIndex];
          const newOb: InstitutionalOrderBlock = {
            direction: event.direction,
            high: origin.high,
            low: origin.low,
            ts: origin.ts,
            index: qualifiedOriginIndex,
            mitigated: false,
            invalidated: false,
            // Candle timestamps are opening times. The HTF BOS/CHoCH is
            // not actionable until this structure candle has closed; using
            // current.ts admitted LTF candles from inside the still-forming
            // HTF candle into IDM-sweep and OB-tap chronology.
            displacementTs: current.ts + config.structureCandleDurationMs,
            sweepIndex: qualifiedSweepIndex,
            fvgIndex: qualifiedFvgIndex,
            structureBreakIndex: i,
          };
          orderBlocks.push(newOb);

          // The qualified HTF OB defines the protected boundary. Preserve the
          // confirmed sweep pivot's chronology/provenance, but align its price
          // and the matching dealing-range edge to the OB's distal boundary.
          // LONG: Protected Low = bullish OB low. SHORT: Protected High = bearish OB high.
          if (event.direction === "LONG" && protectedLow &&
              protectedLow.index === qualifiedSweepIndex) {
            protectedLow = { ...protectedLow, price: newOb.low };
            if (externalDealingRange?.low.index === protectedLow.index) {
              externalDealingRange = { ...externalDealingRange, low: protectedLow };
            }
          } else if (event.direction === "SHORT" && protectedHigh &&
              protectedHigh.index === qualifiedSweepIndex) {
            protectedHigh = { ...protectedHigh, price: newOb.high };
            if (externalDealingRange?.high.index === protectedHigh.index) {
              externalDealingRange = { ...externalDealingRange, high: protectedHigh };
            }
          }
        }
      }

      for (let obIndex = orderBlocks.length - 1; obIndex >= 0; obIndex--) {
        const ob = orderBlocks[obIndex];
        if ((ob.direction === "LONG" && current.close < ob.low) ||
            (ob.direction === "SHORT" && current.close > ob.high)) {
          // Remove an OB from the active POI array only after a candle closes
          // completely through its distal boundary.
          orderBlocks.splice(obIndex, 1);
          continue;
        }
        if (ob.invalidated) continue;
        if (current.ts >= ob.displacementTs && current.low <= ob.high && current.high >= ob.low) ob.mitigated = true;
      }
    }
  }
  const direction: Direction | null = trend === 1 ? "LONG" : trend === -1 ? "SHORT" : null;
  // TP2 is not independently selected from nearby liquidity. It is the
  // directional external boundary of the already-confirmed dealing range.
  // Without that range and its matching protected anchor, there is no TP2.
  const rangeTp2Pivot = direction === "LONG" && externalDealingRange &&
      protectedLow?.price === externalDealingRange.low.price &&
      externalDealingRange.high.kind === "HIGH" &&
      externalDealingRange.high.confirmedTs <= (execution.at(-1)?.ts ?? Number.POSITIVE_INFINITY) + config.candleDurationMs
    ? externalDealingRange.high
    : direction === "SHORT" && externalDealingRange &&
        protectedHigh?.price === externalDealingRange.high.price &&
        externalDealingRange.low.kind === "LOW" &&
        externalDealingRange.low.confirmedTs <= (execution.at(-1)?.ts ?? Number.POSITIVE_INFINITY) + config.candleDurationMs
      ? externalDealingRange.low
      : null;
  // A mitigated HTF block is historical evidence, not a fresh POI.
  // Only fresh, unmitigated blocks may start a new IDM→sweep→tap lifecycle.
  const candidateObs = direction
    ? [...orderBlocks].reverse().filter((ob) =>
        ob.direction === direction && !ob.invalidated && !ob.mitigated)
    : [];
  const hasExternalRange = externalDealingRange != null &&
    externalDealingRange.high.price > externalDealingRange.low.price;
  // The dealing range has one structural definition:
  // LONG  = protected LOW → opposing external HIGH liquidity.
  // SHORT = opposing external LOW liquidity → protected HIGH.
  // The protected boundary and TP2 boundary must be the exact same confirmed
  // pivots; never rebuild either edge independently from internal/LTF swings.
  const rangeIsValid = rangeTp2Pivot != null && externalDealingRange != null &&
    externalDealingRange.high.price > externalDealingRange.low.price &&
    (direction === "LONG"
      ? protectedLow?.price === externalDealingRange.low.price &&
        rangeTp2Pivot.price === externalDealingRange.high.price
      : direction === "SHORT" &&
        protectedHigh?.price === externalDealingRange.high.price &&
        rangeTp2Pivot.price === externalDealingRange.low.price);
  // A SHORT POI must be wholly below its protected HIGH and inside the range.
  // A LONG POI must be wholly above its protected LOW and inside the range.
  // Do not substitute an equilibrium/midpoint test for this protected-level rule.
  const orderedCandidateObs = rangeIsValid && externalDealingRange
    ? candidateObs.filter((ob) => direction === "LONG"
        ? ob.low === protectedLow!.price && ob.high < externalDealingRange!.high.price
        : ob.high === protectedHigh!.price && ob.low > externalDealingRange!.low.price)
    : [];
  const rangeEquilibrium = rangeIsValid && externalDealingRange
    ? externalDealingRange.low.price +
      0.5 * (externalDealingRange.high.price - externalDealingRange.low.price)
    : NaN;
  let activeOb: InstitutionalOrderBlock | undefined;
  let inducement: InstitutionalSMCResult["inducement"] = null;
  let poiTapTs: number | undefined;
  let ltfConfirmationTs: number | undefined;
  let plan: InstitutionalTradePlan | null = null;
  const blockedReasons: string[] = [];

  if (!direction) {
    blockedReasons.push("No confirmed directional BOS/CHoCH.");
  } else if (!candidateObs.length) {
    blockedReasons.push("No valid sweep + displacement + FVG + structure Order Block.");
  } else if (!hasExternalRange) {
    blockedReasons.push("Qualified directional OBs exist, but no confirmed external dealing range is available to validate their location.");
  } else if (!hasExternalRange || !rangeIsValid) {
    blockedReasons.push("No confirmed external dealing range anchored from the protected level to opposing external liquidity.");
  } else if (!orderedCandidateObs.length) {
    blockedReasons.push(direction === "LONG"
      ? "No qualified LONG POI is strictly above the protected LOW and inside the external dealing range."
      : "No qualified SHORT POI is strictly below the protected HIGH and inside the external dealing range.");
  }
  if (orderedCandidateObs.length && execution.length) {
    const equilibrium = rangeIsValid
      ? externalDealingRange!.low.price +
        0.5 * (externalDealingRange!.high.price - externalDealingRange!.low.price)
      : NaN;
    let sawIdmCandidate = false;
    let selectedLifecycle: { ob: InstitutionalOrderBlock; idm: ConfirmedPivot; swept: Candle; tap: Candle } | undefined;

    for (const candidateOb of orderedCandidateObs) {
      const postOb = execution.filter((c) => c.ts >= candidateOb.displacementTs);
      const idmCandidates: ConfirmedPivot[] = [];
      if (rangeIsValid) {
        for (let i = radius; i < execution.length - radius; i++) {
          const kind = pivotAt(execution, i, radius);
          // LONG IDM is a confirmed discount swing LOW; SHORT IDM is a premium swing HIGH.
          if (kind === (direction === "LONG" ? "LOW" : "HIGH")) {
            const price = direction === "LONG" ? execution[i].low : execution[i].high;
            const liesInRequiredArray = direction === "LONG" ? price < equilibrium : price > equilibrium;
            const liesOnPoiFacingSide = direction === "LONG"
              ? price > candidateOb.high
              : price < candidateOb.low;
            if (liesInRequiredArray && liesOnPoiFacingSide &&
                execution[i].ts >= candidateOb.displacementTs) {
              idmCandidates.push({
                index: i,
                ts: execution[i].ts,
                confirmedTs: execution[i + radius].ts + config.candleDurationMs,
                price,
                kind,
              });
            }
          }
        }
      }
      if (!idmCandidates.length) continue;
      sawIdmCandidate = true;
      // The earliest qualifying confirmed IDM is authoritative for this OB.
      // Do not skip a failed/invalid first IDM and silently promote a later
      // swing: that changes the required "first qualifying IDM" chronology.
      const candidate = idmCandidates[0];
      if (candidate) {
        const swept = postOb.find((c) => c.ts >= candidate.confirmedTs &&
          (direction === "LONG" ? c.low < candidate.price : c.high > candidate.price));
        if (swept) {
          // A POI interaction before the IDM pivot is confirmed belongs to an
          // earlier price leg and does not consume this OB. A touch after IDM
          // confirmation but before its sweep invalidates this IDM→sweep→tap chain.
          const touchedBeforeSweep = postOb.some((c) =>
            c.ts >= candidate.confirmedTs &&
            c.ts < swept.ts &&
            c.low <= candidateOb.high &&
            c.high >= candidateOb.low);
          if (!touchedBeforeSweep) {
            const tap = postOb.find((c) =>
              c.ts >= swept.ts && c.low <= candidateOb.high && c.high >= candidateOb.low);
            if (tap) selectedLifecycle = { ob: candidateOb, idm: candidate, swept, tap };
          }
        }
      }
      if (selectedLifecycle) break;
    }

    if (!rangeIsValid) {
      blockedReasons.push("No confirmed external HTF dealing range for Premium/Discount validation.");
    } else if (!sawIdmCandidate) {
      blockedReasons.push("No confirmed inducement swing in the required Premium/Discount array.");
    } else if (!selectedLifecycle) {
      blockedReasons.push("No valid chronology: a confirmed IDM sweep must precede the first unmitigated Order Block tap.");
    } else {
      activeOb = selectedLifecycle.ob;
      const { idm, swept, tap } = selectedLifecycle;
      inducement = { level: idm.price, pivotTs: idm.ts, sweptTs: swept.ts };
      poiTapTs = tap.ts;
      const ltfExecution = confirmedLtfShift(execution, tap.ts, direction, radius);
      if (!ltfExecution) blockedReasons.push("No post-tap LTF execution Order Block and confirmed CHoCH / engulfing shift.");
      else if (config.enforceKillzones && !inKillzone(ltfExecution.confirmation.ts, config.candleDurationMs)) blockedReasons.push("Entry confirmation is outside the London / New York UTC killzones.");
      else {
        const { confirmation, executionOb } = ltfExecution;
        ltfConfirmationTs = confirmation.ts;
        // The LTF execution OB prices the resting limit. The original HTF OB
        // remains the POI for IDM, sweep, tap, provenance and chart display.
        const entry = (executionOb.high + executionOb.low) / 2;
        // Stop risk belongs beyond the exact external-liquidity wick that
        // anchored this OB's displacement leg, not at the OB boundary.
        const sweptLiquidity = sweeps.find((sweep) =>
          sweep.index === activeOb.sweepIndex &&
          sweep.side === (direction === "LONG" ? "SSL" : "BSL"));
        if (!sweptLiquidity) {
          blockedReasons.push("The selected OB has no matching external-liquidity sweep for structural stop anchoring.");
        }
        const stopAnchor = sweptLiquidity?.wick ?? NaN;
        const buffer = Math.max(
          Math.abs(stopAnchor) * Math.max(0, config.slBufferPercent),
          Number.isFinite(config.stopBufferPrice) ? Math.max(0, config.stopBufferPrice!) : 0,
        );
        const stopLoss = direction === "LONG" ? stopAnchor - buffer : stopAnchor + buffer;
        const risk = Math.abs(entry - stopLoss);
        const inCorrectArray = direction === "LONG"
          ? rangeIsValid && entry < equilibrium
          : rangeIsValid && entry > equilibrium;
        if (!inCorrectArray) blockedReasons.push(direction === "LONG"
          ? "Market close is not in discount within the confirmed external dealing range."
          : "Market close is not in premium within the confirmed external dealing range.");
        const tp2Pivot = rangeTp2Pivot && rangeTp2Pivot.confirmedTs <= confirmation.ts + config.candleDurationMs
          ? rangeTp2Pivot
          : undefined;
        if (!sweptLiquidity || !(risk > 0) || !tp2Pivot || (direction === "LONG" ? stopLoss >= entry : stopLoss <= entry)) {
          blockedReasons.push("No valid structural stop or external liquidity TP2.");
        } else if (inCorrectArray) {
          const tp2 = tp2Pivot.price;
          const rr = Math.abs(tp2 - entry) / risk;
          const opposingFvg = findOpposingFvg(execution, entry, tp2, direction, confirmation.ts);
          const twoR = direction === "LONG" ? entry + 2 * risk : entry - 2 * risk;
          const tp1 = opposingFvg ?? (direction === "LONG" ? Math.min(twoR, tp2) : Math.max(twoR, tp2));
          if (rr < config.minRiskReward) {
            blockedReasons.push(`TP2 structural liquidity offers only ${rr.toFixed(2)}R; minimum is ${config.minRiskReward.toFixed(2)}R.`);
          } else {
            // Reconstruct the resting-order lifecycle from closed candles on every
            // evaluation. This keeps live streaming and historical replay causal:
            // confirmation arms the limit; only a later candle can fill it.
            const confirmationIndex = execution.findIndex((c) => c.ts === confirmation.ts);
            const lifecycle = evaluateRestingLimitLifecycle(confirmationIndex >= 0 ? execution.slice(confirmationIndex + 1) : [], direction, entry, stopLoss, executionOb.high, executionOb.low);
            if (lifecycle.status === "CANCELLED") {
              blockedReasons.push(lifecycle.reason ?? "Resting order cancelled.");
            } else {
              plan = {
                direction, entry, stopLoss, tp1, tp2,
                tp1Source: opposingFvg != null ? "OPPOSING_INTERNAL_FVG" : "TWO_R_FALLBACK",
                tp2Ts: tp2Pivot.ts,
                riskReward: rr,
                entryTs: confirmation.ts,
                ob: activeOb,
                executionOb,
                inducement: { level: idm.price, sweptTs: swept.ts, pivotTs: idm.ts },
                sweptLiquidity,
                executionStatus: lifecycle.status === "FILLED" ? "FILLED" : "ARMED",
                fillTs: lifecycle.fillTs,
              };
            }
          }
        }
      }
    }
  } else if (orderedCandidateObs.length) {
    blockedReasons.push("No execution-timeframe candles supplied.");
  }


  return {
    trend, protectedHigh, protectedLow, externalDealingRange, pivots, weakHighs, weakLows,
    events, sweeps, orderBlocks, inducement, poiTapTs, ltfConfirmationTs, plan,
    authorized: plan !== null && blockedReasons.length === 0,
    blockedReasons,
  };
}

function findOpposingFvg(candles: Candle[], entry: number, tp2: number, direction: Direction, beforeTs: number): number | null {
  for (let i = candles.length - 1; i >= 2; i--) {
    if (candles[i].ts > beforeTs) continue;
    const a = candles[i - 2];
    const c = candles[i];
    const midpoint = direction === "LONG"
      ? (c.high < a.low ? (c.high + a.low) / 2 : NaN)
      : (c.low > a.high ? (a.high + c.low) / 2 : NaN);
    if (Number.isFinite(midpoint) && (direction === "LONG" ? midpoint > entry && midpoint < tp2 : midpoint < entry && midpoint > tp2)) return midpoint;
  }
  return null;
}

/** Stateful adapter for websocket feeds; each call is one newly CLOSED candle. */
export class SMCInstitutionalEngine {
  private readonly candles: Candle[] = [];
  private readonly config: InstitutionalSMCConfig;

  constructor(config: Partial<InstitutionalSMCConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  onCandleClose(candle: Candle): InstitutionalSMCResult {
    if (!isFiniteCandle(candle)) throw new Error("Invalid or incomplete candle.");
    const previous = this.candles.at(-1);
    if (previous && candle.ts <= previous.ts) {
      throw new Error("Candles must be supplied once, in strictly increasing timestamp order.");
    }
    this.candles.push(candle);
    return evaluateInstitutionalSMC(this.candles, this.candles, this.config);
  }

  getHistory(): readonly Candle[] {
    return this.candles;
  }

  reset(): void {
    this.candles.length = 0;
  }
}
