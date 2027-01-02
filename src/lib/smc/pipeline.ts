import type { AnalysisResult, Candle, Direction, Mode, POI, TimeframeMatrix, ChecklistRule } from "./types";
import { atr } from "./atr";
import { buildLiquidityPools, distancePct, unsweptPoolsBeyondSL } from "./liquidity";
import { detectCHoCH } from "./choch";
import { buildPOI } from "./pois";
import { detectSMCZones } from "./zones";
import { fibLevel, fibZone, validFibEntry } from "./fib";
import { runPDArrayEngine } from "./pdArrayEngine";
import { resolveMatrixPD, getChecklistTargetTimeframe } from "./pdMatrixResolver";
import { scoreConfluence } from "./confluence";
import { calculateRR } from "./rr";
import { buildTimeframeViews } from "./matrix";
import { resolveBias } from "./bias";
import { applyTwoTierBtcConfluence, buildBTCMacroState, type HierarchyType } from "./twoTierBtcConfluence";
import type { BTCCandles } from "./btc-context";
import {
  candleOverlapsPoi, evaluateScob, estimatedSpread, pushedThrough, riskBuffer,
  isCanonicalProtectedSweep, type POITrack, type SetupState, type StructuralLevel,
} from "./institutional";
import { idmTrackingTimeframes } from "./matrix";
import { assessPattern, type PatternOutcome, type PatternScope } from "./pattern-memory";
import { deriveChecklistLifecycle, deriveProtectedStopLoss, evaluateInstitutionalEngine, MIN_INSTITUTIONAL_RR } from "./institutional-state-machine";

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


/**
 * Did price actually WORK the POI?
 *
 * A POI tap is a wick interaction, not a closing price. Requiring the latest close to sit
 * inside an HTF order block is effectively never true (the HTF zone is only touched for a
 * handful of LTF candles), which silently killed every CHoCH confirmation. We therefore
 * test whether ANY candle in the confirmation window traded through the zone.
 */
function findPOITapIndex(candles: Candle[], poi: POI, fromIndex = 0): number | null {
  // Share the exact OB-overlap predicate with Setup 1. No ATR padding,
  // one-sided threshold crossing, or synthetic "near POI" activation.
  const start = Math.max(0, Math.min(fromIndex, candles.length));
  for (let i = start; i < candles.length; i++) {
    if (candleOverlapsPoi(candles[i], poi)) return i;
  }
  return null;
}

function tappedPOI(candles: Candle[], poi: POI, fromIndex: number): boolean {
  return findPOITapIndex(candles, poi, fromIndex) != null;
}
/**
 * Strict outer-1% test against the canonical HTF protected-level range.
 * Invalid or incomplete ranges fail closed.
 */
export function isDeepPdExtreme(
  direction: Direction,
  price: number,
  protectedLevel?: number,
  externalRange?: number,
): boolean {
  if (!Number.isFinite(price) || !Number.isFinite(protectedLevel) || !Number.isFinite(externalRange)) return false;
  const rangeHigh = Math.max(protectedLevel!, externalRange!);
  const rangeLow = Math.min(protectedLevel!, externalRange!);
  if (!(rangeHigh > rangeLow)) return false;
  const location = fibLevel(price, rangeHigh, rangeLow);
  return direction === "LONG" ? location < 0.01 : location > 0.99;
}

export function resolveDeepPdSetupRouting(
  deepPdExtreme: boolean,
  setup1State: SetupState,
): { evaluateSetup1: boolean; evaluateSetup2: boolean; allowSetup1Authorization: boolean } {
  return {
    evaluateSetup1: !deepPdExtreme,
    evaluateSetup2: deepPdExtreme || setup1State !== "AWAITING_LTF_CONFIRMATION",
    allowSetup1Authorization: !deepPdExtreme,
  };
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
  if (!cache) return compute();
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
  patternMemory?: { scope: PatternScope; outcomes: PatternOutcome[] };
}

const HIERARCHY_BY_MATRIX: Record<TimeframeMatrix["name"], HierarchyType> = {
  A: "MATRIX_A_M30_M15_M5",
  B: "MATRIX_B_1H_M15_M5",
  C: "MATRIX_C_4H_1H_M15",
  D: "MATRIX_D_1D_4H_M15",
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
  // BTC feeds are append-only closed-prefix arrays in the backtester. Reuse the
  // expensive PD/vector state while those exact prefixes remain unchanged.
  const state = memoized(input, "btcMacroState", [btc.macro, btc.inter, btc.micro], hierarchy, () =>
    buildBTCMacroState(hierarchy, {
      macro: btc.macro,
      inter: btc.inter,
      micro: btc.micro,
    }),
  );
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
    tradeStatus: triggered && res.ltfTrigger != null ? "Execution Triggered" : "Waiting For Entry",
    btcConfluence: out,
  };
}

export function processSMCStream(input: ProcessInput): AnalysisResult {
  const base = runPipeline(input);
  const res = input.btc && base.confluence.triggered ? applyBtcModifier(base, input) : base;
  // Pattern Memory is a live authorization modifier only. Assess it after the
  // baseline Core SMC gate passes, but before the final authorization is returned.
  // Incomplete signatures remain UNPROVEN and cannot alter the Core SMC score.
  if (!input.patternMemory || !res.confluence.triggered || !res.setupModel || res.setupModel === "NONE" || !res.ltfTrigger) return res;

  const assessment = assessPattern(
    {
      direction: res.direction,
      setupModel: res.setupModel,
      poiType: res.poiTrack ?? "UNKNOWN",
      ltfConfirmation: res.ltfTrigger,
      entryPdZone: res.entryPdZone ?? "UNAVAILABLE",
      htfPdQualified: res.htfPdQualified ?? null,
    },
    input.patternMemory.outcomes,
    input.ltfCandles.at(-1)?.ts ?? Infinity,
    input.patternMemory.scope,
  );
  const preference = assessment.decision === "APPROVED" ? 5 : assessment.decision === "BLOCKED" ? -5 : 0;

  if (assessment.decision !== "BLOCKED") {
    // APPROVED's +5 preference is capped by Core SMC's 35-point maximum;
    // UNPROVEN has no effect. Neither can inflate the independent Core gate.
    return {
      ...res,
      patternMemory: assessment,
      patternMemoryPreference: preference,
    };
  }

  const modules = res.confluence.modules.map((module) =>
    module.key === "CORE_SMC"
      ? { ...module, points: Math.max(0, Math.min(module.max, module.points + preference)), passed: false,
          detail: "Pattern Memory blocked this signature · Core SMC 30/35" }
      : module,
  );
  const total = modules.reduce((sum, module) => sum + module.points, 0);
  const failureReasons = [...res.failureReasons, "Pattern Memory BLOCKED this setup signature · Core SMC reduced to 30/35"];
  return {
    ...res,
    patternMemory: assessment,
    patternMemoryPreference: preference,
    confluence: { ...res.confluence, modules, total, triggered: false },
    failureReasons,
    criticalFilterFailed: true,
    tradeStatus: "Waiting For Entry",
  };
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
  const hasNativeMtf = (input.mtfCandles?.length ?? 0) > 0;
  const hasNativeHtf = (input.htfCandles?.length ?? 0) > 0;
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
  // Legacy bias is presentation/tie-break context only. Both directions are
  // evaluated independently by the institutional authority.
  const institutionalLong = measure("institutionalStateMachineLong", () =>
    memoized(input, "institutionalStateMachineLong", [views.htf, ltfCandles],
      `LONG|${matrix.htf}|${mode}`,
      () => evaluateInstitutionalEngine(views.htf, ltfCandles, "LONG", undefined, matrix.htf, mode)));
  const institutionalShort = measure("institutionalStateMachineShort", () =>
    memoized(input, "institutionalStateMachineShort", [views.htf, ltfCandles],
      `SHORT|${matrix.htf}|${mode}`,
      () => evaluateInstitutionalEngine(views.htf, ltfCandles, "SHORT", undefined, matrix.htf, mode)));
  const institutional = institutionalLong.authorized && institutionalShort.authorized
    ? (bias.direction === "LONG" ? institutionalLong : institutionalShort)
    : institutionalLong.authorized ? institutionalLong
    : institutionalShort.authorized ? institutionalShort
    : (bias.direction === "LONG" ? institutionalLong : institutionalShort);
  const direction: Direction = institutional === institutionalLong ? "LONG" : "SHORT";

  // ---- Checklist timeframe: 1H by default; 80/20 HTF extreme → 4H (B) / 1D (C) ----
  const tfMap: Record<string, Candle[]> = {
    [matrix.mtf]: views.mtf,
    [matrix.htf]: views.htf,
  };
  // One structural authority for the whole analysis: the institutional engine
  // supplies the protected pivot, its actual raided pool, and the opposing external
  // liquidity boundary. Do not rebuild these values with the legacy swing validator.

  const authoritativeProtected: StructuralLevel | undefined =
    institutional.validStructure &&
    institutional.protectedLevel != null &&
    institutional.protectedIndex != null &&
    institutional.protectedTs != null &&
    institutional.protectedSweptLevel != null &&
    institutional.protectedSweepIndex != null
      ? {
          price: institutional.protectedLevel,
          index: institutional.protectedIndex,
          ts: institutional.protectedTs,
          side: direction === "LONG" ? "LOW" : "HIGH",
          tag: direction === "LONG" ? "PROTECTED_LOW" : "PROTECTED_HIGH",
          sweptLevel: institutional.protectedSweptLevel,
          sweepIndex: institutional.protectedSweepIndex,
        }
      : undefined;
  const canonicalProtected = authoritativeProtected;
  const canonicalOpposing = institutional.validStructure ? institutional.externalLiquidity : null;
  const canonicalRange = canonicalProtected && canonicalOpposing != null && Number.isFinite(canonicalOpposing)
    ? { protectedLevel: canonicalProtected.price, externalRange: canonicalOpposing, direction }
    : undefined;
  const matrixPd = measure("matrixPD", () => resolveMatrixPD(
    matrix.name, last.close, tfMap,
    (source, window) => memoized(input, "pdArrayEngine", [source],
      `canonical|${canonicalRange?.protectedLevel ?? "missing"}|${canonicalRange?.externalRange ?? "missing"}|${direction}`,
      () => canonicalRange ? runPDArrayEngine(window, { dealingRange: canonicalRange }) : null),
  ));
  const extRange = (c?: Candle[]) => {
    if (!c?.length) return undefined;
    const r = measure("pdArrayEngine", () => memoized(input, "pdArrayEngine", [c], "full-history", () => runPDArrayEngine(c)));
    return r ? { high: r.state.highestHigh, low: r.state.lowestLow } : undefined;
  };
  // Matrix-native checklist TF: MTF by default, HTF at the 80/20 extreme of the HTF range.
  const checklistTf = getChecklistTargetTimeframe(matrix.name, last.close, { htfRange: extRange(views.htf) });
  const ckRaw = tfMap[checklistTf];
  // Fallback keeps the previous LTF behaviour when the native TF buffer is too thin.
  const ck = ckRaw?.length ? ckRaw : ltfCandles;
  const ckAtr = atr(ck, 14);

  const pools = measure("liquidityPools", () => memoized(input, "liquidityPools", [ck], "", () => buildLiquidityPools(ck)));

  // ---- STEP 2: Dual-POI — Extreme (HTF swing origin) + Decisional (MTF) -----
  const extremeSrc = views.htf.length >= 12 ? views.htf : views.mtf;
  const extremeOrigin = extremeSrc === views.htf ? "HTF" : "MTF";
  const protectedAnchorKey = canonicalProtected
    ? `${canonicalProtected.tag}|${canonicalProtected.price}|${canonicalProtected.ts}`
    : "missing-protected-anchor";
  const extremePoi = measure("buildPOI", () => memoized(
    input, "buildPOI", [extremeSrc], `${direction}|${protectedAnchorKey}`,
    () => buildPOI(extremeSrc, direction, canonicalProtected, extremeSrc === views.htf),
  ));
  const decisionalPoi = measure("buildPOI", () => memoized(
    input, "buildPOI", [views.mtf], `${direction}|${protectedAnchorKey}`,
    () => buildPOI(views.mtf, direction, canonicalProtected),
  ));
  // Setup 1/2 routing is based on the actual Extreme POI midpoint, not the
  // latest market close. This prevents a deep-discount/premium POI from
  // authorizing Setup 1 merely because price has since moved away from it.
  const deepPdExtreme = extremePoi.status === "VALID_PROTECTED" && isDeepPdExtreme(
    direction,
    extremePoi.ob.mid,
    canonicalRange?.protectedLevel,
    canonicalRange?.externalRange,
  );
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
  // Both POI tracks and all chart/report consumers share the same HTF institutional level.
  // Execution POI diagnostics remain available; all PD decisions use canonical HTF levels.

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
  const extremePoiPdQualified = decisionalPoi.status === "VALID_PROTECTED" && extremePdRangeValid &&
    validFibEntry(decisionalPoi.ob.mid, extremePdHigh, extremePdLow, direction);
  const decisionalEligible = !deepPdExtreme && decisionalPoi.status === "VALID_PROTECTED" &&
    !decisionalBroken && !decisionalBlocked && extremePoiPdQualified;

  // Setup 1 and Setup 2 are paused for this isolation run. Keep only the
  // structurally selected protected POI as shared context; neither legacy
  // evaluator may select, activate, or authorize an entry.
  const poiTrack: POITrack = decisionalEligible ? "DECISIONAL" : "EXTREME";
  const poi: POI = poiTrack === "DECISIONAL" ? decisionalPoi : extremePoi;
  const poiOrigin = poiTrack === "DECISIONAL" ? "MTF" : extremeOrigin;
  const setupState: SetupState = "TRACKING";
  const poiActivationTs: number | undefined = undefined;
  const setupReady = false;
  // Checklist sweep is the raid that created the canonical HTF protected level.
  // It is deliberately not interchangeable with Setup 1's later IDM sweep,
  // Setup 2's engineered-liquidity raid, or Frequency's post-POI LTF sweep.
  const canonicalSweep = isCanonicalProtectedSweep(canonicalProtected, direction);
  const sweep = {
    swept: canonicalSweep,
    price: canonicalSweep ? canonicalProtected!.price : undefined,
    level: canonicalSweep ? canonicalProtected!.sweptLevel : undefined,
    index: canonicalSweep ? canonicalProtected!.sweepIndex : undefined,
    message: canonicalSweep
      ? `Canonical HTF protected-level raid confirmed @ ${canonicalProtected!.price} (swept ${canonicalProtected!.sweptLevel})`
      : "Canonical HTF protected level has no qualifying liquidity-raid origin",
  };

  // POI interaction is the activation event for LTF structure. Do not let a historical
  // HL/LH or CHoCH formed before price first reaches this valid POI qualify the setup.
  const htfPoiValid = poi.status === "VALID_PROTECTED" && (poiOrigin === "HTF" || poiOrigin === "MTF");
  // Start LTF tap detection only after the setup became valid. An old OB
  // creation timestamp must not authorize a touch from before the IDM/raid sequence.
  const poiOriginIndex = poiActivationTs != null
    ? ltfCandles.findIndex((c) => c.ts >= poiActivationTs!)
    : -1;
  const poiActivationIndex = htfPoiValid && poiOriginIndex >= 0
    ? findPOITapIndex(ltfCandles, poi, poiOriginIndex)
    : null;
  const postPoiCandles = poiActivationIndex == null ? [] : ltfCandles.slice(poiActivationIndex);
  // Do not run a structure detector before POI activation. In particular, an
  // untouched POI must never surface as "Insufficient candles" or expose HL/LH.
  const waitingForPoiTap = poiActivationIndex == null;
  const postPoiChoch = waitingForPoiTap
    ? { valid: false, validationType: "NONE" as const, message: htfPoiValid ? "Waiting for price to tap the POI" : "No valid protected POI" }
    : measure("choch", () => detectCHoCH(postPoiCandles, direction, mode));
  const choch = postPoiChoch.valid && postPoiChoch.index != null
    ? { ...postPoiChoch, index: postPoiChoch.index + poiActivationIndex!, ts: ltfCandles[postPoiChoch.index + poiActivationIndex!]?.ts }
    : postPoiChoch;
  // Opposing structure is evaluated only after the actual POI tap. The
  // directional CHoCH above is already available; evaluate only the opposite
  // direction here instead of calling detectLatestCHoCH(), which recalculates
  // both directions and repeats the full directional structure scan.
  const oppositeDirection = direction === "LONG" ? "SHORT" : "LONG";
  const postPoiOpposing = waitingForPoiTap
    ? { valid: false, validationType: "NONE" as const, message: "Waiting for price to tap the POI" }
    : measure("latestChoch", () => detectCHoCH(postPoiCandles, oppositeDirection, mode));
  // Match detectLatestCHoCH's tie-break exactly: LONG wins equal-index ties.
  const postPoiLatest = !postPoiChoch.valid
    ? postPoiOpposing
    : !postPoiOpposing.valid
      ? postPoiChoch
      : (() => {
          const longResult = direction === "LONG" ? postPoiChoch : postPoiOpposing;
          const shortResult = direction === "SHORT" ? postPoiChoch : postPoiOpposing;
          return (longResult.index ?? -1) >= (shortResult.index ?? -1) ? longResult : shortResult;
        })();
  const latestChoch = postPoiLatest.valid && postPoiLatest.index != null
    ? { ...postPoiLatest, index: postPoiLatest.index + poiActivationIndex!, ts: ltfCandles[postPoiLatest.index + poiActivationIndex!]?.ts }
    : postPoiLatest;
  const opposingChochLive =
    latestChoch.valid &&
    latestChoch.direction !== direction &&
    !(bias.biasBosTs != null && latestChoch.ts != null && bias.biasBosTs > latestChoch.ts);

  // The POI must be touched first, then a new confirmed LTF structure/CHoCH must form.
  const tapped = poiActivationIndex != null && choch.valid && poiActivationIndex <= (choch.index ?? -1);
  // Executable reach: price must still be within striking distance of the limit entry,
  // otherwise the setup is historical, not tradable. Same rule live and in the backtest.
  const entryReach = Math.abs(poi.ob.mid - last.close);
  const poiInReach =
    input.requirePoiReach === false ? true : atr14 > 0 ? entryReach <= atr14 * 3 : true;
  const priceAtPOI = tapped && poiInReach;
  const chochQualified = choch.valid && !opposingChochLive && htfPoiValid && priceAtPOI;

  // ---- Dual-confirmation LTF race: confirmation-specific execution OB ----
  // Evaluate SCOB only on the post-POI stream. A pre-POI 3-bar pattern must
  // never qualify as the execution trigger for this setup.
  const scob = evaluateScob(waitingForPoiTap ? [] : postPoiCandles, direction);
  const scobAtPoi = htfPoiValid && setupReady && poiActivationIndex != null;
  // SCOB is an independent alternative; it must be directional and post-POI,
  // but does not require a separate CHoCH to be present.
  const scobFired = scobAtPoi && (scob.phase === "PRE_ENTRY" || scob.phase === "TRIGGERED");
  // Legacy post-POI detectors remain available for execution-OB construction and diagnostics.
  // Final trade confirmation is assigned from the institutional state machine below.
  let ltfTrigger: "CHOCH" | "SCOB" | undefined = chochQualified ? "CHOCH" : scobFired ? "SCOB" : undefined;
  const ltfConfirmed = ltfTrigger != null;

  // CHoCH pathway: bind the execution OB to a directional zone whose
  // displacement actually breaks the CHoCH reference level. The CHoCH and zone
  // detectors confirm structure independently, so requiring identical candle
  // indices incorrectly rejects valid structures. A zone is eligible only when
  // its displacement is no later than the CHoCH candle, its broken level is
  // crossed by that candle's body, and it had not already been mitigated at
  // confirmation time. Later mitigation is allowed because it can represent
  // the subsequent execution tap rather than a stale zone.
  const executionPoi = ltfTrigger === "CHOCH" && choch.index != null
    ? (() => {
        const chochLocalIndex = choch.index! - poiActivationIndex!;
        const confirmation = postPoiCandles[chochLocalIndex];
        if (!confirmation) return null;
        const zones = detectSMCZones(postPoiCandles).zones
          .filter((z) => z.direction === direction)
          .filter((z) => z.displacementIndex <= chochLocalIndex)
          .filter((z) => z.mitigatedIndex == null || z.mitigatedIndex > chochLocalIndex)
          .filter((z) => direction === "LONG"
            ? confirmation.close > z.brokenLevel
            : confirmation.close < z.brokenLevel)
          .sort((a, b) => b.displacementIndex - a.displacementIndex || b.score - a.score);
        const z = zones[0];
        if (!z) return null;
        return {
          ob: { high: z.high, low: z.low, mid: z.mid, direction, ts: z.ts },
          fvg: { high: z.fvg.high, low: z.fvg.low, mid: (z.fvg.high + z.fvg.low) / 2, direction, ts: postPoiCandles[z.fvg.index]?.ts ?? z.ts },
          status: "VALID_PROTECTED" as const,
          label: direction === "LONG" ? "Protected Low" as const : "Protected High" as const,
        };
      })()
    : ltfTrigger === "SCOB" && scob.candle1
      ? (() => {
          const c1 = scob.candle1!;
          const c2 = scob.candle2!;
          const high = c1.high, low = c1.low;
          const mid = (c1.open + c1.close) / 2;
          const fvgHigh = direction === "LONG" ? c2.low : c1.low;
          const fvgLow = direction === "LONG" ? c1.high : c2.high;
          return {
            ob: { high, low, mid, direction, ts: c1.ts },
            fvg: { high: fvgHigh, low: fvgLow, mid: (fvgHigh + fvgLow) / 2, direction, ts: c2.ts },
            status: "VALID_PROTECTED" as const,
            label: direction === "LONG" ? "Protected Low" as const : "Protected High" as const,
          };
        })()
      : null;
  let executionObValid = executionPoi?.status === "VALID_PROTECTED";
  let entryA = executionObValid ? executionPoi!.fvg?.mid ?? executionPoi!.ob.mid : poi.ob.mid;
  let entryB = executionObValid ? executionPoi!.ob.mid : poi.ob.mid;
  // New institutional state machine is the sole Core SMC authorization source.
  // It consumes only closed native HTF/LTF candles and keeps the checklist presentation intact.
  // Capture the exact protected→external range used by the authoritative
  // institutional engine. Reporting must not substitute the parallel legacy
  // POI detector's range, which can be different or unavailable.
  const institutionalPdRange =
    Number.isFinite(institutional.protectedLevel) &&
    Number.isFinite(institutional.externalLiquidity) &&
    Number.isFinite(institutional.equilibrium) &&
    institutional.protectedLevel! > 0 &&
    institutional.externalLiquidity! > 0
      ? {
          high: Math.max(institutional.protectedLevel!, institutional.externalLiquidity!),
          low: Math.min(institutional.protectedLevel!, institutional.externalLiquidity!),
          equilibrium: institutional.equilibrium!,
        }
      : null;
  const validInstitutionalPdRange = !!institutionalPdRange &&
    institutionalPdRange.high > institutionalPdRange.low &&
    institutionalPdRange.equilibrium >= institutionalPdRange.low &&
    institutionalPdRange.equilibrium <= institutionalPdRange.high;
  // Planning levels remain anchored to the Primary HTF OB/SL until a valid
  // post-tap CHoCH-linked LTF Execution OB exists. This fallback is for the
  // active plan only; executionObValid remains false and cannot authorize a trade.
  executionObValid = institutional.executionEntry != null &&
    institutional.executionObHigh != null && institutional.executionObLow != null &&
    institutional.executionFvgHigh != null && institutional.executionFvgLow != null;
  entryB = institutional.activeEntry ?? Number.NaN;
  entryA = executionObValid && institutional.executionFvgHigh != null && institutional.executionFvgLow != null
    ? (institutional.executionFvgHigh + institutional.executionFvgLow) / 2
    : institutional.activeEntry ?? Number.NaN;
  const checklistLifecycle = deriveChecklistLifecycle(canonicalSweep, institutional);
  // The institutional engine is the single authority for setup confirmation. The
  // legacy setup1/setup2 POI path can be unset even after the state machine has
  // confirmed IDM sweep → primary OB tap → post-tap LTF structure. Do not let
  // that parallel detector veto an already-authorized institutional setup.
  ltfTrigger = institutional.authorized ? (institutional.ltfConfirmation ?? undefined) : undefined;

  // ---- Stop loss: SafeAnchor ± matrix-routed ATR buffer ± spread buffer -----
  // Route 1 (A/B): 2.0×ATR(MTF). Route 2 (C/D): 1.8×ATR(LTF).
  const spread = estimatedSpread(last.close, symbol, input.assetType);
  const rb = riskBuffer(matrix, ltfCandles, views.mtf, spread);
  const slBuffer = rb.total;
  // The final execution stop must sit beyond BOTH the primary POI OB boundary
  // and the HTF swept protected extreme. Never fall back to a stop on the
  // wrong side of the entry when either structural anchor is unavailable.
  const stopLoss = institutional.stopLoss ?? Number.NaN;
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

  // TP2 is the opposing external boundary of the validated protected-level dealing range.
  // Without that canonical range there is no valid target and no trade authorization.
  const tp2 = institutional.tp2 ?? Number.NaN;
  // TP1 is exactly halfway from the executable entry to external-liquidity TP2.
  const tp1 = Number.isFinite(tp2) ? entryB + (tp2 - entryB) * 0.5 : Number.NaN;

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
  const fibValid = fibRangeValid &&
    executionObValid &&
    validFibEntry(entryB, swingHigh, swingLow, direction);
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
      passed: institutional.validStructure,
      detail: institutional.validStructure
        ? `Setup 3 confirmed ${direction} HTF protected structure and displacement.`
        : institutional.reasons[0] ?? "Institutional HTF structure is not confirmed.",
    },
    {
      key: "liq_sweep",
      label: direction === "LONG" ? "Liquidity Sweep (SSL raid)" : "Liquidity Sweep (BSL raid)",
      passed: institutional.validStructure,
      detail: institutional.validStructure
        ? `Setup 3 protected-level sweep confirmed at ${institutional.protectedLevel}.`
        : institutional.reasons[0] ?? "No confirmed institutional protected-level sweep.",
    },
    {
      key: "choch",
      label: `LTF CHoCH + Mandatory FVG (${mode})`,
      passed: checklistLifecycle.ltfConfirmed,
      detail: checklistLifecycle.ltfConfirmed
        ? `Confirmed post-tap CHoCH, displacement-linked FVG and fresh LTF Execution OB · proximal entry ${institutional.executionEntry}.`
        : institutional.reasons.find(r => r.includes("CHoCH") || r.includes("Execution OB")) ?? "Waiting for post-IDM-sweep Primary OB tap, CHoCH displacement and mandatory FVG",
    },
    {
      key: "loading_zone",
      label: `Loading Zone + Inducement (${poiTrack} ${poiOrigin} POI)`,
      passed: checklistLifecycle.idmSweep && checklistLifecycle.primaryObTapped,
      detail: checklistLifecycle.idmSweep && checklistLifecycle.primaryObTapped
        ? `Institutional IDM swept before primary OB tap · IDM ${institutional.idmLevel}`
        : institutional.reasons.find(r => r.includes("inducement") || r.includes("OB has not")) ?? "Awaiting IDM sweep followed by primary OB tap",
    },
    {
      key: "premium_discount",      label: direction === "LONG" ? "Discount entry (< 0.50 fib)" : "Premium entry (> 0.50 fib)",
      passed: institutional.premiumDiscount === (direction === "LONG" ? "DISCOUNT" : "PREMIUM") && institutional.rr >= MIN_INSTITUTIONAL_RR,
      detail: `Institutional ${institutional.premiumDiscount} · RR ${institutional.rr.toFixed(2)} · ${institutional.reasons.find(r => r.includes("premium/discount") || r.includes(`${MIN_INSTITUTIONAL_RR.toFixed(1)}R`)) ?? "External-liquidity target validated"}`,
    },
    { key: "unswept_pools", label: "Un-swept pools beyond SL", passed: institutional.validStructure && institutional.stopLoss != null, detail: institutional.validStructure && institutional.stopLoss != null ? "Setup 3 stop is anchored beyond its swept protected liquidity and primary OB; no legacy pool veto." : "Setup 3 has not established valid protected-liquidity stop geometry." }
  ];

  // The un-swept-pools rule is advisory: a 5/6 pass where the ONLY failure is un-swept
  // liquidity beyond SL still validates the core engine and books the full 35 points.
  const stopGeometryValid = Number.isFinite(stopLoss) &&
    (direction === "LONG" ? stopLoss < entryB : stopLoss > entryB);
  const coreSMCValid = institutional.authorized && stopGeometryValid;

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
    rr: risk > 0 && Number.isFinite(tp2) ? Math.abs(tp2 - entryB) / risk : 0,
  };

  const failureReasons: string[] = [];
  if (!stopGeometryValid) failureReasons.push(direction === "LONG"
    ? "Invalid LONG stop geometry: SL must be below the primary OB low and swept protected liquidity."
    : "Invalid SHORT stop geometry: SL must be above the primary OB high and swept protected liquidity.");
  if (!checklist[0].passed) failureReasons.push(`${matrix.htf} is ranging — the whales haven't picked a side. We wait.`);
  if (!checklist[1].passed) failureReasons.push("The whales haven't raided the honey pot yet. We are staying in the boat.");
  if (!checklist[2].passed) failureReasons.push("CHoCH did not break the pre-raid level");
  if (!executionObValid) failureReasons.push("No distinct confirmed LTF execution Order Block formed after the primary POI tap");
  else if (!fibValid) failureReasons.push(direction === "LONG"
    ? "Invalid LONG Fib positioning: proximal LTF execution OB entry must be in the HTF discount zone"
    : "Invalid SHORT Fib positioning: proximal LTF execution OB entry must be in the HTF premium zone");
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
    inducement: { price: institutional.idmLevel ?? 0, state: checklistLifecycle.idmSweep ? "swept" : "pending" },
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
    entryPdZone: entryZone,
    institutionalRejectionReasons: institutional.reasons,
    checklist,
    confluence,
    rr,
    winRateProjection: Math.min(95, 40 + confluence.total * 0.55),
    criticalFilterFailed,
    failureReasons,
    tradeStatus: confluence.triggered && ltfTrigger != null && !(ltfTrigger === "SCOB" && scob.phase === "PRE_ENTRY") ? "Execution Triggered" : "Waiting For Entry",
    choch,
    poi,
    institutionalOb: institutional.obHigh != null && institutional.obLow != null && institutional.obTs != null
      ? { high: institutional.obHigh, low: institutional.obLow, mid: (institutional.obHigh + institutional.obLow) / 2, direction, ts: institutional.obTs }
      : null,
    institutionalExecutionOb: institutional.executionObHigh != null && institutional.executionObLow != null && institutional.executionObTs != null
      ? { high: institutional.executionObHigh, low: institutional.executionObLow, mid: (institutional.executionObHigh + institutional.executionObLow) / 2, direction, ts: institutional.executionObTs }
      : null,
    institutionalExecutionFvg: institutional.executionFvgHigh != null && institutional.executionFvgLow != null && institutional.executionFvgTs != null
      ? { high: institutional.executionFvgHigh, low: institutional.executionFvgLow, mid: (institutional.executionFvgHigh + institutional.executionFvgLow) / 2, direction, ts: institutional.executionFvgTs }
      : null,
    poiTrack,
    htfPdQualified,
    extremePoiFibPercent: institutional.obHigh != null && institutional.obLow != null && validInstitutionalPdRange
      ? fibLevel((institutional.obHigh + institutional.obLow) / 2, institutionalPdRange!.high, institutionalPdRange!.low) * 100
      : null,
    extremePoiPdRange: validInstitutionalPdRange ? institutionalPdRange : null,
    // Setup 1 and Setup 2 are paused as authorization models. The institutional state machine is Setup 3 and the sole authorization source.
    setupModel: institutional.authorized ? "SETUP_3_INSTITUTIONAL" : "NONE",
    setupState,
    ltfTrigger,
    ltfChochType: ltfTrigger === "CHOCH" ? (institutional.ltfChochType ?? undefined) : undefined,
    scob: { phase: ltfTrigger === "SCOB" ? scob.phase : scob.phase === "CANCELLED" && scobAtPoi ? "CANCELLED" : "NONE", reason: scob.reason, entry: scob.entry, anchor: scob.anchor, candle1Ts: scob.candle1?.ts },
    protectedLow: direction === "LONG" ? canonicalProtected?.price : undefined,
    protectedHigh: direction === "SHORT" ? canonicalProtected?.price : undefined,
    spread,
    slRoute: rb.route,
  };
}

