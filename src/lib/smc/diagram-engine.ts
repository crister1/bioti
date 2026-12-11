/**
 * BIÓTI — 16-diagram institutional upgrade layer.
 *
 * Runs AFTER the core pipeline (and the BTC modifier) and never touches the 5 core scoring engines.
 * It can do exactly three things to a result:
 *   1. AUDIT   — attach `institutional` (every diagram rule, pass/fail, with detail).
 *   2. DEMOTE  — when a HARD rule fails on a setup that was passing, drop the Core SMC module (−35)
 *                so the trade is no longer "Execution Triggered".
 *   3. RESCUE  — when the ONLY missing piece is the LTF confirmation, accept a valid Unicorn / IFVG
 *                entry model (diagram 9/10 models 3-4) and book the Core SMC module.
 * Plus a widen-only stop repair (diagram 16). Everything is tunable in DIAGRAM_POLICY.
 */
import type { AnalysisResult, ChecklistRule, DiagramCheck, InstitutionalAudit, LtfModel, Mode } from "./types";
import type { ProcessInput } from "./pipeline";
import { buildTimeframeViews } from "./matrix";
import { estimatedSpread, riskBuffer } from "./institutional";
import { OTE_MAX, OTE_MIN, buildProtectedDealingRange, oteBand, readDepth } from "./dealing-range";
import { evaluateObCriteria } from "./poi-validation";
import { evaluateLtfTraps, touchIndices, type TrapReport } from "./ltf-confirmation";
import { detectFlipBlocks, evaluateFlipEntryModels, type FlipEntryModel } from "./flip-blocks";
import { planInstitutionalStop, type StopPlan } from "./stop-placement";

export interface DiagramPolicy {
  /** Diagram 1-4/15: POI must sit in discount (LONG) / premium (SHORT) of the protected dealing range. */
  poiHalfHard: boolean;
  /** Diagram 13/14: sweep + FVG + BOS + unspent. */
  obCriteriaHard: boolean;
  /** Diagram 11 #1: CHoCH needs a liquidity sweep at the POI first. */
  ltfSweepHard: boolean;
  /** Diagram 11 #2: CHoCH must be a displacement candle. */
  displacementHard: boolean;
  /** Diagram 11 #3: CHoCH must print after the POI tap. */
  prematureHard: boolean;
  /** Diagram 11 #4: SCOB sweep candle must grab swing liquidity. */
  scobGrabHard: boolean;
  /** Diagram 16: stop must be structural and clear of equal-liquidity. */
  stopHard: boolean;
  /** Diagram 9/10 models 3-4 may supply the LTF confirmation. */
  rescueModels: boolean;
  maxObTaps: number;
  minRr: number;
}

export const DIAGRAM_POLICY: Record<Mode, DiagramPolicy> = {
  strict: {
    poiHalfHard: true, obCriteriaHard: true, ltfSweepHard: true, displacementHard: true,
    prematureHard: true, scobGrabHard: true, stopHard: true, rescueModels: true, maxObTaps: 1, minRr: 1.0,
  },
  frequency: {
    poiHalfHard: true, obCriteriaHard: false, ltfSweepHard: true, displacementHard: false,
    prematureHard: true, scobGrabHard: true, stopHard: false, rescueModels: true, maxObTaps: 99, minRr: 1.0,
  },
};

const f = (n: number) => (Number.isFinite(n) ? String(Number(n.toPrecision(7))) : "—");
const clamp100 = (n: number) => Math.min(100, Math.max(0, Math.round(n * 100) / 100));
const skipped = (reason: string): InstitutionalAudit => ({ applied: false, skippedReason: reason, checks: [], blocked: false, ltfModel: "NONE" });

const CHECKLIST_KEY_FOR: Record<string, string | undefined> = {
  poi_half: "loading_zone",
  poi_intact: "loading_zone",
  ob_criteria: "loading_zone",
  ltf_sweep: "choch",
  ltf_displacement: "choch",
  ltf_after_tap: "choch",
  ltf_scob_grab: "choch",
};

/**
 * @param opts.full compute the audit even for results that cannot be acted on (live UI). The
 *   backtester leaves it false so the heavy detectors only run on genuine candidates.
 */
export function applyDiagramUpgrade(res: AnalysisResult, input: ProcessInput, opts: { full?: boolean } = {}): AnalysisResult {
  const full = opts.full === true;
  if (res.hierarchyOverride?.active) return full ? { ...res, institutional: skipped("M15→M5 hierarchy-override result") } : res;
  if (res.poi.status !== "VALID_PROTECTED") return full ? { ...res, institutional: skipped("no valid POI yet") } : res;

  const policy = DIAGRAM_POLICY[res.mode];
    const core = res.confluence.modules.find((m) => m.key === "CORE_SMC");
  const corePassed = !!core?.passed;
  const chochRule = res.checklist.find((r) => r.key === "choch");
  const onlyChochFailing =
    !!chochRule && !chochRule.passed && res.checklist.every((r) => r.passed || r.key === "unswept_pools" || r.key === "choch");
  // Main core logic: evaluate all candidates with a valid POI so institutional models (Unicorn/IFVG) and traps execute
  if (!corePassed && !onlyChochFailing && res.ltfTrigger === "NONE" && !full) return res;

  // ---- inputs ------------------------------------------------------------
  const dir = res.direction;
  const ltf = input.ltfCandles;
  const agg = buildTimeframeViews(res.matrix, ltf);
  const mtf = (input.mtfCandles?.length ?? 0) >= 30 ? input.mtfCandles! : agg.mtf;
  const htf = (input.htfCandles?.length ?? 0) >= 30 ? input.htfCandles! : agg.htf;
  const extremeSrc = htf.length >= 12 ? htf : mtf;
  const tol = res.atr14 * 0.5;
  const poiBand = { high: res.poi.ob.high, low: res.poi.ob.low };
  const range = buildProtectedDealingRange(extremeSrc, dir, dir === "LONG" ? res.protectedLow : res.protectedHigh);
  const checks: DiagramCheck[] = [];
  const add = (c: DiagramCheck) => checks.push(c);

  // ---- Diagrams 1-4: dealing range & MTF fractal half ---------------------
  add({
    key: "dealing_range", label: "Protected dealing range (swing → external swing)", diagrams: [1, 2, 3, 4], passed: !!range, hard: false,
    detail: range
      ? `${range.anchor === "PROTECTED_SWING" ? "protected" : "extreme-fallback"} ${f(range.low)} → ${f(range.high)} · EQ ${f(range.equilibrium)} · TP magnet ${f(range.externalTarget)}`
      : "no measurable dealing range",
  });
  const poiDepth = range ? readDepth(res.poi.ob.mid, range, dir) : null;
  add({
    key: "poi_half", diagrams: [1, 2, 3, 4, 15],
    label: dir === "LONG" ? "POI in discount of the dealing range" : "POI in premium of the dealing range",
    passed: poiDepth ? poiDepth.correctHalf : true,
    hard: policy.poiHalfHard && !!poiDepth,
    detail: poiDepth
      ? poiDepth.beyondProtected
        ? `POI sits beyond the protected swing (${(poiDepth.depth * 100).toFixed(0)}%) — range broken`
        : `POI at ${(poiDepth.depth * 100).toFixed(0)}% retracement (needs 50–100%)`
      : "range unavailable — gate skipped",
  });

  // ---- Diagram 6 (right/left): POI failure ---------------------------------
  const touches = touchIndices(ltf, poiBand, tol, Math.max(0, ltf.length - 30));
  const firstTouch = touches.length ? touches[0] : -1;
  const failed =
    firstTouch >= 0 &&
    ltf.slice(firstTouch).some((c) => (dir === "LONG" ? c.close < poiBand.low - tol : c.close > poiBand.high + tol));
  add({
    key: "poi_intact", label: "POI not failed (no body close through its far edge)", diagrams: [6], passed: !failed, hard: true,
    detail: failed ? "price closed through the POI — POI failure / stop hunt" : "POI intact",
  });

  // ---- Diagrams 13-14: OB selection rules ---------------------------------
  if (res.setupModel === "SETUP_1_INDUCED_OB") {
    const ob = evaluateObCriteria(extremeSrc, dir, res.poi.ob.ts, { maxTaps: policy.maxObTaps });
    add({ key: "ob_criteria", label: "Order block: sweep + FVG + BOS · unspent", diagrams: [13, 14], passed: ob.passed, hard: policy.obCriteriaHard && ob.found, detail: ob.summary });
  }

  // ---- Diagrams 5-6: inducement --------------------------------------------
  const idmOk = res.setupModel === "SETUP_1_INDUCED_OB" || res.setupModel === "SETUP_2_LIQUIDITY_RAID";
  add({
    key: "inducement", label: "Inducement / liquidity swept into the POI", diagrams: [5, 6], passed: idmOk, hard: false,
    detail: res.setupModel === "SETUP_1_INDUCED_OB" ? "IDM swept ≥0.1 pip before the POI tap"
      : res.setupModel === "SETUP_2_LIQUIDITY_RAID" ? "protected-level raid supplies the liquidity"
      : "no inducement bridge — invalid POI",
  });

  // ---- Diagrams 9/10 models 3-4: rescue by Unicorn / IFVG ------------------
  let rescued: FlipEntryModel | null = null;
  let rescuePlan: StopPlan | null = null;
  let rescueNote = "";
  const baseHard = checks.some((c) => c.hard && !c.passed);
  if (policy.rescueModels && onlyChochFailing && res.ltfTrigger === "NONE" && !baseHard) {
    const m = evaluateFlipEntryModels(ltf, dir, poiBand, tol);
    if (m) {
      const depthOk = !range || readDepth(m.entryConservative, range, dir).correctHalf;
      const sane = dir === "LONG" ? res.tp2 > m.entryConservative : res.tp2 < m.entryConservative;
      if (!depthOk) rescueNote = `${m.model} found but its entry is on the wrong side of equilibrium`;
      else if (!sane) rescueNote = `${m.model} found but TP2 is not beyond its entry`;
      else {
        const spread = res.spread ?? estimatedSpread(res.currentPrice, res.symbol, input.assetType);
        const plan = planInstitutionalStop({
          direction: dir, entry: m.entryConservative, currentStop: res.stopLoss, poi: poiBand, tp2: res.tp2,
          sweepExtreme: m.anchor, protectedSwing: dir === "LONG" ? res.protectedLow : res.protectedHigh,
          candles: ltf, atr14: res.atr14, buffer: riskBuffer(res.matrix, ltf, mtf, spread).total, minRr: policy.minRr,
        });
        if (plan.valid) { rescued = m; rescuePlan = plan; }
        else rescueNote = `${m.model} found but ${plan.notes.join(", ") || "stop invalid"}`;
      }
    }
  }
  if (rescued || rescueNote) {
    add({
      key: "ltf_model", label: "Unicorn / IFVG LTF entry model", diagrams: [9, 10], passed: !!rescued, hard: false,
      detail: rescued
        ? `${rescued.model} ${f(rescued.zone.low)}–${f(rescued.zone.high)} formed after a sweep @ ${f(rescued.sweep.extreme)}${rescued.retested ? " · retested" : " · awaiting retest"}`
        : rescueNote,
    });
  }

  // ---- Diagram 11/12: LTF fakeout traps on an existing trigger -------------
  let traps: TrapReport | null = null;
  if (res.ltfTrigger === "CHOCH" || res.ltfTrigger === "SCOB") {
    traps = evaluateLtfTraps(ltf, {
      direction: dir, trigger: res.ltfTrigger, poi: poiBand, atr14: res.atr14,
      chochIndex: res.choch.index, scobCandle1Ts: res.scob?.candle1Ts,
    });
    const msg = (t: string) => traps!.failures.find((x) => x.trap === t)?.message;
    if (res.ltfTrigger === "CHOCH") {
      add({ key: "ltf_sweep", label: "Liquidity sweep at the POI before the CHoCH", diagrams: [11, 12], passed: traps.checks.sweepBeforeShift, hard: policy.ltfSweepHard,
        detail: msg("CHOCH_NO_SWEEP") ?? `swept ${f(traps.sweep?.level ?? NaN)} with a wick to ${f(traps.sweep?.extreme ?? NaN)}` });
      add({ key: "ltf_displacement", label: "CHoCH is a displacement body close", diagrams: [11, 12], passed: traps.checks.bodyDisplacement, hard: policy.displacementHard,
        detail: msg("WEAK_DISPLACEMENT") ?? `strong body${traps.checks.fvgPresent ? " + FVG" : ""}` });
    } else {
      add({ key: "ltf_scob_grab", label: "SCOB sweep candle grabbed swing liquidity", diagrams: [11, 12], passed: traps.checks.scobLiquidityGrab, hard: policy.scobGrabHard,
        detail: msg("FAKE_SCOB") ?? `grabbed ${f(traps.sweep?.level ?? NaN)} at the POI` });
    }
    add({ key: "ltf_after_tap", label: "LTF shift printed after the HTF POI tap", diagrams: [11, 12], passed: traps.checks.afterTap, hard: policy.prematureHard,
      detail: msg("PREMATURE_CHOCH") ?? "confirmation followed the tap" });
  }

  // ---- Diagram 16: stop placement ------------------------------------------
  const effEntryB = rescued ? rescued.entryConservative : res.entryConservative;
  let plan: StopPlan | null = rescuePlan;
  if (!rescued && traps) {
    const spread = res.spread ?? estimatedSpread(res.currentPrice, res.symbol, input.assetType);
    plan = planInstitutionalStop({
      direction: dir, entry: res.entryConservative, currentStop: res.stopLoss, poi: poiBand, tp2: res.tp2,
      sweepExtreme: res.ltfTrigger === "SCOB" ? res.scob?.anchor : traps.sweep?.extreme,
      protectedSwing: dir === "LONG" ? res.protectedLow : res.protectedHigh,
      candles: ltf, atr14: res.atr14, buffer: riskBuffer(res.matrix, ltf, mtf, spread).total, minRr: policy.minRr,
    });
  }
  if (plan) {
    add({
      key: "sl_structure", label: "Stop behind the sweep / protected swing, clear of equal liquidity", diagrams: [16],
      passed: plan.valid, hard: policy.stopHard,
      detail: plan.notes.join(" · ") || `anchored on ${plan.anchorKind.replace("_", " ").toLowerCase()}`,
    });
  }

  // ---- Diagram 15: OTE -------------------------------------------------------
  const entryRead = range ? readDepth(effEntryB, range, dir) : null;
  const band = range ? oteBand(range, dir) : null;
  add({
    key: "ote", label: `Entry inside the OTE band (${(OTE_MIN * 100).toFixed(1)}–${(OTE_MAX * 100).toFixed(1)}%)`, diagrams: [15],
    passed: !!entryRead?.inOte, hard: false,
    detail: entryRead && band ? `entry at ${(entryRead.depth * 100).toFixed(0)}% · OTE ${f(band.low)}–${f(band.high)} · sweet spot ${f(band.sweet)}` : "range unavailable",
  });

  // ---- Diagrams 7-8: informational flip-block alignment ----------------------
  let flipInfo: InstitutionalAudit["flipBlock"];
  if (full) {
    const hit = detectFlipBlocks(ltf, dir).find((b) => b.low <= poiBand.high + tol && b.high >= poiBand.low - tol);
    if (hit) flipInfo = { kind: hit.kind, high: hit.high, low: hit.low };
    add({
      key: "flip_block", label: "Breaker / Mitigation flip aligned with the POI", diagrams: [7, 8], passed: !!hit, hard: false,
      detail: hit ? `${hit.kind.toLowerCase()} ${f(hit.low)}–${f(hit.high)}${hit.tapped ? " (tapped)" : ""}` : "none — bonus only",
    });
  }

  // ---- decide ---------------------------------------------------------------
  const blockers = checks.filter((c) => c.hard && !c.passed);
  const willRescue = rescued != null && blockers.length === 0;
  const demote = !willRescue && corePassed && blockers.length > 0;

  const ltfModel: LtfModel = willRescue ? rescued!.model
    : res.ltfTrigger === "SCOB" ? "SCOB"
    : res.ltfTrigger === "CHOCH" ? (traps?.checks.fvgPresent ? "CHOCH_FVG" : "CHOCH")
    : "NONE";

  const audit: InstitutionalAudit = {
    applied: true, checks, blocked: demote, rescuedBy: willRescue ? rescued!.model : undefined, ltfModel,
    dealingRange: range ? { high: range.high, low: range.low, equilibrium: range.equilibrium, anchor: range.anchor, externalTarget: range.externalTarget } : undefined,
    entryDepth: entryRead && Number.isFinite(entryRead.depth) ? entryRead.depth : undefined,
    ote: band ? { inOte: !!entryRead?.inOte, low: band.low, high: band.high, sweet: band.sweet } : undefined,
    stop: plan ? { original: plan.original, final: plan.stop, anchorKind: plan.anchorKind, widened: plan.widened, notes: plan.notes } : undefined,
    flipBlock: flipInfo,
  };

  if (!willRescue && !demote) {
    // Healthy (or irrelevant) result: only a widen-only stop repair may apply.
    if (plan?.widened && plan.valid && res.ltfTrigger !== "NONE") {
      const risk = Math.abs(res.entryConservative - plan.stop);
      return {
        ...res, stopLoss: plan.stop,
        rr: { ...res.rr, stopLoss: plan.stop, rr: risk > 0 ? Math.abs(res.tp2 - res.entryConservative) / risk : 0 },
        institutional: audit,
      };
    }
    return { ...res, institutional: audit };
  }

  // ---- scoring changes (delta arithmetic so the BTC modifier's adjustment is preserved) ----
  let modules = res.confluence.modules;
  let total = res.confluence.total;
  let checklist: ChecklistRule[] = res.checklist;
  let failureReasons = [...res.failureReasons];
  const setCore = (passed: boolean, detail: string) => {
    const m = modules.find((x) => x.key === "CORE_SMC");
    if (!m) return;
    const points = passed ? m.max : 0;
    total = clamp100(total + (points - m.points));
    modules = modules.map((x) => (x.key === "CORE_SMC" ? { ...x, passed, points, detail } : x));
  };

  let patch: Partial<AnalysisResult> = {};
  if (willRescue) {
    const m = rescued!;
    const p = rescuePlan!;
    setCore(true, `6/6 rules passing · ${m.model} LTF entry model`);
    checklist = checklist.map((r) =>
      r.key === "choch"
        ? { ...r, passed: true, detail: `${m.model} confirmed after a sweep @ ${f(m.sweep.extreme)} · entry ${f(m.entryConservative)}` }
        : r,
    );
    failureReasons = failureReasons.filter((x) => !x.startsWith("CHoCH did not break"));
    const risk = Math.abs(m.entryConservative - p.stop);
    patch = {
      ltfTrigger: "CHOCH",
      entryConservative: m.entryConservative,
      entryAggressive: m.entryAggressive,
      stopLoss: p.stop,
      tp1: m.entryConservative + (res.tp2 - m.entryConservative) * 0.6,
      rr: {
        ...res.rr, entry: m.entryConservative, stopLoss: p.stop,
        tp1: m.entryConservative + (res.tp2 - m.entryConservative) * 0.6, tp2: res.tp2,
        rr: risk > 0 ? Math.abs(res.tp2 - m.entryConservative) / risk : 0,
      },
    };
  } else {
    setCore(false, `Diagram gate: ${blockers.map((b) => b.label).join("; ")}`);
    checklist = checklist.map((r) => {
      const hit = blockers.filter((b) => CHECKLIST_KEY_FOR[b.key] === r.key);
      return hit.length ? { ...r, passed: false, detail: `${r.detail} · diagram gate: ${hit.map((b) => b.detail).join("; ")}` } : r;
    });
    for (const b of blockers) failureReasons.push(`Diagram gate — ${b.label}: ${b.detail}`);
  }

  const threshold = res.confluence.threshold;
  const triggered = total >= threshold;
  const scobPre = (patch.ltfTrigger ?? res.ltfTrigger) === "SCOB" && res.scob?.phase === "PRE_ENTRY";
  return {
    ...res,
    ...patch,
    checklist,
    failureReasons,
    confluence: { ...res.confluence, modules, total, triggered },
    winRateProjection: Math.min(95, 40 + total * 0.55),
    criticalFilterFailed: failureReasons.length > 0 && total < threshold,
    tradeStatus: triggered && !scobPre ? "Execution Triggered" : "Waiting For Entry",
    btcConfluence: res.btcConfluence
      ? { ...res.btcConfluence, finalAdjustedScore: total, passesExecutionThreshold: triggered }
      : undefined,
    institutional: audit,
  };
}
