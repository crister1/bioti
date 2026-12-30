import type { Candle, Direction, POI, OrderBlock, FairValueGap } from "./types";
import { detectSMCZones, type SMCZone } from "./zones";
import type { StructuralLevel } from "./institutional";
import { findBestInducementForPOI } from "./idm";

/**
 * Institutional Order Block — sourced from the zones engine: displacement with a body-close
 * BOS/CHoCH, a 3-candle FVG from the expansion leg, and forward wick freshness.
 *
 * Rule 6 (Invalidation / Mean Threshold) still applies: the zone is discarded the moment a
 * later candle CLOSES past the 50% body midpoint (below for bullish, above for bearish).
 */
/**
 * Rule 6 is the hard invalidation. A wick tap/mitigation alone must not erase
 * the primary POI while the IDM → sweep → retap sequence is still developing.
 */
function passesRule6(candles: Candle[], zone: SMCZone, direction: Direction): boolean {
  for (let j = zone.endIndex + 1; j < candles.length; j++) {
    const c = candles[j];
    if (direction === "LONG" ? c.close < zone.mid : c.close > zone.mid) return false;
  }
  return true;
}

/**
 * Select the canonical protected POI, not the highest-scoring unrelated zone.
 * The OB must physically contain the canonical protected price. When several
 * zones overlap it, bind to the OB origin nearest that protected swing; later
 * wick mitigation does not change its identity. Rule 6-invalidated zones are
 * excluded before ranking, so a stale top candidate cannot hide a valid one.
 */
export function selectProtectedPOIZone(
  candles: Candle[],
  zones: SMCZone[],
  direction: Direction,
  protectedLevel?: StructuralLevel,
): SMCZone | null {
  if (!protectedLevel || protectedLevel.side !== (direction === "LONG" ? "LOW" : "HIGH")) return null;
  const anchored = zones
    .filter((z) => z.direction === direction)
    .filter((z) => z.low <= protectedLevel.price && protectedLevel.price <= z.high)
    .filter((z) => passesRule6(candles, z, direction));
  if (!anchored.length) return null;
  return anchored.sort((a, b) =>
    Math.abs(a.ts - protectedLevel.ts) - Math.abs(b.ts - protectedLevel.ts) ||
    b.score - a.score ||
    b.displacementIndex - a.displacementIndex,
  )[0];
}

function zoneFor(
  candles: Candle[],
  direction: Direction,
  protectedLevel?: StructuralLevel,
  // Retained for API compatibility with matrix callers. Canonical anchoring is
  // always enforced by selectProtectedPOIZone; this flag does not relax it.
  _requireOriginIndexAnchor = false,
): SMCZone | null {
  return selectProtectedPOIZone(candles, detectSMCZones(candles).zones, direction, protectedLevel);
}

export function detectOrderBlock(
  candles: Candle[],
  direction: Direction,
  protectedLevel?: StructuralLevel,
  requireOriginIndexAnchor = false,
): OrderBlock | null {
  const z = zoneFor(candles, direction, protectedLevel, requireOriginIndexAnchor);
  if (!z || !passesRule6(candles, z, direction)) return null;
  return { high: z.high, low: z.low, mid: z.mid, direction, ts: z.ts };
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
function internalInducement(candles: Candle[], zone: SMCZone, direction: Direction) {
  const selected = findBestInducementForPOI(
    candles,
    { top: zone.high, bottom: zone.low },
    zone.displacementIndex,
    direction,
    2,
  );
  if (!selected) return undefined;
  const nextAfterConfirmation = candles[selected.index + 3];
  const lastInterval = candles.length > 1
    ? candles[candles.length - 1].ts - candles[candles.length - 2].ts
    : 0;
  const availableTs = nextAfterConfirmation?.ts ??
    candles[selected.index + 2].ts + Math.max(0, lastInterval);
  return { ...selected, availableTs };
}

export function buildPOI(
  candles: Candle[],
  direction: Direction,
  protectedLevel?: StructuralLevel,
  requireOriginIndexAnchor = false,
): POI {
  const label = direction === "LONG" ? "Protected Low" : "Protected High";
  const z = zoneFor(candles, direction, protectedLevel, requireOriginIndexAnchor);
  if (!z || !passesRule6(candles, z, direction)) {
    return { ob: { high: 0, low: 0, mid: 0, direction, ts: 0 }, status: "PENDING", label };
  }
  const ob: OrderBlock = { high: z.high, low: z.low, mid: z.mid, direction, ts: z.ts };
  const fvg: FairValueGap = { high: z.fvg.high, low: z.fvg.low, mid: (z.fvg.high + z.fvg.low) / 2, direction, ts: candles[z.fvg.index]?.ts ?? z.ts };
  const inducement = internalInducement(candles, z, direction);
  return {
    ob, fvg, status: "VALID_PROTECTED", label,
    inducementPrice: inducement?.price,
    inducementIndex: inducement?.index,
    inducementAvailableTs: inducement?.availableTs,
    inducementIsEqual: inducement?.isEqualLows,
    inducementDistanceToPoiPercent: inducement?.distanceToPoiPercent,
  };
}
