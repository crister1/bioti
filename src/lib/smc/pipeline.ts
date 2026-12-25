import type { AnalysisResult, Candle, Mode, TimeframeMatrix } from "./types";
import type { BTCCandles } from "./btc-context";
import type { InstitutionalSMCResult } from "./institutional-engine-v2";
import { processInstitutionalSMCAnalysis } from "./institutional-analysis-v2";

/** Inputs shared by live analysis, scanner and historical backtests. */
export interface ProcessInput {
  symbol: string;
  matrix: TimeframeMatrix;
  mode: Mode;
  /** Closed native provider candles only. */
  ltfCandles: Candle[];
  mtfCandles?: Candle[];
  htfCandles?: Candle[];
  volumeMultiplier?: number;
  /** MTF agreement is optional and is not an institutional authorization gate. */
  requireMtfAlignment?: boolean;
  /** Retained for caller compatibility; POI distance is not an eligibility rule. */
  requirePoiReach?: boolean;
  /** Closed BTC context, when available for an eligible altcoin. */
  btc?: BTCCandles;
  assetType?: string;
  /** Shared only within a backtest run; caches confirmed HTF structure. */
  structureCache?: PipelineStructureCache;
  /** Optional aggregate profiler populated by backtest diagnostics. */
  profile?: Record<string, number>;
}

const MAX_PIPELINE_CACHE_ENTRIES = 256;

export interface PipelineStructureCache {
  /** Reusable confirmed HTF institutional structure, keyed by symbol/matrix/closed HTF tail. */
  institutionalStructures: Map<string, InstitutionalSMCResult>;
  maxEntries?: number;
}

export function createPipelineStructureCache(maxEntries = MAX_PIPELINE_CACHE_ENTRIES): PipelineStructureCache {
  return {
    institutionalStructures: new Map(),
    maxEntries: Math.max(MAX_PIPELINE_CACHE_ENTRIES, Math.floor(maxEntries)),
  };
}

function profileStage<T>(input: ProcessInput, name: string, run: () => T): T {
  if (!input.profile) return run();
  const started = performance.now();
  try {
    return run();
  } finally {
    input.profile[name] = (input.profile[name] ?? 0) + performance.now() - started;
  }
}

/** Single routing boundary: every live, scanner and backtest decision uses the V2 engine. */
export function processSMCStream(input: ProcessInput): AnalysisResult {
  return profileStage(input, "institutionalSMC", () => processInstitutionalSMCAnalysis(input));
}
