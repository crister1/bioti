import type { AnalysisResult, Candle, Direction, Mode, POI, TimeframeMatrix, ChecklistRule } from "./types";
import { atr, slBufferCrypto } from "./atr";
import { buildLiquidityPools, distancePct, findSwings, unsweptPoolsBeyondSL } from "./liquidity";
import { detectCHoCH, detectLatestCHoCH } from "./choch";
import { buildPOI } from "./pois";
import { fibLevel, fibZone, validFibEntry } from "./fib";
import { scoreConfluence, detectCRT, CONFLUENCE_THRESHOLD } from "./confluence";
import { calculateRR } from "./rr";
import { buildTimeframeViews } from "./matrix";
import { resolveBias } from "./bias";
import { detectLiquiditySweep } from "./sweep";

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

/** Pick the best available OB/FVG POI, preferring HTF, then MTF, then LTF. */
function resolvePOI(htf: Candle[], mtf: Candle[], ltf: Candle[], direction: Direction): { poi: POI; origin: string } {
  const tiers: { name: string; candles: Candle[] }[] = [
    { name: "HTF", candles: htf },
    { name: "MTF", candles: mtf },
    { name: "LTF", candles: ltf },
  ];
  for (const t of tiers) {
    if (t.candles.length < 12) continue;
    const poi = buildPOI(t.candles, direction);
    if (poi.status === "VALID_PROTECTED") return { poi, origin: t.name };
  }
  return { poi: buildPOI(ltf, direction), origin: "LTF" };
}

/** Major recent swing high/low used as the TP2 magnet. */
function majorSwingTarget(candles: Candle[], entry: number, direction: Direction): number | null {
  const window = candles.slice(-Math.min(candles.length, 80));
  const { highs, lows } = findSwings(window);
  if (direction === "LONG") {
    const cands = highs.map((i) => window[i].high).filter((p) => p > entry);
    if (cands.length) return Math.max(...cands);
    const hi = Math.max(...window.map((c) => c.high));
    return hi > entry ? hi : null;
  }
  const cands = lows.map((i) => window[i].low).filter((p) => p < entry);
  if (cands.length) return Math.min(...cands);
  const lo = Math.min(...window.map((c) => c.low));
  return lo < entry ? lo : null;
}

export interface ProcessInput {
  symbol: string;
  matrix: TimeframeMatrix;
  mode: Mode;
  ltfCandles: Candle[];
  /** Native MTF candles from the data provider. Falls back to aggregation when absent. */
  mtfCandles?: Candle[];
  /** Native HTF candles from the data provider. Falls back to aggregation when absent. */
  htfCandles?: Candle[];
  volumeMultiplier?: number;
  /**
   * Opposing-hierarchy feed (M5 · 1H · 4H) used only when the selected matrix is the
   * M15 hierarchy. When the two hierarchies disagree and the M5 LTF confirms the CHoCH
   * the M15 LTF is missing, the whole setup is sourced from this hierarchy instead.
   */
  crossHierarchy?: {
    matrix: TimeframeMatrix;
    ltfCandles: Candle[];
    mtfCandles?: Candle[];
    htfCandles?: Candle[];
  };
}

function runPipeline(input: ProcessInput): AnalysisResult {
  const { symbol, matrix, mode, ltfCandles } = input;
  const aggregated = buildTimeframeViews(matrix, ltfCandles);
  // Prefer real provider candles for MTF/HTF — aggregating an LTF stream starves the
  // HTF structure read (e.g. 500 M5 bars => ~10 synthetic 4H bars).
  const views = {
    ltf: ltfCandles,
    mtf: (input.mtfCandles?.length ?? 0) >= 30 ? input.mtfCandles! : aggregated.mtf,
    htf: (input.htfCandles?.length ?? 0) >= 30 ? input.htfCandles! : aggregated.htf,
  };
  const last = ltfCandles.at(-1)!;
  const atr14 = atr(ltfCandles, 14);

  // ---- STEP 1: HTF bias (+ counter-trend exception handler) ----------------
  const bias = resolveBias(views.htf, views.mtf, mode, { mtf: matrix.mtf, htf: matrix.htf });
  const direction = bias.direction;

  const pools = buildLiquidityPools(ltfCandles);

  // ---- STEP 2: POI resolved from the HTF/MTF (never a raw LTF guess) -------
  const { poi, origin: poiOrigin } = resolvePOI(views.htf, views.mtf, ltfCandles, direction);

  // ---- STEP 3: liquidity raid — SAME detector in both modes ---------------
  const sweep = detectLiquiditySweep(ltfCandles, direction);
  const choch = detectCHoCH(ltfCandles, direction, mode);
  // Direction-aware gate: an opposing CHoCH printed AFTER the bias-direction one, while the
  // bias itself has not flipped, cancels the CHoCH tick.
  const latestChoch = detectLatestCHoCH(ltfCandles, mode);
  const opposingChochLive =
    latestChoch.valid &&
    latestChoch.direction !== direction &&
    !(bias.biasBosTs != null && latestChoch.ts != null && bias.biasBosTs > latestChoch.ts);

  // A CHoCH only counts when the LTF confirms it WHILE price is working a valid
  // HTF/MTF Point of Interest — an LTF shift in open space is noise.
  const htfPoiValid = poi.status === "VALID_PROTECTED" && (poiOrigin === "HTF" || poiOrigin === "MTF");
  const poiTolerance = atr14 * 0.5;
  const priceAtPOI =
    last.close >= poi.ob.low - poiTolerance && last.close <= poi.ob.high + poiTolerance;
  const chochQualified = choch.valid && !opposingChochLive && htfPoiValid && priceAtPOI;

  const entryA = poi.fvg?.mid ?? poi.ob.mid;
  const entryB = poi.ob.mid;

  // ---- Stop loss: safest structural extreme + full 1.8x ATR buffer --------
  const obExtreme = direction === "LONG" ? poi.ob.low : poi.ob.high;
  const sweepExtreme = sweep.price;
  const slAnchor = direction === "LONG"
    ? Math.min(obExtreme || Infinity, sweepExtreme ?? Infinity)
    : Math.max(obExtreme || -Infinity, sweepExtreme ?? -Infinity);
  const safeAnchor = Number.isFinite(slAnchor) ? slAnchor : obExtreme;
  const slBuffer = slBufferCrypto(atr14); // 1.8 x ATR
  const stopLoss = direction === "LONG" ? safeAnchor - slBuffer : safeAnchor + slBuffer;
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

  // ---- Targets: TP2 = major recent swing high/low, TP1 = 60% of TP2 -------
  const tp2 = majorSwingTarget(views.mtf.length >= 30 ? views.mtf : ltfCandles, entryB, direction)
    ?? (direction === "LONG" ? bsl : ssl);
  const tp1 = entryB + (tp2 - entryB) * 0.6;

  const unsweptBeyond = unsweptPoolsBeyondSL(pools, stopLoss, direction);
  // Report the SAME metric the checklist enforces: pools beyond SL that are not yet swept.
  const unsweptCount = unsweptBeyond.length;

  // ---- Premium / discount: 0 = swing low, 1 = swing high ------------------
  const fibSource = views.mtf.length >= 30 ? views.mtf : ltfCandles;
  const fibWindow = fibSource.slice(-50);
  const swingHigh = Math.max(...fibWindow.map((c) => c.high));
  const swingLow = Math.min(...fibWindow.map((c) => c.low));
  const fibVal = fibLevel(entryB, swingHigh, swingLow);
  const zone = fibZone(fibVal);
  const fibValid = validFibEntry(entryB, swingHigh, swingLow, direction);

  const volMA5 = ltfCandles.slice(-6, -1).reduce((a, c) => a + c.volume, 0) / 5;
  const volumeOK = last.volume >= volMA5 * (input.volumeMultiplier ?? 1);

  const killzone = detectKillzone(last.ts);

  // Every rule below is IDENTICAL in strict and frequency mode — only CHoCH differs.
  const checklist: ChecklistRule[] = [
    {
      key: "htf_bias",
      label: "HTF Bias Alignment",
      passed: bias.htfBias !== "RANGING" || bias.counterTrendAllowed,
      detail: bias.counterTrendAllowed
        ? `${bias.htfBias} ${matrix.htf} · counter-trend ${direction} unlocked from ${matrix.mtf}`
        : bias.htfBias === "RANGING"
        ? `${bias.htfReason} — no directional mandate`
        : `${bias.htfReason} → ${direction} only`,
    },
    {
      key: "liq_sweep",
      label: direction === "LONG" ? "Liquidity Sweep (SSL raid)" : "Liquidity Sweep (BSL raid)",
      passed: sweep.swept,
      detail: sweep.swept ? sweep.message : "Whales haven't raided the honey pot yet",
    },
    {
      key: "choch",
      label: `CHoCH (LTF @ ${poiOrigin} POI · ${mode})`,
      passed: chochQualified,
      detail: !choch.valid
        ? choch.message
        : opposingChochLive
        ? `LTF CHoCH printed against the ${direction} bias — bias has not flipped yet`
        : !htfPoiValid
        ? "LTF CHoCH printed, but no valid HTF/MTF POI to anchor it"
        : !priceAtPOI
        ? "LTF CHoCH printed away from the HTF POI — waiting for a tap"
        : choch.message,
    },
    {
      key: "loading_zone",
      label: `Loading Zone + Inducement (${poiOrigin} POI)`,
      passed: poi.status === "VALID_PROTECTED",
      detail: poi.inducementPrice
        ? `${poi.label} · IDM ${direction === "LONG" ? "above" : "below"} @ ${poi.inducementPrice.toFixed(4)}`
        : "no protected zone",
    },
    {
      key: "premium_discount",
      label: direction === "LONG" ? "Discount entry (< 0.50 fib)" : "Premium entry (> 0.50 fib)",
      passed: fibValid,
      detail: `Fib ${(fibVal * 100).toFixed(0)}% · ${zone}`,
    },
    { key: "unswept_pools", label: "Un-swept pools beyond SL", passed: unsweptBeyond.length === 0, detail: unsweptBeyond.length === 0 ? "clear" : `${unsweptBeyond.length} pool(s) — close if hit after entry` },
  ];

  const passedCount = checklist.filter((r) => r.passed).length;
  const coreSMCValid = passedCount >= 5 && chochQualified;

  const crtActive = detectCRT(ltfCandles, direction);
  const brActive = chochQualified;
  const confluence = scoreConfluence({
    coreSMCValid,
    sdVolumeBacked: volumeOK && poi.status === "VALID_PROTECTED",
    crtVelocity: crtActive,
    breakoutRetest: brActive,
    horizontalSR: fibValid && atr14 > 0 && Math.abs(entryB - swingLow) / atr14 < 8,
  });

  const rrProfile = calculateRR({
    entry: entryB,
    direction,
    crtActive,
    brActive,
    crtWickExtreme: direction === "LONG" ? Math.min(...ltfCandles.slice(-3).map((c) => c.low)) : Math.max(...ltfCandles.slice(-3).map((c) => c.high)),
    structuralSwing: direction === "LONG" ? poi.ob.low : poi.ob.high,
  });
  // The executed plan always uses the ATR-buffered SL and the swing-based TP2.
  const risk = Math.abs(entryB - stopLoss);
  const rr = {
    ...rrProfile,
    entry: entryB,
    stopLoss,
    tp1,
    tp2,
    rr: risk > 0 ? Math.abs(tp2 - entryB) / risk : 0,
  };

  const failureReasons: string[] = [];
  if (!checklist[0].passed) failureReasons.push(`${matrix.htf} is ranging — the whales haven't picked a side. We wait.`);
  if (!checklist[1].passed) failureReasons.push("The whales haven't raided the honey pot yet. We are staying in the boat.");
  if (!checklist[2].passed) failureReasons.push("CHoCH did not break the pre-raid level");
  if (!fibValid) failureReasons.push(direction === "LONG" ? "Entry not in discount (needs < 0.50 fib)" : "Entry not in premium (needs > 0.50 fib)");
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
    inducement: { price: poi.inducementPrice ?? 0, state: sweep.swept ? "swept" : "pending" },
    tp1,
    tp2,
    bsl,
    ssl,
    bslDistancePct: distancePct(last.close, bsl),
    sslDistancePct: distancePct(last.close, ssl),
    unsweptPools: unsweptCount,
    killzone,
    htfBias: bias.htfBias,
    biasReason: bias.htfReason,
    biasTimeframe: bias.biasTimeframe,
    counterTrendAllowed: bias.counterTrendAllowed,
    counterTrendReason: bias.counterTrendReason,
    fibLevel: fibVal,
    fibZone: zone,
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

/**
 * Public entry point.
 *
 * M15 hierarchy (M15 · 1H · 1D) exception: when the M5 hierarchy (M5 · 1H · 4H) is running
 * in the OPPOSITE direction, price is at/just touched the M15 POI, the M15 LTF has no CHoCH
 * but the M5 LTF confirms one in the M5-hierarchy direction — the entire setup (OB, entries,
 * SL, TPs, pools, score) is sourced from the M5 hierarchy and the CHoCH row passes.
 */
export function processSMCStream(input: ProcessInput): AnalysisResult {
  const base = runPipeline({ ...input, crossHierarchy: undefined });
  const cross = input.crossHierarchy;
  if (!cross || input.matrix.ltf !== "M15" || cross.ltfCandles.length < 60) return base;

  const crossRes = runPipeline({
    symbol: input.symbol,
    matrix: cross.matrix,
    mode: input.mode,
    ltfCandles: cross.ltfCandles,
    mtfCandles: cross.mtfCandles,
    htfCandles: cross.htfCandles,
    volumeMultiplier: input.volumeMultiplier,
  });

  const opposite = crossRes.direction !== base.direction;
  const baseTolerance = base.atr14 * 0.5;
  const atBasePOI =
    base.poi.status === "VALID_PROTECTED" &&
    base.currentPrice >= base.poi.ob.low - baseTolerance &&
    base.currentPrice <= base.poi.ob.high + baseTolerance;
  const m15ChochMissing = !base.choch.valid;
  const m5ChochConfirmed = crossRes.choch.valid && crossRes.choch.direction === crossRes.direction;

  if (!(opposite && atBasePOI && m15ChochMissing && m5ChochConfirmed)) return base;

  const note = `M15 hierarchy is ${base.direction} but the ${cross.matrix.ltf} hierarchy confirmed a ${crossRes.direction} CHoCH at the M15 POI — setup sourced from ${cross.matrix.ltf} · ${cross.matrix.mtf} · ${cross.matrix.htf}.`;
  const checklist = crossRes.checklist.map((r) =>
    r.key === "choch"
      ? { ...r, passed: true, detail: `${cross.matrix.ltf} LTF CHoCH confirmed at the M15 POI` }
      : r,
  );

  return {
    ...crossRes,
    // Keep the user's selected matrix on the card; the override banner explains the source.
    matrix: input.matrix,
    checklist,
    hierarchyOverride: {
      active: true,
      sourceMatrix: `${cross.matrix.ltf} · ${cross.matrix.mtf} · ${cross.matrix.htf}`,
      note,
    },
  };
}