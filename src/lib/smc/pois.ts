import type { Candle, Direction, POI, OrderBlock, FairValueGap } from "./types";
import { bestZone, detectSMCZones, type SMCZone } from "./zones";
import { detectSupplyDemandZones, type SupplyDemandZone } from "./supply-demand";
import { detectBreakersAndIFVG } from "./institutional-zones";
import type { BreakerBlock, InstitutionalOB } from "./institutional-types";

/**
 * Institutional Order Block — sourced from the zones engine: displacement with a body-close
 * BOS/CHoCH, a 3-candle FVG from the expansion leg, and forward wick freshness.
 *
 * A zone remains valid after taps and is invalidated only by a source-timeframe candle close
 * strictly beyond its far boundary (below the full range for bullish, above for bearish).
 */
function zoneFor(candles: Candle[], direction: Direction): SMCZone | null {
  return bestZone(candles, direction);
}


/**
 * Return every valid structural OB candidate for the requested direction.
 * Unlike detectOrderBlock(), this does not collapse the candidate set to one
 * preferred zone. Taps remain eligible; only source-timeframe boundary
 * invalidation removes a candidate. Execution consumption is handled elsewhere.
 */
export function detectOrderBlocks(candles: Candle[], direction: Direction): SMCZone[] {
  return detectSMCZones(candles).zones.filter(
    (zone) => zone.direction === direction && !zone.invalidated,
  );
}

export interface MitigationBlock {
  id: string;
  direction: Direction;
  high: number;
  low: number;
  mid: number;
  ts: number;
  origin: SMCZone;
  firstMitigatedAtTs: number;
  retestedAtTs: number;
  firstMitigationIndex: number;
  retestIndex: number;
}

/**
 * A Mitigation Block is a still-valid structural OB that has already been
 * mitigated, price has subsequently left the full zone, and price later
 * returns to it. Its original wick-to-wick boundaries and direction are kept.
 * The return visit is a separate POI family; it does not consume the origin OB.
 */
export function detectMitigationBlocks(candles: Candle[], direction: Direction): MitigationBlock[] {
  const blocks: MitigationBlock[] = [];
  for (const zone of detectOrderBlocks(candles, direction)) {
    let firstMitigationIndex = -1;
    let leftAfterMitigation = false;
    let retestIndex = -1;

    for (let i = zone.displacementIndex + 1; i < candles.length; i++) {
      const c = candles[i];
      if (direction === "LONG" ? c.close < zone.low : c.close > zone.high) break;
      const intersects = c.low <= zone.high && c.high >= zone.low;

      if (firstMitigationIndex < 0) {
        if (intersects) firstMitigationIndex = i;
        continue;
      }
      if (!intersects) {
        leftAfterMitigation = true;
        continue;
      }
      if (leftAfterMitigation) {
        retestIndex = i;
        break;
      }
    }

    if (firstMitigationIndex < 0 || retestIndex < 0) continue;
    blocks.push({
      id: `MB_${direction}_${zone.ts}_${candles[retestIndex].ts}`,
      direction,
      high: zone.high,
      low: zone.low,
      mid: zone.mid,
      ts: zone.ts,
      origin: zone,
      firstMitigatedAtTs: candles[firstMitigationIndex].ts,
      retestedAtTs: candles[retestIndex].ts,
      firstMitigationIndex,
      retestIndex,
    });
  }
  return blocks;
}

function passesBoundaryInvalidation(candles: Candle[], zone: SMCZone, direction: Direction): boolean {
  for (let j = zone.endIndex + 1; j < candles.length; j++) {
    const c = candles[j];
    if (direction === "LONG" ? c.close < zone.low : c.close > zone.high) return false;
  }
  return true;
}

export function detectOrderBlock(candles: Candle[], direction: Direction): OrderBlock | null {
  const z = zoneFor(candles, direction);
  if (!z || !passesBoundaryInvalidation(candles, z, direction)) return null;
  return { high: z.high, low: z.low, mid: z.mid, direction, ts: z.ts };
}

export interface IndependentFVG {
  id: string;
  direction: Direction;
  high: number;
  low: number;
  mid: number;
  startIndex: number;
  formationIndex: number;
  ts: number;
  tapped: boolean;
  firstTapIndex?: number;
  invalidated: boolean;
  invalidationIndex?: number;
}

/**
 * Detect every closed three-candle FVG independently of an Order Block.
 * A later wick intersection records a tap; only a source-timeframe close
 * strictly beyond the far boundary invalidates the gap. Taps do not consume it.
 */
export function detectFVGs(candles: Candle[], direction: Direction): IndependentFVG[] {
  const gaps: IndependentFVG[] = [];
  for (let i = 2; i < candles.length; i++) {
    const first = candles[i - 2];
    const third = candles[i];
    const high = direction === "LONG" ? third.low : first.low;
    const low = direction === "LONG" ? first.high : third.high;
    if (!(high > low) || !Number.isFinite(high) || !Number.isFinite(low)) continue;

    let tapped = false;
    let firstTapIndex: number | undefined;
    let invalidated = false;
    let invalidationIndex: number | undefined;
    for (let j = i + 1; j < candles.length; j++) {
      const candle = candles[j];
      if (!tapped && candle.low <= high && candle.high >= low) {
        tapped = true;
        firstTapIndex = j;
      }
      if (direction === "LONG" ? candle.close < low : candle.close > high) {
        invalidated = true;
        invalidationIndex = j;
        break;
      }
    }

    gaps.push({
      id: `FVG_${direction}_${third.ts}`,
      direction,
      high,
      low,
      mid: (high + low) / 2,
      startIndex: i - 2,
      formationIndex: i,
      ts: third.ts,
      tapped,
      firstTapIndex,
      invalidated,
      invalidationIndex,
    });
  }
  return gaps;
}

export function detectFVG(candles: Candle[], direction: Direction): FairValueGap | null {
  for (let i = candles.length - 2; i > 2; i--) {
    const a = candles[i - 1];
    const c = candles[i + 1];
    if (direction === "LONG" && c.low > a.high) return { high: c.low, low: a.high, mid: (c.low + a.high) / 2, direction, ts: candles[i].ts };
    if (direction === "SHORT" && c.high < a.low) return { high: a.low, low: c.high, mid: (a.low + c.high) / 2, direction, ts: candles[i].ts };
  }
  return null;
}

/**
 * Inducement = the FIRST internal structural pullback pivot (3-bar fractal) printed inside the
 * expansion leg after the displacement candle. LONG → first internal swing low above the OB;
 * SHORT → first internal swing high below the OB.
 */
function internalInducement(candles: Candle[], zone: SMCZone, direction: Direction): number | undefined {
  for (let i = zone.displacementIndex + 1; i < candles.length - 1; i++) {
    const p = candles[i - 1], c = candles[i], n = candles[i + 1];
    if (direction === "LONG") {
      if (c.low < p.low && c.low < n.low && c.low > zone.high) return c.low;
    } else if (c.high > p.high && c.high > n.high && c.high < zone.low) return c.high;
  }
  return undefined;
}

export function buildPOI(candles: Candle[], direction: Direction): POI {
  const label = direction === "LONG" ? "Protected Low" : "Protected High";
  const z = zoneFor(candles, direction);
  if (!z || !passesBoundaryInvalidation(candles, z, direction)) {
    return { ob: { high: 0, low: 0, mid: 0, direction, ts: 0 }, status: "PENDING", label };
  }
  const ob: OrderBlock = { high: z.high, low: z.low, mid: z.mid, direction, ts: z.ts };
  const fvg: FairValueGap = { high: z.fvg.high, low: z.fvg.low, mid: (z.fvg.high + z.fvg.low) / 2, direction, ts: candles[z.fvg.index]?.ts ?? z.ts };
  const inducementPrice = internalInducement(candles, z, direction);
  return { ob, fvg, status: "VALID_PROTECTED", label, inducementPrice };
}

/** Candidate records for independently detected structural POI families.
 * This is a discovery-only collection: it does not select, qualify, consume, or execute a POI.
 */
export type StructuralPOICandidate =
  | { id: string; kind: "ORDER_BLOCK"; direction: Direction; high: number; low: number; ts: number; zone: SMCZone }
  | { id: string; kind: "MITIGATION_BLOCK"; direction: Direction; high: number; low: number; ts: number; block: MitigationBlock }
  | { id: string; kind: "FVG"; direction: Direction; high: number; low: number; ts: number; gap: IndependentFVG }
  | { id: string; kind: "SUPPLY_DEMAND"; direction: Direction; high: number; low: number; ts: number; zone: SupplyDemandZone }
  | { id: string; kind: "BREAKER_BLOCK"; direction: Direction; high: number; low: number; ts: number; block: BreakerBlock };

/** Collect all currently valid structural OB and standalone FVG candidates.
 * Tapped candidates remain present; invalidated candidates are excluded.
 */
export function detectStructuralPOICandidates(
  candles: Candle[],
  direction: Direction,
  failedOrderBlocks: InstitutionalOB[] = [],
): StructuralPOICandidate[] {
  const orderBlocks: StructuralPOICandidate[] = detectOrderBlocks(candles, direction).map((zone) => ({
    id: `OB_${direction}_${zone.ts}_${zone.startIndex}`,
    kind: "ORDER_BLOCK",
    direction,
    high: zone.high,
    low: zone.low,
    ts: zone.ts,
    zone,
  }));
  const mitigationBlocks: StructuralPOICandidate[] = detectMitigationBlocks(candles, direction).map((block) => ({
    id: block.id,
    kind: "MITIGATION_BLOCK",
    direction,
    high: block.high,
    low: block.low,
    ts: block.ts,
    block,
  }));
  const supplyDemand: StructuralPOICandidate[] = detectSupplyDemandZones(candles, direction)
    .filter((zone) => !zone.invalidated)
    .map((zone) => ({
      id: zone.id,
      kind: "SUPPLY_DEMAND",
      direction,
      high: zone.high,
      low: zone.low,
      ts: zone.ts,
      zone,
    }));
  const breakers: StructuralPOICandidate[] = detectBreakersAndIFVG(candles, direction, failedOrderBlocks).breakers.map((block) => ({
    id: block.id,
    kind: "BREAKER_BLOCK",
    direction,
    high: block.high,
    low: block.low,
    ts: block.flippedAtTs,
    block,
  }));
  const fvgs: StructuralPOICandidate[] = detectFVGs(candles, direction)
    .filter((gap) => !gap.invalidated)
    .map((gap) => ({
      id: gap.id,
      kind: "FVG",
      direction,
      high: gap.high,
      low: gap.low,
      ts: gap.ts,
      gap,
    }));
  return [...orderBlocks, ...mitigationBlocks, ...fvgs, ...supplyDemand, ...breakers].sort((a, b) => a.ts - b.ts || a.kind.localeCompare(b.kind));
}
