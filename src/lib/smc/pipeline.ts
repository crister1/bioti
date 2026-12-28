import type { AnalysisResult, Candle, Direction, Mode, POI, TimeframeMatrix, ChecklistRule } from "./types";
import { atr } from "./atr";
import { buildLiquidityPools, distancePct, findSwings, unsweptPoolsBeyondSL } from "./liquidity";
import { detectCHoCH, detectLatestCHoCH } from "./choch";
import { buildPOI } from "./pois";
import { fibLevel, fibZone, validFibEntry } from "./fib";
import { runPDArrayEngine } from "./pdArrayEngine";
import { resolveMatrixPD, getChecklistTargetTimeframe } from "./pdMatrixResolver";
import { scoreConfluence } from "./confluence";
import { calculateRR } from "./rr";
import { buildTimeframeViews } from "./matrix";
import { resolveBias } from "./bias";
import { detectLiquiditySweep } from "./sweep";
import { applyTwoTierBtcConfluence, buildBTCMacroState, type HierarchyType } from "./twoTierBtcConfluence";
import type { BTCCandles } from "./btc-context";
import {
  evaluateScob, evaluateSetup1, evaluateSetup2, estimatedSpread, latestZone, pushedThrough, riskBuffer,
  validateProtectedLevels, type POITrack, type SetupModel, type SetupState,
} from "./institutional";
import { idmTrackingTimeframes } from "./matrix";

/**
 * POI-specific HTF/MTF directional gate.
 * Decisional: HTF and MTF must both support the trade direction.
 * Extreme: a directional HTF bias is sufficient; MTF may disagree or be unavailable.
 * If HTF is ranging, retain the existing MTF-governed fallback for either track.
 * The explicit counter-trend unlock remains authoritative.
 */
export function passesPoiBiasAlignment(
  track: POITrack,
  htfBias: "LONG" | "SHORT" | "RANGING",
  mtfBias: "LONG" | "SHORT" | "RANGING" | undefined,
  direction: Direction,
  counterTrendAllowed = false,
): boolean {
  if (counterTrendAllowed) return true;
  if (htfBias === "RANGING") return mtfBias === direction;
  if (htfBias !== direction) return false;
  return track === "EXTREME" || mtfBias === direction;
}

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

/**
 * Did price actually WORK the POI?
 *
 * A POI tap is a wick interaction, not a closing price. Requiring the latest close to sit
 * inside an HTF order block is effectively never true (the HTF zone is only touched for a
 * handful of LTF candles), which silently killed every CHoCH confirmation. We therefore
 * test whether ANY candle in the confirmation window traded through the zone.
 */
function findPOITapIndex(candles: Candle[], poi: POI, tolerance: number, fromIndex = 0): number | null {
  if (poi.ob.high <= 0 && poi.ob.low <= 0) return null;
  const lo = poi.ob.low - tolerance;
  const hi = poi.ob.high + tolerance;
  const start = Math.max(0, Math.min(fromIndex, candles.length));
  for (let i = start; i < candles.length; i++) {
    const c = candles[i];
    if (c.high >= lo && c.low <= hi) return i;
  }
  return null;
}

function tappedPOI(candles: Candle[], poi: POI, tolerance: number, fromIndex: number): boolean {
  return findPOITapIndex(candles, poi, tolerance, fromIndex) != null;
}
export interface PipelineProfileDiagnostics {
  stageMs: Record<string, number>;
  stageCalls: Record<string, number>;
}

export interface PipelineOptimizationCache {
  feedIds: WeakMap<Candle[], number>;
  nextFeedId: number;
  values: Map<string, { lengths: string; value: unknown }>;
  hits: number;
  misses: number;
}

export function createPipelineOptimizationCache(): PipelineOptimizationCache {
  return { feedIds: new WeakMap(), nextFeedId: 1, values: new Map(), hits: 0, misses: 0 };
}

function memoized<T>(
  input: ProcessInput,
  operation: string,
  feeds: Candle[][],
  params: string,
  compute: () => T,
): T {
  const cache = input.optimizationCache;
  // Only provider-owned prefix arrays are stable and append-only. Aggregated fallback views
  // are rebuilt per evaluation and are deliberately not retained in this cache.
  if (!cache || !feeds.every((feed) => feed === input.mtfCandles || feed === input.htfCandles)) return compute();
  const ids = feeds.map((feed) => {
    let id = cache.feedIds.get(feed);
    if (id == null) { id = cache.nextFeedId++; cache.feedIds.set(feed, id); }
    return id;
  });
  const key = `${operation}|${ids.join(",")}|${params}`;
  const lengths = feeds.map((feed) => feed.length).join(",");
  const previous = cache.values.get(key);
  if (previous?.lengths === lengths) { cache.hits++; return previous.value as T; }
  cache.misses++;
  const value = compute();
  // Keep only the newest closed-prefix result for each operation/feed combination.
  cache.values.set(key, { lengths, value });
  return value;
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
  /**
   * Overrides the tradable direction while KEEPING the hierarchy's own bias read intact.
   * Used by the M15 cross-hierarchy override: the M5 hierarchy stays (for example) bullish,
   * but only bearish setups are generated from its candles.
   */
  forcedDirection?: Direction;
  /**
   * Require price to remain within 3x ATR of the OB mean. Both live analysis and backtests
   * use this executable-reach gate so historical setups cannot be created far from entry.
   * The backtester separately evaluates the first eligible candle and subsequent limit fills.
   */
  requirePoiReach?: boolean;
  /** BTC candles (micro=LTF, inter=MTF, macro=HTF of this matrix), CLOSED up to the same cutoff. Altcoins only. */
  btc?: BTCCandles;
  /** Still-forming LTF bar (Candle 3 live ticks for the 3-Bar SCOB). Never used for structure. */
  formingCandle?: Candle;
  /** Asset class — drives the estimated bid/ask spread buffer. */
  assetType?: string;
  /** Optional forensic timings. Never read by strategy decisions. */
  profileDiagnostics?: PipelineProfileDiagnostics;
  /** Per-backtest memoization for immutable closed-feed prefixes. */
  optimizationCache?: PipelineOptimizationCache;
}

const HIERARCHY_BY_MATRIX: Record<TimeframeMatrix["name"], HierarchyType> = {
  A: "SCALP_1H_15M_1M",
  B: "INTRADAY_4H_1H_5M",
  C: "INTRADAY_4H_1H_5M",
  D: "SWING_1D_1H_15M",
};

/** 14-day relative volume approximated from the LTF stream: last 24h volume vs. the daily average of the prior window (≤14 days). */
function relativeVolume14d(candles: Candle[]): number {
  if (candles.length < 20) return 1;
  const lastTs = candles[candles.length - 1].ts;
  const dayMs = 86_400_000;
  const start = lastTs - 15 * dayMs;
  let recent = 0;
  let prior = 0;
  let firstPriorTs = Infinity;
  for (let i = candles.length - 1; i >= 0; i--) {
    const c = candles[i];
    if (c.ts < start) break;
    const v = Number.isFinite(c.volume) ? c.volume : 0;
    if (c.ts > lastTs - dayMs) recent += v;
    else { prior += v; firstPriorTs = c.ts; }
  }  if (!Number.isFinite(firstPriorTs) || prior <= 0) {
    // Not enough history for a daily comparison: last 20 bars vs. series average.
    const n = candles.length;
    let all = 0; let last = 0;
    for (let i = 0; i < n; i++) { all += candles[i].volume || 0; if (i >= n - 20) last += candles[i].volume || 0; }
    const avg = all / n;
    return avg > 0 ? last / 20 / avg : 1;
  }
  const priorDays = Math.max(1 / 24, (lastTs - dayMs - firstPriorTs) / dayMs);
  const recentDays = Math.min(1, (lastTs - Math.max(firstPriorTs, lastTs - dayMs)) / dayMs) || 1;
  return recent / recentDays / (prior / priorDays);
}

function applyBtcModifier(res: AnalysisResult, input: ProcessInput): AnalysisResult {
  const btc = input.btc;
  if (!btc) return res;
  const hierarchy = HIERARCHY_BY_MATRIX[input.matrix.name];
  const state = buildBTCMacroState(hierarchy, {
    macro: btc.macro.slice(-500),
    inter: btc.inter.slice(-300),
    micro: btc.micro.slice(-300),
  });
  if (!state) return res;
  const out = applyTwoTierBtcConfluence(state, {
    pair: input.symbol,
    tradeDirection: res.direction,
    baseConfluenceScore: res.confluence.total,
    rvol14d: relativeVolume14d(input.ltfCandles),
  });
  const total = out.finalAdjustedScore;
  const triggered = res.confluence.triggered;
  return {
    ...res,
    confluence: { ...res.confluence, total, triggered },
    winRateProjection: Math.min(95, 40 + total * 0.55),
    criticalFilterFailed: res.failureReasons.length > 0 && !triggered,
    tradeStatus: triggered ? "Execution Triggered" : "Waiting For Entry",
    btcConfluence: out,
  };
}

export function processSMCStream(input: ProcessInput): AnalysisResult {
  const res = processCore(input);
  return input.btc ? applyBtcModifier(res, input) : res;
}

function runPipeline(input: ProcessInput): AnalysisResult {
  const { symbol, matrix, mode, ltfCandles } = input;
  const measure = <T>(name: string, fn: () => T): T => {
    const diagnostics = input.profileDiagnostics;
    if (!diagnostics) return fn();
    const started = performance.now();
    diagnostics.stageCalls[name] = (diagnostics.stageCalls[name] ?? 0) + 1;
    try { return fn(); }
    finally { diagnostics.stageMs[name] = (diagnostics.stageMs[name] ?? 0) + performance.now() - started; }
  };
  const hasNativeMtf = (input.mtfCandles?.length ?? 0) >= 30;
  const hasNativeHtf = (input.htfCandles?.length ?? 0) >= 30;
  // Do not build unused aggregate views when both real provider timeframes are available.
  // This avoids rescanning the expanding LTF history on every backtest evaluation.
  const aggregated = !hasNativeMtf || !hasNativeHtf
    ? measure("timeframeViews", () => buildTimeframeViews(matrix, ltfCandles))
    : undefined;
  const views = {
    ltf: ltfCandles,
    mtf: hasNativeMtf ? input.mtfCandles! : aggregated!.mtf,
    htf: hasNativeHtf ? input.htfCandles! : aggregated!.htf,
  };
  const last = ltfCandles.at(-1)!;
  const atr14 = atr(ltfCandles, 14);

  // ---- STEP 1: HTF bias (+ counter-trend exception handler) ----------------
  const bias = measure("bias", () => memoized(input, "bias", [views.htf, views.mtf], `${mode}|${matrix.mtf}|${matrix.htf}`, () => resolveBias(views.htf, views.mtf, mode, { mtf: matrix.mtf, htf: matrix.htf })));
  // A forced direction never rewrites the bias read — it only decides which side we build.
  const direction = input.forcedDirection ?? bias.direction;
  const directionForced = input.forcedDirection != null && input.forcedDirection !== bias.direction;

  // ---- Checklist timeframe: 1H by default; 80/20 HTF extreme → 4H (B) / 1D (C) ----
  const tfMap: Record<string, Candle[]> = {
    [matrix.mtf]: views.mtf,
    [matrix.htf]: views.htf,
  };
  // Canonical matrix-native dealing range: validated protected level to the
  // opposing confirmed external swing. All PD consumers below use this same range.
  const canonicalLevels = measure("protectedLevels", () =>
    memoized(input, "protectedLevels", [views.htf], "canonical-htf", () => validateProtectedLevels(views.htf)));
  const canonicalProtected = direction === "LONG"
    ? canonicalLevels.protectedLow
    : canonicalLevels.protectedHigh;
  const canonicalSwings = findSwings(views.htf);
  const canonicalOpposing = direction === "LONG"
    ? canonicalSwings.highs
        .filter((i) => i > (canonicalProtected?.index ?? Infinity))
        .map((i) => views.htf[i].high)
        .filter((v) => Number.isFinite(v) && v > (canonicalProtected?.price ?? Infinity))
        .reduce((a, b) => Math.max(a, b), -Infinity)
    : canonicalSwings.lows
        .filter((i) => i > (canonicalProtected?.index ?? Infinity))
        .map((i) => views.htf[i].low)
        .filter((v) => Number.isFinite(v) && v < (canonicalProtected?.price ?? -Infinity))
        .reduce((a, b) => Math.min(a, b), Infinity);
  const canonicalRange = canonicalProtected && Number.isFinite(canonicalOpposing)
    ? { protectedLevel: canonicalProtected.price, externalRange: canonicalOpposing, direction }
    : undefined;
  const matrixPd = measure("matrixPD", () => resolveMatrixPD(
    matrix.name, last.close, tfMap,
    (source, window) => memoized(input, "pdArrayEngine", [source],
      `canonical|${canonicalRange?.protectedLevel ?? "missing"}|${canonicalRange?.externalRange ?? "missing"}|${direction}`,
      () => canonicalRange ? runPDArrayEngine(window, { dealingRange: canonicalRange }) : null),
  ));
  const extRange = (c?: Candle[]) => {
    if (!c || c.length < 30) return undefined;
    const r = measure("pdArrayEngine", () => memoized(input, "pdArrayEngine", [c], "full-history", () => runPDArrayEngine(c)));
    return r ? { high: r.state.highestHigh, low: r.state.lowestLow } : undefined;
  };
  // Matrix-native checklist TF: MTF by default, HTF at the 80/20 extreme of the HTF range.
  const checklistTf = getChecklistTargetTimeframe(matrix.name, last.close, { htfRange: extRange(views.htf) });
  const ckRaw = tfMap[checklistTf];
  // Fallback keeps the previous LTF behaviour when the native TF buffer is too thin.
  const ck = ckRaw && ckRaw.length >= 30 ? ckRaw : ltfCandles;
  const ckAtr = atr(ck, 14);

  const pools = measure("liquidityPools", () => memoized(input, "liquidityPools", [ck], "", () => buildLiquidityPools(ck)));

  // ---- STEP 2: Dual-POI — Extreme (HTF swing origin) + Decisional (MTF) -----
  const extremeSrc = views.htf.length >= 12 ? views.htf : views.mtf;
  const extremeOrigin = extremeSrc === views.htf ? "HTF" : "MTF";
  const extremePoi = measure("buildPOI", () => memoized(input, "buildPOI", [extremeSrc], direction, () => buildPOI(extremeSrc, direction)));
  const decisionalPoi = measure("buildPOI", () => memoized(input, "buildPOI", [views.mtf], direction, () => buildPOI(views.mtf, direction)));
  // Decisional POIs require MTF alignment with the directional HTF bias.
  // Extreme POIs use the HTF bias alone; MTF alignment is deliberately optional.
  const decisionalBlocked = !passesPoiBiasAlignment(
    "DECISIONAL", bias.htfBias, bias.mtfBias, direction, bias.counterTrendAllowed,
  );
  // Price pushing completely through the Decisional zone re-routes tracking to the Extreme POI.
  const decisionalBroken =
    decisionalPoi.status === "VALID_PROTECTED" &&
    pushedThrough(ltfCandles, decisionalPoi.ob.high, decisionalPoi.ob.low, direction, decisionalPoi.ob.ts);
  const tfCandles: Record<string, Candle[]> = { [matrix.ltf]: ltfCandles, [matrix.mtf]: views.mtf };
  const feedsFor = (t: POITrack) => idmTrackingTimeframes(matrix, t).map((tf) => ({ tf, candles: tfCandles[tf] ?? [] }));

  // Concurrent Dual-POI: both tracks are evaluated every cycle; the track price is actually
  // working (a ready setup) wins. Decisional has priority only when both are ready.
  const decLevels = measure("protectedLevels", () => memoized(input, "protectedLevels", [views.mtf], "", () => validateProtectedLevels(views.mtf)));
  // Execution POI diagnostics remain available; all PD decisions use canonical HTF levels.
  const extLevels = canonicalLevels;

  // Extreme POI PD is the directional gate for the MTF Decisional POI.
  // Build the range from the Extreme POI's native hierarchy, anchored to its protected
  // external level where available; then test the MTF Decisional POI midpoint inside it.
  const extremePd = measure("extremePoiPd", () =>
    memoized(input, "extremePoiPd", [views.htf],
      `canonical|${canonicalRange?.protectedLevel ?? "missing"}|${canonicalRange?.externalRange ?? "missing"}|${direction}`,
      () => canonicalRange ? runPDArrayEngine(views.htf, { dealingRange: canonicalRange }) : null));
  const extremePdHigh = extremePd?.state.highestHigh ?? 0;
  const extremePdLow = extremePd?.state.lowestLow ?? 0;
  const extremePdRangeValid = !!canonicalRange && extremePdHigh > extremePdLow &&
    Number.isFinite(extremePdHigh) && Number.isFinite(extremePdLow);
  const extremePoiFibPercent = decisionalPoi.status === "VALID_PROTECTED" && extremePdRangeValid
    ? fibLevel(decisionalPoi.ob.mid, extremePdHigh, extremePdLow) * 100
    : null;
  const extremePoiPdQualified = extremePoiFibPercent != null &&
    (direction === "LONG" ? extremePoiFibPercent < 50 : extremePoiFibPercent > 50);
  const decisionalEligible = decisionalPoi.status === "VALID_PROTECTED" &&
    !decisionalBroken && !decisionalBlocked && extremePoiPdQualified;

  const decS1 = decisionalEligible ? measure("setup1", () => evaluateSetup1(feedsFor("DECISIONAL"), decisionalPoi, direction)) : null;
  const extS1 = measure("setup1", () => evaluateSetup1(feedsFor("EXTREME"), extremePoi, direction));
  const extZone = measure("latestZone", () => memoized(input, "latestZone", [extremeSrc], direction, () => latestZone(extremeSrc, direction)));
  const extS2 = extS1.state === "AWAITING_LTF_CONFIRMATION" ? null : measure("setup2", () => evaluateSetup2(ltfCandles, views.htf, extZone, extLevels, direction));
  const decReady = decS1?.state === "AWAITING_LTF_CONFIRMATION";
  const extReady = extS1.state === "AWAITING_LTF_CONFIRMATION" || extS2?.state === "AWAITING_LTF_CHOCH";
  const poiTrack: POITrack = decReady ? "DECISIONAL" : extReady ? "EXTREME" : decisionalEligible ? "DECISIONAL" : "EXTREME";
  let poi: POI = poiTrack === "DECISIONAL" ? decisionalPoi : extremePoi;
  let poiOrigin = poiTrack === "DECISIONAL" ? "MTF" : extremeOrigin;

  // Protected High / Low of the dealing range the track works on.
  const levels = poiTrack === "DECISIONAL" ? decLevels : extLevels;

  // Setup 1 — Induced OB mitigation (respected POI).
  const setup1 = poiTrack === "DECISIONAL" ? decS1! : extS1;
  let setupModel: SetupModel = setup1.state === "AWAITING_LTF_CONFIRMATION" ? "SETUP_1_INDUCED_OB" : "NONE";
  let setupState: SetupState = setup1.state;
  let setupDetail = setup1.detail;
  let raidExtreme: number | undefined;
  // Setup 2 — Liquidity raid / failed Extreme OB testing the protected level.
  if (setupModel === "NONE" && poiTrack === "EXTREME" && extS2) {
    const s2 = extS2;
    const zone = extZone;
    if (s2.state === "AWAITING_LTF_CHOCH" && s2.protectedLevel != null && s2.raidExtreme != null) {
      setupModel = "SETUP_2_LIQUIDITY_RAID";
      raidExtreme = s2.raidExtreme;
      const hi = Math.max(s2.protectedLevel, s2.raidExtreme);
      const lo = Math.min(s2.protectedLevel, s2.raidExtreme);
      poi = {
        ob: { high: hi, low: lo, mid: (hi + lo) / 2, direction, ts: zone?.ts ?? last.ts },
        status: "VALID_PROTECTED",
        label: direction === "LONG" ? "Protected Low" : "Protected High",
        inducementPrice: s2.protectedLevel,
      };
      poiOrigin = extremeOrigin;
    }
    if (s2.state !== "TRACKING" || setupModel !== "NONE") { setupState = s2.state; setupDetail = s2.detail; }
  }
  const setupReady = setupState === "AWAITING_LTF_CONFIRMATION" || setupState === "AWAITING_LTF_CHOCH";
  // ---- STEP 3: liquidity raid — SAME detector in both modes ---------------
  const sweep = measure("liquiditySweep", () => memoized(input, "liquiditySweep", [ck], direction, () => detectLiquiditySweep(ck, direction)));

  // POI interaction is the activation event for LTF structure. Do not let a historical
  // HL/LH or CHoCH formed before price first reaches this valid POI qualify the setup.
  const htfPoiValid = poi.status === "VALID_PROTECTED" && (poiOrigin === "HTF" || poiOrigin === "MTF");
  const poiTolerance = atr14 * 0.5;
  const poiOriginIndex = Number.isFinite(poi.ob.ts)
    ? ltfCandles.findIndex((c) => c.ts >= poi.ob.ts)
    : 0;
  const poiActivationIndex = htfPoiValid && poiOriginIndex >= 0
    ? findPOITapIndex(ltfCandles, poi, poiTolerance, poiOriginIndex)
    : null;
  const postPoiCandles = poiActivationIndex == null ? [] : ltfCandles.slice(poiActivationIndex);
  const postPoiChoch = measure("choch", () => detectCHoCH(postPoiCandles, direction, mode));
  const choch = postPoiChoch.valid && postPoiChoch.index != null
    ? { ...postPoiChoch, index: postPoiChoch.index + poiActivationIndex!, ts: ltfCandles[postPoiChoch.index + poiActivationIndex!]?.ts }
    : postPoiChoch;
  // Opposing structure is evaluated from the same POI activation boundary. Pre-POI
  // historical structure cannot cancel or authorize the current POI reaction.
  const postPoiLatest = measure("latestChoch", () => detectLatestCHoCH(postPoiCandles, mode));
  const latestChoch = postPoiLatest.valid && postPoiLatest.index != null
    ? { ...postPoiLatest, index: postPoiLatest.index + poiActivationIndex!, ts: ltfCandles[postPoiLatest.index + poiActivationIndex!]?.ts }
    : postPoiLatest;
  const opposingChochLive =
    !directionForced &&
    latestChoch.valid &&
    latestChoch.direction !== direction &&
    !(bias.biasBosTs != null && latestChoch.ts != null && bias.biasBosTs > latestChoch.ts);

  // The POI must be touched first, then a new confirmed LTF structure/CHoCH must form.
  const tapFrom = poiActivationIndex ?? ltfCandles.length;
  const tapped = poiActivationIndex != null && choch.valid && poiActivationIndex <= (choch.index ?? -1);
  // Executable reach: price must still be within striking distance of the limit entry,
  // otherwise the setup is historical, not tradable. Same rule live and in the backtest.
  const entryReach = Math.abs(poi.ob.mid - last.close);
  const poiInReach =
    input.requirePoiReach === false ? true : atr14 > 0 ? entryReach <= atr14 * 3 : true;
  const priceAtPOI = tapped && poiInReach;
  const chochQualified = choch.valid && !opposingChochLive && htfPoiValid && priceAtPOI;

  // ---- Dual-confirmation LTF race: classic CHoCH || 3-Bar SCOB --------------
  const scob = evaluateScob(ltfCandles, direction, input.formingCandle);
  const scobAtPoi =
    htfPoiValid && setupReady && tappedPOI(ltfCandles, poi, poiTolerance, Math.max(0, ltfCandles.length - 3));
  const scobFired = scobAtPoi && (scob.phase === "PRE_ENTRY" || scob.phase === "TRIGGERED");
  const ltfTrigger: "CHOCH" | "SCOB" | "NONE" = chochQualified ? "CHOCH" : scobFired ? "SCOB" : "NONE";
  const ltfConfirmed = ltfTrigger !== "NONE";

  const scobEntry = ltfTrigger === "SCOB" ? scob.entry! : undefined;
  const entryA = scobEntry ?? poi.fvg?.mid ?? poi.ob.mid;
  const entryB = scobEntry ?? poi.ob.mid;

  // ---- Stop loss: SafeAnchor ± matrix-routed ATR buffer ± spread buffer -----
  // Route 1 (A/B): 2.0×ATR(MTF). Route 2 (C/D): 1.8×ATR(LTF).
  const spread = estimatedSpread(last.close, symbol, input.assetType);
  const rb = riskBuffer(matrix, ltfCandles, views.mtf, spread);
  // Local SafeAnchor: POI OB extreme + the LTF raid wick at the POI (bars since the tap/CHoCH
  // window) + Setup 2 raid extreme. The distant macro protected level is no longer an anchor.
  const obExtreme = direction === "LONG" ? poi.ob.low : poi.ob.high;
  const raidWin = ltfCandles.slice(tapFrom);
  const localRaid = raidWin.length
    ? direction === "LONG" ? Math.min(...raidWin.map((c) => c.low)) : Math.max(...raidWin.map((c) => c.high))
    : undefined;
  const localRaidOk = localRaid != null && atr14 > 0 && Math.abs(localRaid - obExtreme) <= atr14 * 1.5;
  const anchors = [obExtreme || undefined, localRaidOk ? localRaid : undefined, raidExtreme]
    .filter((v): v is number => v != null && Number.isFinite(v));
  const slAnchor = anchors.length ? (direction === "LONG" ? Math.min(...anchors) : Math.max(...anchors)) : obExtreme;
  // SCOB payload: SL anchored on Candle 1's opposite extreme.
  const safeAnchor = ltfTrigger === "SCOB" ? scob.anchor! : slAnchor;
  const slBuffer = rb.total;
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

  // ---- Targets: Decisional → MTF swing · Extreme → HTF swing; TP1 = 60% -----
  const tpSource = poiTrack === "DECISIONAL" ? views.mtf : views.htf;
  const tp2 = canonicalRange?.externalRange ??
    majorSwingTarget(tpSource.length >= 30 ? tpSource : views.mtf.length >= 30 ? views.mtf : ltfCandles, entryB, direction)
    ?? (direction === "LONG" ? bsl : ssl);
  const tp1 = entryB + (tp2 - entryB) * 0.6;

  const unsweptBeyond = unsweptPoolsBeyondSL(pools, stopLoss, direction);
  // Report the SAME metric the checklist enforces: pools beyond SL that are not yet swept.
  const unsweptCount = unsweptBeyond.length;

  // ---- Premium / discount: HTF dealing range, using the complete available HTF history ----
  const fibSource = views.htf;
  const htfProtectedLevel = canonicalRange?.protectedLevel;
  const pdRangeOptions = canonicalRange ? { dealingRange: canonicalRange } : undefined;
  const pd = measure("pdArrayEngine", () =>
    memoized(input, "pdArrayEngine", [fibSource], `full-history|protected-to-tp2|${pdRangeOptions?.dealingRange?.protectedLevel ?? "missing"}|${pdRangeOptions?.dealingRange?.externalRange ?? "missing"}|${direction}`, () => runPDArrayEngine(fibSource, pdRangeOptions)));
  const pdOk = !!pd && Number.isFinite(pd.state.highestHigh) && Number.isFinite(pd.state.lowestLow)
    && pd.state.highestHigh > pd.state.lowestLow;
  const macroHigh = pdOk ? pd!.state.highestHigh : Math.max(...fibSource.map((c) => c.high));
  const macroLow = pdOk ? pd!.state.lowestLow : Math.min(...fibSource.map((c) => c.low));
  // Fib and PD engine now share the exact protected-level → external TP2 geometry.
  let swingHigh = pdRangeOptions?.dealingRange
    ? (direction === "LONG" ? tp2 : htfProtectedLevel!)
    : macroHigh;
  let swingLow = pdRangeOptions?.dealingRange
    ? (direction === "LONG" ? htfProtectedLevel! : tp2)
    : macroLow;
  const pdSource = pdRangeOptions?.dealingRange
    ? "HTF protected level → external TP2"
    : "HTF protected/external range unavailable";
  const fibRangeValid = !!pdRangeOptions?.dealingRange && pdOk;
  // Keep market location and proposed-entry qualification separate:
  // AnalysisResult.fibLevel/fibZone describe CURRENT PRICE, while the checklist
  // validates the proposed Entry B against the same canonical HTF dealing range.
  const currentFibVal = fibRangeValid ? fibLevel(last.close, swingHigh, swingLow) : 0.5;
  const currentZone = fibZone(currentFibVal);
  const entryFibVal = fibRangeValid ? fibLevel(entryB, swingHigh, swingLow) : 0.5;
  const entryZone = fibZone(entryFibVal);
  const fibValid = fibRangeValid && validFibEntry(entryB, swingHigh, swingLow, direction);
  // Report the Extreme POI PD gate applied to the MTF Decisional POI.
  // The qualification is independent of the selected execution track so the report
  // can show why a Decisional MTF setup was accepted or rejected.
  const htfPdQualified = decisionalPoi.status !== "VALID_PROTECTED"
    ? null
    : extremePdRangeValid
      ? validFibEntry(decisionalPoi.ob.mid, extremePdHigh, extremePdLow, direction)
      : null;

  const volMA5 = ck.slice(-6, -1).reduce((a, c) => a + c.volume, 0) / 5;
  const volumeOK = ck[ck.length - 1].volume >= volMA5 * (input.volumeMultiplier ?? 1);

  const killzone = detectKillzone(last.ts);

  // Every rule below is IDENTICAL in strict and frequency mode — only CHoCH differs.
  const checklist: ChecklistRule[] = [
    {
      key: "htf_bias",
      label: "HTF Bias Alignment",
      passed: directionForced || passesPoiBiasAlignment(
        poiTrack, bias.htfBias, bias.mtfBias, direction, bias.counterTrendAllowed,
      ),
      detail: directionForced
        ? `${bias.htfBias} ${matrix.htf} bias ignored — ${direction} override sourced from this hierarchy`
        : bias.counterTrendAllowed
        ? `${bias.htfBias} ${matrix.htf} · counter-trend ${direction} unlocked from ${matrix.mtf}`
        : bias.htfBias === "RANGING"
        ? bias.mtfBias === direction
          ? `${bias.htfReason} — trading ${matrix.mtf} internal range ${direction}`
          : `${bias.htfReason} — no directional mandate`
        : poiTrack === "EXTREME" && bias.htfBias === direction && bias.mtfBias !== direction
        ? `${bias.htfReason} → ${direction} only · Extreme POI: ${matrix.mtf} alignment optional`
        : bias.mtfBias !== direction
        ? `${bias.htfReason} — ${matrix.mtf} structure does not align`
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
      label: `CHoCH / 3-Bar SCOB (LTF @ ${poiOrigin} POI · ${mode})`,
      passed: ltfConfirmed,
      detail: ltfTrigger === "SCOB"
        ? `3-Bar SCOB ${scob.phase === "PRE_ENTRY" ? "Pre-Entry" : "triggered"} · ${scob.reason}`
        : !choch.valid
        ? choch.message
        : opposingChochLive
        ? `LTF CHoCH printed against the ${direction} bias — bias has not flipped yet`
        : !htfPoiValid
        ? "LTF CHoCH printed, but no valid HTF/MTF POI to anchor it"
        : !tapped
        ? "LTF CHoCH printed away from the HTF POI — waiting for a tap"
        : !poiInReach
        ? `Price has left the POI — entry is ${(entryReach / (atr14 || 1)).toFixed(1)}× ATR away (max 3×)`
        : choch.message,
    },
    {
      key: "loading_zone",
      label: `Loading Zone + Inducement (${poiTrack} ${poiOrigin} POI)`,
      passed: poi.status === "VALID_PROTECTED" && setupReady,
      detail: poi.status !== "VALID_PROTECTED"
        ? "no protected zone"
        : `${setupModel === "NONE" ? "Setup pending" : setupModel === "SETUP_1_INDUCED_OB" ? "Setup 1 · Induced OB" : "Setup 2 · Liquidity Raid"} · ${setupState} · ${setupDetail}`,
    },
    {
      key: "premium_discount",      label: direction === "LONG" ? "Discount entry (< 0.50 fib)" : "Premium entry (> 0.50 fib)",
      passed: fibValid,
      detail: `Entry Fib ${(entryFibVal * 100).toFixed(0)}% · ${entryZone} · Current ${(currentFibVal * 100).toFixed(0)}% · ${currentZone} · ${poiTrack} ${pdSource}${pdOk ? ` · PD ${matrixPd?.resolution.activeTimeframe ?? "range"}${matrixPd?.resolution.isOverridden ? " (80/20 override)" : ""} · ${pd!.state.activeArrays.length} arrays` : ""}`,
    },
    { key: "unswept_pools", label: "Un-swept pools beyond SL", passed: unsweptBeyond.length === 0, detail: unsweptBeyond.length === 0 ? "clear" : `${unsweptBeyond.length} pool(s) — close if hit after entry` },
  ];

  // The un-swept-pools rule is advisory: a 5/6 pass where the ONLY failure is un-swept
  // liquidity beyond SL still validates the core engine and books the full 35 points.
  const coreSMCValid =
    ltfConfirmed && checklist.every((r) => r.passed || r.key === "unswept_pools");

  const crtActive = (() => {
    // CRT is a POI reaction, not an abstract pattern: the volatility recovery must print on
    // the LTF AFTER the POI has actually been tapped — a 3-candle recovery in open space is noise.
    if (!htfPoiValid || !tapped || ltfCandles.length < 23) return false;
    const recent = ltfCandles.slice(-3);
    const volMA = ltfCandles.slice(-23, -3).reduce((a, c) => a + c.volume, 0) / 20;
    const recovery = recent[2];
    const bodyRecover = direction === "LONG"
      ? recovery.close > recovery.open && recovery.close > recent[1].open
      : recovery.close < recovery.open && recovery.close < recent[1].open;
    return bodyRecover && recovery.volume >= volMA * 1.5;
  })();
  // Independent predictor: AFTER the CHoCH body close, price must pull back and retest the
  // broken flip level (wick within 0.25·ATR) while closing on the breakout side.
  const brActive = (() => {
    const lvl = choch.preRaidLevel;
    if (!choch.valid || choch.index == null || lvl == null || !(atr14 > 0)) return false;
    const tol = atr14 * 0.25;
    for (let i = choch.index + 1; i < ltfCandles.length; i++) {
      const c = ltfCandles[i];
      if (direction === "LONG" ? c.low <= lvl + tol && c.close > lvl : c.high >= lvl - tol && c.close < lvl) return true;
    }
    return false;
  })();
  // Volume-backed S&D: the POI's own displacement candle (nearest the OB origin timestamp on
  // the checklist feed) must carry ≥1.2× the preceding 20-bar volume — the zone was built by
  // institutional flow, not by drift. Falls back to the last closed candle when the origin
  // candle isn't on the checklist feed.
  const sdVolumeBacked = (() => {
    if (poi.status !== "VALID_PROTECTED" || ck.length < 11) return false;
    const win = ck.slice(-21, -1);
    const volMA = win.reduce((a, c) => a + c.volume, 0) / win.length;
    if (!(volMA > 0)) return false;
    const mult = input.volumeMultiplier ?? 1;
    let origin: Candle | undefined;
    if (Number.isFinite(poi.ob.ts)) {
      // ck is time-sorted: binary-search the OB origin timestamp.
      let lo = 0;
      let hi = ck.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (ck[mid].ts < poi.ob.ts) lo = mid + 1;
        else hi = mid;
      }
      const a = ck[Math.max(0, lo - 1)];
      const b = ck[Math.min(ck.length - 1, lo)];
      origin = !a || b && Math.abs(b.ts - poi.ob.ts) < Math.abs(a.ts - poi.ob.ts) ? b : a;
      const interval = ck.length > 1 ? ck[ck.length - 1].ts - ck[ck.length - 2].ts : Infinity;
      if (!origin || Math.abs(origin.ts - poi.ob.ts) > interval * 1.5) origin = undefined;
    }
    const candle = origin ?? ck[ck.length - 1];
    return candle.volume >= volMA * 1.2 * mult;
  })();
  // Macro Horizontal S&R: a direction-aware macro boundary (support BELOW a long entry,
  // resistance ABOVE a short entry — the POI leg extreme or the nearest un-swept pool) that
  // price has actually respected ≥2 times within ±0.25·ATR.
  const horizontalSR = (() => {
    if (!(ckAtr > 0)) return false;
    const tol = ckAtr * 0.25;
    const level = direction === "LONG"
      ? [swingLow, ssl].filter((p) => Number.isFinite(p) && p < entryB).sort((a, b) => b - a)[0]
      : [swingHigh, bsl].filter((p) => Number.isFinite(p) && p > entryB).sort((a, b) => a - b)[0];
    if (!Number.isFinite(level)) return false;
    let touches = 0;
    for (const c of ck.slice(-100)) {
      if (c.high >= level - tol && c.low <= level + tol) touches++;
      if (touches >= 2) return true;
    }
    return false;
  })();
  const confluence = scoreConfluence({
    coreSMCValid,
    sdVolumeBacked,
    crtVelocity: crtActive,
    breakoutRetest: brActive,
    horizontalSR,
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
  if (unsweptBeyond.length > 0) failureReasons.push(`${unsweptBeyond.length} un-swept pool(s) beyond SL — manage risk if hit after entry`);

  const criticalFilterFailed = failureReasons.length > 0 && !confluence.triggered;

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
    fibLevel: currentFibVal,
    fibZone: currentZone,
    checklist,
    confluence,
    rr,
    winRateProjection: Math.min(95, 40 + confluence.total * 0.55),
    criticalFilterFailed,
    failureReasons,
    tradeStatus: confluence.triggered && !(ltfTrigger === "SCOB" && scob.phase === "PRE_ENTRY") ? "Execution Triggered" : "Waiting For Entry",
    choch,
    poi,
    poiTrack,
    htfPdQualified,
    extremePoiFibPercent,
    setupModel,
    setupState,
    ltfTrigger,
    scob: { phase: ltfTrigger === "SCOB" ? scob.phase : scob.phase === "CANCELLED" && scobAtPoi ? "CANCELLED" : "NONE", reason: scob.reason, entry: scob.entry, anchor: scob.anchor, candle1Ts: scob.candle1?.ts },
    protectedLow: levels.protectedLow?.price,
    protectedHigh: levels.protectedHigh?.price,
    spread,
    slRoute: rb.route,
  };
}

/**
 * Public entry point.
 *
 * M15 hierarchy (M15 · 1H · 1D) exception.
 *
 * Conditions (mirrored for the bullish case):
 *  1. The M15 hierarchy is BEARISH while the M5 hierarchy (M5 · 1H · 4H) is BULLISH.
 *  2. Price is at / has just touched the M15 hierarchy POI.
 *  3. A BEARISH CHoCH — i.e. a CHoCH in the M15 hierarchy's direction — printed on the M5 LTF.
 *
 * Then the M5 hierarchy's own bullish bias is IGNORED for setup generation only: the engine
 * looks for a valid bearish supply OB / FVG on the M5 hierarchy around the CHoCH and emits * bearish entries, SL and TPs which override the M15 outputs. The M5 bias read itself stays
 * bullish and is reported as such.
 */
function processCore(input: ProcessInput): AnalysisResult {
  const base = runPipeline({ ...input, crossHierarchy: undefined });
  const cross = input.crossHierarchy;
  if (!cross || input.matrix.ltf !== "M15" || cross.ltfCandles.length < 60) return base;

  const crossBase = {
    symbol: input.symbol,
    matrix: cross.matrix,
    mode: input.mode,
    ltfCandles: cross.ltfCandles,
    // Only reuse a supplied MTF buffer when it is the cross matrix's own MTF.
    mtfCandles: cross.matrix.mtf === input.matrix.mtf ? cross.mtfCandles : undefined,
    htfCandles: cross.htfCandles,
    volumeMultiplier: input.volumeMultiplier,
    assetType: input.assetType,
    requirePoiReach: input.requirePoiReach,
    optimizationCache: input.optimizationCache,
  };
  // The M5 hierarchy read with its OWN bias — this is what tells us the hierarchies disagree.
  const crossNative = runPipeline(crossBase);

  const opposite = crossNative.direction !== base.direction;
  const baseTolerance = base.atr14 * 0.5;
  const basePoiOriginIndex = Number.isFinite(base.poi.ob.ts)
    ? cross.ltfCandles.findIndex((c) => c.ts >= base.poi.ob.ts)
    : Math.max(0, cross.ltfCandles.length - 60);
  const basePoiTapIndex = base.poi.status === "VALID_PROTECTED" && basePoiOriginIndex >= 0
    ? findPOITapIndex(cross.ltfCandles, base.poi, baseTolerance, basePoiOriginIndex)
    : null;
  const atBasePOI = basePoiTapIndex != null;
  // The cross-hierarchy CHoCH must also form AFTER the selected M15 POI is touched.
  const crossPostPoi = basePoiTapIndex == null ? [] : cross.ltfCandles.slice(basePoiTapIndex);
  const crossPostPoiChoch = detectCHoCH(crossPostPoi, base.direction, input.mode);
  const overrideChoch = crossPostPoiChoch.valid && crossPostPoiChoch.index != null
    ? { ...crossPostPoiChoch, index: crossPostPoiChoch.index + basePoiTapIndex!, ts: cross.ltfCandles[crossPostPoiChoch.index + basePoiTapIndex!]?.ts }
    : crossPostPoiChoch;

  if (!(opposite && atBasePOI && overrideChoch.valid)) return base;

  // Rebuild the M5 hierarchy forced to the M15 direction: bearish OB / supply (or bullish
  // OB / demand) around the CHoCH, with the M5 bias itself left untouched.
  const crossRes = runPipeline({ ...crossBase, forcedDirection: base.direction });
  if (crossRes.poi.status !== "VALID_PROTECTED") return base;

  const note = `M15 hierarchy is ${base.direction} while the ${cross.matrix.ltf} hierarchy is ${crossNative.direction}; a ${base.direction} CHoCH confirmed on ${cross.matrix.ltf} at the M15 POI — ${base.direction} setup sourced from the ${cross.matrix.ltf} hierarchy (its ${crossNative.direction} bias ignored for execution).`;
  // The checklist must be the OVERRIDING hierarchy's own read — every rule is scored
  // from the M5 candles in the forced direction, not from the superseded M15 setup.
  const checklist = crossRes.checklist.map((r) => {
    const label = `${r.label} · ${cross.matrix.ltf}`;
    return r.key === "choch"
      ? { ...r, label, passed: true, detail: `${cross.matrix.ltf} LTF ${base.direction} CHoCH confirmed at the M15 POI` }
      : { ...r, label };
  });

  // Re-score the core SMC module off the overriding checklist so the confluence total,
  // trade status and failure list all describe the M5-sourced setup.
  const coreValid = checklist.every((r) => r.passed || r.key === "unswept_pools");
  const modules = crossRes.confluence.modules.map((m) =>
    m.key === "CORE_SMC"
      ? { ...m, passed: coreValid, points: coreValid ? m.max : 0, detail: coreValid ? `Core SMC validated on ${cross.matrix.ltf}` : m.detail }
      : m,
  );
  const total = modules.reduce((a, m) => a + m.points, 0);
  const confluence = { modules, total, threshold: crossRes.confluence.threshold, triggered: coreValid };
  const failureReasons = crossRes.failureReasons.filter((f) => !f.startsWith("CHoCH did not break"));

  return {
    ...crossRes,
    direction: base.direction,
    choch: overrideChoch,
    // Keep the user's selected matrix on the card; the override banner explains the source.
    matrix: input.matrix,
    checklist,
    confluence,
    failureReasons,
    winRateProjection: Math.min(95, 40 + total * 0.55),
    criticalFilterFailed: failureReasons.length > 0 && !confluence.triggered,
    tradeStatus: confluence.triggered ? "Execution Triggered" : "Waiting For Entry",
    hierarchyOverride: {
      active: true,
      sourceMatrix: `${cross.matrix.ltf} · ${cross.matrix.mtf} · ${cross.matrix.htf}`,
      note,
    },
  };
}