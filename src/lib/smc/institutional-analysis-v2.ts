import type { AnalysisResult, Candle, Direction } from "./types";
import type { ProcessInput } from "./pipeline";
import { evaluateInstitutionalSMC, type InstitutionalSMCResult } from "./institutional-engine-v2";
import { scoreConfluence } from "./confluence";
import { fibLevel as calculateFibLevel, fibZone as classifyFibZone } from "./fib";
import { atr } from "./atr";

function timeframeMs(tf: ProcessInput["matrix"]["ltf"]): number {
  switch (tf) {
    case "M1": return 60_000;
    case "M5": return 300_000;
    case "M15": return 900_000;
    case "M30": return 1_800_000;
    case "1H": return 3_600_000;
    case "4H": return 14_400_000;
    case "1D": return 86_400_000;
  }
}

function killzoneAt(ts: number): AnalysisResult["killzone"] {
  const date = new Date(ts);
  const minute = date.getUTCHours() * 60 + date.getUTCMinutes();
  if (minute >= 420 && minute < 600) return { name: "LONDON", active: true };
  if (minute >= 720 && minute < 900) return { name: "NEW YORK", active: true };
  return { name: "OFF", active: false };
}

function nearestAbove(values: number[], price: number): number {
  return values.filter((value) => Number.isFinite(value) && value > price).sort((a, b) => a - b)[0] ?? price;
}
function nearestBelow(values: number[], price: number): number {
  return values.filter((value) => Number.isFinite(value) && value < price).sort((a, b) => b - a)[0] ?? price;
}

/**
 * Active production pipeline adapter. It deliberately does not call the former
 * multi-layer legacy SMC pipeline: the new institutional state machine owns
 * direction, structure, POI, IDM chronology, execution and risk authorization.
 */
export function processInstitutionalSMCAnalysis(input: ProcessInput): AnalysisResult {
  // Protected/external structure is matrix-specific and must come exclusively
  // from that matrix's HTF stream. Never silently replace it with LTF internals.
  const structure = input.htfCandles ?? [];
  const execution = input.ltfCandles;
  const last = execution.at(-1) ?? structure.at(-1);
  if (!last) throw new Error("Institutional SMC requires at least one closed candle.");

  const engineConfig = {
    pivotLookback: 3,
    minRiskReward: 3,
    slBufferPercent: 0.0003,
    // Killzone is contextual/advisory only; it must never block an otherwise valid setup.
    enforceKillzones: false,
    candleDurationMs: timeframeMs(input.matrix.ltf),
    structureCandleDurationMs: timeframeMs(input.matrix.htf),
  };
  const structureTail = structure.at(-1);
  const structureKey = `${input.symbol}|${input.matrix.name}|${structure.length}|${structure[0]?.ts ?? 0}|${structureTail?.ts ?? 0}`;
  let confirmedStructure = input.structureCache?.institutionalStructures?.get(structureKey);
  if (!confirmedStructure) {
    confirmedStructure = evaluateInstitutionalSMC(structure, [], engineConfig);
    const cache = input.structureCache?.institutionalStructures;
    if (cache) {
      cache.set(structureKey, confirmedStructure);
      const capacity = input.structureCache?.maxEntries ?? 256;
      if (cache.size > capacity) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
    }
  }
  const state = evaluateInstitutionalSMC(structure, execution, engineConfig, confirmedStructure);
  const direction: Direction = state.trend === -1 ? "SHORT" : "LONG";
  const currentPrice = last.close;
  const externalRange = state.externalDealingRange;
  const hasAnchoredRange = !!externalRange &&
    externalRange.high.price > externalRange.low.price &&
    (direction === "LONG"
      ? state.protectedLow?.price === externalRange.low.price &&
        externalRange.high.kind === "HIGH"
      : state.protectedHigh?.price === externalRange.high.price &&
        externalRange.low.kind === "LOW");
  const activeOb = state.plan?.ob
    ?? [...state.orderBlocks].reverse().find((ob) =>
      ob.direction === direction && !ob.invalidated && hasAnchoredRange && externalRange &&
      (direction === "LONG"
        ? ob.low > state.protectedLow!.price && ob.high < externalRange.high.price
        : ob.high < state.protectedHigh!.price && ob.low > externalRange.low.price));
  const entry = state.plan?.entry ?? (activeOb ? (activeOb.high + activeOb.low) / 2 : currentPrice);
  const stopLoss = state.plan?.stopLoss ?? (selectedSweep
    ? direction === "LONG" ? selectedSweep.wick - stopBuffer : selectedSweep.wick + stopBuffer
    : currentPrice);
  const tp1 = state.plan?.tp1 ?? currentPrice;
  const tp2 = state.plan?.tp2 ?? currentPrice;
  const rrValue = state.plan?.riskReward ?? 0;
  const bsl = nearestAbove(state.weakHighs.map((p) => p.price), currentPrice);
  const ssl = nearestBelow(state.weakLows.map((p) => p.price), currentPrice);
  const protectedHigh = state.protectedHigh?.price;
  const protectedLow = state.protectedLow?.price;
  const rangeValid = hasAnchoredRange;
  const rangeHigh = rangeValid ? externalRange!.high.price : undefined;
  const rangeLow = rangeValid ? externalRange!.low.price : undefined;
  const equilibrium = rangeValid ? rangeLow! + 0.5 * (rangeHigh! - rangeLow!) : NaN;
  // Canonical fib orientation: 0% = external range low, 100% = external range high.
  // This keeps the displayed percentage consistent with the checklist thresholds:
  // below 50% is discount; above 50% is premium.
  const fibLevel = rangeValid ? calculateFibLevel(currentPrice, rangeHigh!, rangeLow!) : 0.5;
  const fibZone: AnalysisResult["fibZone"] = !rangeValid
    ? "EQUILIBRIUM"
    : classifyFibZone(fibLevel);
  const inCorrectArray = direction === "LONG"
    ? rangeValid && fibLevel < 0.5
    : rangeValid && fibLevel > 0.5;
  const latestExecutionTs = execution.at(-1)?.ts;
  const ltfConfirmationCurrent = state.ltfConfirmationTs != null && state.ltfConfirmationTs === latestExecutionTs;
  const selectedSweep = state.plan?.sweptLiquidity ?? (activeOb
    ? state.sweeps.find((sweep) =>
        sweep.index === activeOb!.sweepIndex &&
        sweep.side === (direction === "LONG" ? "SSL" : "BSL"))
    : undefined);
  const relevantSweep = selectedSweep ?? [...state.sweeps].reverse().find((sweep) => sweep.side === (direction === "LONG" ? "SSL" : "BSL"));
  const stopAnchor = selectedSweep?.wick;
  const stopBuffer = stopAnchor == null ? 0 : Math.abs(stopAnchor) * engineConfig.slBufferPercent;
  const protectedPivot = direction === "LONG" ? state.protectedLow : state.protectedHigh;
  const stopBeyondProtectedLevel = protectedPivot
    ? direction === "LONG" ? stopLoss < protectedPivot.price : stopLoss > protectedPivot.price
    : null;
  const unsweptBeyondStop = direction === "LONG"
    ? state.weakLows.filter((pivot) => pivot.price < stopLoss).length
    : state.weakHighs.filter((pivot) => pivot.price > stopLoss).length;
  const signalTime = (state.ltfConfirmationTs ?? last.ts) + timeframeMs(input.matrix.ltf);
  const killzone = killzoneAt(signalTime);
  // The upgraded institutional engine is the sole strategy authority.
  // Legacy S&D, CRT, breakout/retest and horizontal-SR detectors are deliberately
  // disconnected from the live analysis path; they cannot influence trade state
  // or advisory scoring. Keep the shared score shape for UI compatibility.
  const confluence = scoreConfluence({
    coreSMCValid: state.authorized,
    sdVolumeBacked: false,
    crtVelocity: false,
    breakoutRetest: false,
    horizontalSR: false,
  });
  const checklist = [
    { key: "htf_bias", label: "HTF Bias Alignment", passed: state.trend !== 0, detail: state.trend === 0 ? "No confirmed directional HTF body-close structure" : `${input.matrix.htf} ${direction} · confirmed structural direction` },
    { key: "liq_sweep", label: direction === "LONG" ? "Liquidity Sweep (SSL raid)" : "Liquidity Sweep (BSL raid)", passed: !!relevantSweep, detail: relevantSweep ? `${relevantSweep.side} raided @ ${relevantSweep.level}` : "Required directional liquidity sweep not confirmed" },
    { key: "choch", label: "CHoCH + FVG / LTF Confirmation", passed: ltfConfirmationCurrent, detail: ltfConfirmationCurrent ? "Fresh LTF CHoCH / engulfing on the latest closed candle" : "Waiting for a fresh LTF shift after POI tap" },
    { key: "loading_zone", label: "Loading Zone + Inducement", passed: state.inducement != null && state.poiTapTs != null, detail: state.inducement ? `IDM ${state.inducement.level} swept before OB tap` : "Awaiting confirmed inducement sweep and subsequent OB tap" },
    { key: "premium_discount", label: direction === "LONG" ? "Discount entry (< 0.50 fib)" : "Premium entry (> 0.50 fib)", passed: inCorrectArray, detail: rangeValid ? `Market ${(fibLevel * 100).toFixed(0)}% (${fibZone}) · EQ ${equilibrium}` : "External HTF dealing range not yet established" },
    { key: "unswept_pools", label: "Un-swept pools beyond SL", passed: unsweptBeyondStop === 0, detail: unsweptBeyondStop ? `${unsweptBeyondStop} opposing pool(s) beyond structural stop` : "No identified weak liquidity beyond SL" },
  ];
  const poi = {
    ob: activeOb
      ? { high: activeOb.high, low: activeOb.low, mid: (activeOb.high + activeOb.low) / 2, direction, ts: activeOb.ts }
      : { high: 0, low: 0, mid: 0, direction, ts: 0 },
    status: activeOb ? "VALID_PROTECTED" as const : "PENDING" as const,
    label: direction === "LONG" ? "Protected Low" as const : "Protected High" as const,
    inducementPrice: state.inducement?.level,
    inducementTs: state.inducement?.pivotTs,
  };
  const latestChoch = [...state.events].reverse().find((event) => event.kind === "CHoCH");
  const confirmationIndex = state.ltfConfirmationTs == null
    ? undefined
    : execution.findIndex((candle) => candle.ts === state.ltfConfirmationTs);
  const choch = ltfConfirmationCurrent
    ? {
        valid: true,
        validationType: "BODY_CHOCH_STRICT" as const,
        preRaidLevel: latestChoch?.level,
        message: "Confirmed lower-timeframe CHoCH / engulfing after inducement sweep and first OB tap",
        index: confirmationIndex,
        ts: state.ltfConfirmationTs,
        direction,
      }
    : {
        valid: false,
        validationType: "NONE" as const,
        preRaidLevel: latestChoch?.level,
        message: latestChoch ? `HTF CHoCH ${latestChoch.direction}; awaiting LTF confirmation` : "No confirmed CHoCH event",
        index: latestChoch?.index,
        ts: latestChoch?.ts,
        direction: latestChoch?.direction,
      };
  const reasons = [...state.blockedReasons];
  if (!inCorrectArray && !reasons.some((reason) => reason.includes("premium") || reason.includes("discount"))) reasons.push("Market is outside the required Premium/Discount array.");
  const setupQuality = {
    grade: state.authorized ? "A" as const : activeOb ? "C" as const : "BLOCKED" as const,
    status: state.authorized ? "READY" as const : activeOb ? "FORMING" as const : "BLOCKED" as const,
    score: confluence.total,
    passedModules: confluence.modules.filter((module) => module.passed).length,
    totalModules: confluence.modules.length,
    coreValid: state.authorized,
    poiValid: !!activeOb,
    ltfConfirmed: state.ltfConfirmationTs != null,
    confluenceQualified: state.authorized,
    reasons,
  };
  const marketRegime = {
    regime: state.trend === 0 ? "UNKNOWN" as const : "TRENDING" as const,
    direction: state.trend === 0 ? null : direction,
    volatility: "UNKNOWN" as const,
    confidence: state.trend === 0 ? "LOW" as const : "MEDIUM" as const,
    efficiencyRatio: null,
    volatilityRatio: null,
    htfBias: state.trend === 0 ? "RANGING" as const : direction,
    mtfBias: "RANGING" as const,
    htfSamples: structure.length,
    mtfSamples: input.mtfCandles?.length ?? 0,
    reason: "Derived from confirmed OHLC structure only.",
  };
  const risk = Math.abs(entry - stopLoss);
  const tp1GeometryValid = direction === "LONG" ? tp1 > entry && tp1 < tp2 : tp1 < entry && tp1 > tp2;
  return {
    symbol: input.symbol,
    matrix: input.matrix,
    mode: input.mode,
    direction,
    currentPrice,
    dealingRange: rangeValid ? { high: rangeHigh!, low: rangeLow!, equilibrium } : undefined,
    atr14: atr(execution, 14),
    entryAggressive: entry,
    entryConservative: entry,
    stopLoss,
    inducement: state.inducement
      ? { price: state.inducement.level, state: "swept" as const }
      : { price: 0, state: "no IDM" as const },
    tp1,
    tp2,
    targetAudit: {
      tp1Source: state.plan?.tp1Source ?? "TWO_R_FALLBACK",
      tp2Source: state.plan ? "DEALING_RANGE" : "NO_VALID_TARGET",
      targetTimeframe: input.matrix.htf,
      targetLiquidityTs: state.plan?.tp2Ts,
      targetLiquidityPrice: state.plan?.tp2,
      availableOpposingPools: direction === "LONG" ? state.weakHighs.length : state.weakLows.length,
    },
    bsl,
    ssl,
    bslDistancePct: currentPrice ? Math.abs((bsl - currentPrice) / currentPrice) * 100 : 0,
    sslDistancePct: currentPrice ? Math.abs((ssl - currentPrice) / currentPrice) * 100 : 0,
    unsweptPools: unsweptBeyondStop,
    killzone,
    htfBias: state.trend === 0 ? "RANGING" : direction,
    biasReason: state.trend === 0 ? "Awaiting confirmed HTF BOS/CHoCH" : `Confirmed ${direction} structure`,
    biasTimeframe: input.matrix.htf,
    counterTrendAllowed: false,
    counterTrendReason: "Counter-trend override is not part of the institutional authorization model.",
    fibLevel,
    fibZone,
    checklist,
    confluence,
    stopAudit: selectedSweep && activeOb ? {
      anchorPrice: selectedSweep.wick,
      anchorSource: "OB_RELATIVE_LIQUIDITY_SWEEP",
      atrBuffer: 0,
      spreadBuffer: 0,
      totalBuffer: stopBuffer,
      protectedLevel: protectedPivot?.price,
      protectedLevelTs: protectedPivot?.ts,
      protectedLevelIndex: protectedPivot?.index,
      protectedLevelTimeframe: input.matrix.htf,
      poiOriginTs: activeOb.ts,
      protectedLevelAfterPoi: protectedPivot ? protectedPivot.ts > activeOb.ts : undefined,
      protectedLevelDistanceFromPoi: protectedPivot ? Math.abs(
        protectedPivot.price - (direction === "LONG" ? activeOb.low : activeOb.high)
      ) : undefined,
      protectedLevelDistanceFromEntry: protectedPivot ? Math.abs(protectedPivot.price - entry) : undefined,
      stopBeyondProtectedLevel,
      stopDistanceFromProtectedLevel: protectedPivot ? Math.abs(stopLoss - protectedPivot.price) : undefined,
    } : undefined,
    rr: { profile: state.plan ? "B_STRUCTURAL" : "NONE", entry, stopLoss, tp1, tp2, rr: rrValue },
    setupQuality,
    marketRegime,
    winRateProjection: 0,
    criticalFilterFailed: !state.authorized,
    failureReasons: reasons,
    tradeStatus: state.authorized && tp1GeometryValid && risk > 0 ? "Execution Triggered" : "Waiting For Entry",
    choch,
    poi,
    poiTrack: "EXTREME",
    setupModel: activeOb ? "SETUP_1_INDUCED_OB" : "NONE",
    setupState: state.authorized ? "AUTHORIZED" : "TRACKING",
    setup1Lifecycle: state.inducement ? {
      idm: state.inducement.level,
      idmTf: input.matrix.ltf,
      idmTs: state.inducement.pivotTs,
      sweepTs: state.inducement.sweptTs,
      poiTapTs: state.poiTapTs,
    } : undefined,
    ltfTrigger: ltfConfirmationCurrent ? "CHOCH" : "NONE",
    poiOrigin: "HTF",
    liquiditySweep: {
      swept: !!relevantSweep,
      timeframe: input.matrix.htf,
      ts: relevantSweep?.ts,
      price: relevantSweep?.wick,
      level: relevantSweep?.level,
      index: relevantSweep?.index,
      message: relevantSweep ? `${relevantSweep.side} sweep confirmed` : "No directional liquidity sweep",
    },
    protectedLow,
    protectedHigh,
    institutionalEngine: state,
  };
}
