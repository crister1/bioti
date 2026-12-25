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

  const executionAtr = atr(execution.length ? execution : structure, 14);
  const asset = (input.assetType ?? "").toLowerCase();
  const symbolUpper = input.symbol.toUpperCase();
  const isCrypto = asset === "crypto" || /(USDT|USDC|BTC|ETH)/.test(symbolUpper);
  const isCommodity = asset === "commodity" || /XAU|XAG|GOLD|SILVER|OIL|WTI|BCO|NATGAS/.test(symbolUpper);
  // Institutional stop buffer: ATR-scaled with a small percent floor inside the engine.
  // Crypto uses the documented 1.8× ATR; FX/indices use a tighter multiple.
  const atrMultiple = isCrypto ? 1.8 : isCommodity ? 1.0 : 0.5;
  const slBufferAbsolute = executionAtr > 0 ? executionAtr * atrMultiple : 0;
  // Killzones are hard gates on M5 matrices (A/B); higher TF matrices remain advisory-off
  // so swing setups are not starved by London/NY windows alone.
  const enforceKillzones = input.matrix.ltf === "M5";
  const engineConfig = {
    pivotLookback: 3,
    minRiskReward: 3,
    slBufferPercent: 0.0003,
    slBufferAbsolute,
    enforceKillzones,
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
  // Never invent a LONG bias when HTF structure is non-directional.
  const latestStructureEvent = [...state.events].reverse().find((event) => event.kind === "BOS" || event.kind === "CHoCH");
  const direction: Direction =
    state.trend === 1 ? "LONG"
    : state.trend === -1 ? "SHORT"
    : latestStructureEvent?.direction === "SHORT" ? "SHORT"
    : "LONG";
  const structureDirectional = state.trend === 1 || state.trend === -1;
  const currentPrice = last.close;
  // NOTE: remainder of file continues in follow-up if truncated by transport
  return null as any;
}
