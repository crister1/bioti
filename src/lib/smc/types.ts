// BIÓTI SMC engine — core types
export type Timeframe = "M1" | "M5" | "M15" | "M30" | "1H" | "4H" | "1D";
export type Direction = "LONG" | "SHORT";
/** HTF read can legitimately be non-directional. */
export type BiasDirection = Direction | "RANGING";
export type Mode = "strict" | "frequency";
export type AssetType = "crypto" | "forex" | "commodity" | "index" | "stock";

export interface Candle {
  ts: number; // ms epoch
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TimeframeMatrix {
  name: "A" | "B" | "C" | "D";
  label: string;
  ltf: Timeframe;
  mtf: Timeframe;
  htf: Timeframe;
}

export interface LiquidityPool {
  price: number;
  side: "BSL" | "SSL";
  swept: boolean;
  ts: number;
}

export interface OrderBlock {
  high: number;
  low: number;
  mid: number;
  direction: Direction;
  ts: number;
}

export interface FairValueGap {
  high: number;
  low: number;
  mid: number;
  direction: Direction;
  ts: number;
}

export type POIStatus = "VALID_PROTECTED" | "INVALID_INDUCEMENT" | "PENDING";

export interface POI {
  ob: OrderBlock;
  fvg?: FairValueGap;
  status: POIStatus;
  label: "Protected Low" | "Protected High" | "Inducement";
  inducementPrice?: number;
  /** Timestamp of the standard internal IDM pivot, retained across HTF→MTF/LTF feeds. */
  inducementTs?: number;
}

export interface CHoCHResult {
  valid: boolean;
  validationType: "BODY_CHOCH_STRICT" | "BODY_CHOCH_FREQUENCY" | "NONE";
  preRaidLevel?: number;
  sweepPrice?: number;
  message: string;
  /** Index of the candle whose BODY CLOSE confirmed the CHoCH. */
  index?: number;
  /** Timestamp of that confirming candle. */
  ts?: number;
  /** Direction of the confirmed CHoCH. */
  direction?: Direction;
}

export interface ChecklistRule {
  key: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface ConfluenceModule {
  key: "CORE_SMC" | "SUPPLY_DEMAND" | "CRT" | "BREAKOUT_RETEST" | "HORIZONTAL_SR";
  label: string;
  points: number;
  max: number;
  passed: boolean;
  detail: string;
}

export interface RRProfile {
  profile: "A_VELOCITY" | "B_STRUCTURAL" | "NONE";
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  rr: number;
}

export type TradeStatus =
  | "Waiting For Entry"
  | "Execution Triggered"
  | "Invalidated"
  | "Setup Spoiled"
  | "Dormant";

/** One rule taken from the 16-diagram institutional playbook. */
export interface DiagramCheck {
  key: string;
  label: string;
  /** Diagram numbers (1-16) this rule is drawn from. */
  diagrams: number[];
  passed: boolean;
  /** A failed hard check demotes the Core SMC module (score drops, trade is not triggered). */
  hard: boolean;
  detail: string;
}

export type LtfModel = "NONE" | "CHOCH" | "CHOCH_FVG" | "SCOB" | "UNICORN" | "IFVG";

/** Diagram-rule audit attached by the institutional upgrade layer (diagram-engine.ts). */
export interface InstitutionalAudit {
  applied: boolean;
  skippedReason?: string;
  checks: DiagramCheck[];
  /** True when at least one hard check failed and the Core SMC module was demoted. */
  blocked: boolean;
  /** Set when a Unicorn / IFVG entry model supplied the LTF confirmation the base engine lacked. */
  rescuedBy?: "UNICORN" | "IFVG";
  ltfModel: LtfModel;
  dealingRange?: {
    high: number;
    low: number;
    equilibrium: number;
    anchor: "PROTECTED_SWING" | "EXTREME_FALLBACK";
    externalTarget: number;
  };
  /** Retracement depth of the conservative entry inside the dealing range (0 = at the target end, 1 = at the protected swing). */
  entryDepth?: number;
  ote?: { inOte: boolean; low: number; high: number; sweet: number };
  stop?: { original: number; final: number; anchorKind: string; widened: boolean; notes: string[] };
  flipBlock?: { kind: "BREAKER" | "MITIGATION"; high: number; low: number };
}

export interface SetupQuality {
  grade: "A_PLUS" | "A" | "B" | "C" | "BLOCKED";
  status: "READY" | "FORMING" | "BLOCKED";
  score: number;
  passedModules: number;
  totalModules: number;
  coreValid: boolean;
  poiValid: boolean;
  ltfConfirmed: boolean;
  confluenceQualified: boolean;
  reasons: string[];
}

export interface MarketRegime {
  regime: "TRENDING" | "RANGING" | "TRANSITIONAL" | "UNKNOWN";
  direction: Direction | null;
  volatility: "EXPANDING" | "NORMAL" | "CONTRACTING" | "UNKNOWN";
  confidence: "HIGH" | "MEDIUM" | "LOW";
  efficiencyRatio: number | null;
  volatilityRatio: number | null;
  htfBias: BiasDirection;
  mtfBias: BiasDirection;
  htfSamples: number;
  mtfSamples: number;
  reason: string;
}

export interface AnalysisResult {
  symbol: string;
  matrix: TimeframeMatrix;
  mode: Mode;
  direction: Direction;
  currentPrice: number;
  /** Confirmed protected range used by the Premium/Discount calculation. */
  dealingRange?: { high: number; low: number; equilibrium: number; inOTE?: boolean };
  atr14: number;
  /** ATR basis used by the matrix-routed stop buffer and stop-geometry validation. */
  stopAtr14?: number;
  stopAtrTimeframe?: Timeframe;
  entryAggressive: number; // Layer A — FVG 0.5
  entryConservative: number; // Layer B — OB 0.5
  stopLoss: number;
  inducement: { price: number; state: "pending" | "swept" | "no IDM" };
  tp1: number;
  tp2: number;
  /** Target provenance so a distant fallback cannot masquerade as a liquidity objective. */
  targetAudit?: {
    tp1Source: "INTERNAL_SCALE" | "OPPOSING_INTERNAL_FVG" | "TWO_R_FALLBACK";
    tp2Source: "PULLBACK_ORIGIN_SWING" | "UNSWEPT_LIQUIDITY" | "DEALING_RANGE" | "STRUCTURAL_SWING" | "ATR_FALLBACK" | "NO_VALID_TARGET";
    targetTimeframe: Timeframe;
    targetLiquidityTs?: number;
    targetLiquidityPrice?: number;
    availableOpposingPools: number;
  };
  bsl: number;
  ssl: number;
  bslDistancePct: number;
  sslDistancePct: number;
  unsweptPools: number;
  killzone: { name: "LONDON" | "NEW YORK" | "SILVER BULLET" | "OFF"; active: boolean };
  htfBias: BiasDirection;
  biasReason: string;
  /** Timeframe the tradable direction was read from (HTF, or MTF when counter-trend unlocks). */
  biasTimeframe: Timeframe;
  counterTrendAllowed: boolean;
  counterTrendReason: string;
  fibLevel: number;
  fibZone: "PREMIUM" | "DISCOUNT" | "EQUILIBRIUM";
  checklist: ChecklistRule[];
  confluence: {
    modules: ConfluenceModule[];
    total: number;
    threshold: number;
    triggered: boolean;
  };
  rr: RRProfile;
  /** Evidence-based rule completeness; not a calibrated probability. */
  setupQuality: SetupQuality;
  /** Contextual market regime; never used as a trade-direction or eligibility gate. */
  marketRegime: MarketRegime;
  /** Deprecated compatibility field; always zero. Use empiricalCalibration instead. */
  winRateProjection: number;
  criticalFilterFailed: boolean;
  failureReasons: string[];
  tradeStatus: TradeStatus;
  choch: CHoCHResult;
  poi: POI;
  /** Two-Tier BTC Confluence audit (altcoins only, when BTC context was supplied). */
  btcConfluence?: import("./twoTierBtcConfluence").ModifierOutput;
  /** Dual-POI track the setup was built on. */
  poiTrack?: "DECISIONAL" | "EXTREME";
  setupModel?: "SETUP_1_INDUCED_OB" | "SETUP_2_LIQUIDITY_RAID" | "NONE";
  setupState?: "AWAITING_LTF_CONFIRMATION" | "AWAITING_LTF_CHOCH" | "VALID_LIQUIDITY_RAID" | "TRACKING" | "INVALIDATED";
  /** Which LTF confirmation won the race. */
  ltfTrigger?: "CHOCH" | "SCOB" | "NONE";
  /** Exact selected POI source used for this signal. */
  poiOrigin?: "HTF" | "MTF";
  /** Actual directional liquidity sweep used by the pipeline. */
  liquiditySweep?: {
    swept: boolean;
    timeframe?: Timeframe;
    ts?: number;
    price?: number;
    level?: number;
    index?: number;
    preRaidMinor?: number;
    /** Exact candle that produced the sweep; its timeframe is the detector's input timeframe. */
    candle?: { ts: number; open: number; high: number; low: number; close: number };
    message: string;
  };
  /** Raw MTF structure read, retained separately from the final tradable direction. */
  mtfBias?: BiasDirection;
  scob?: {
    phase: "NONE" | "PRE_ENTRY" | "TRIGGERED" | "CANCELLED";
    reason: string;
    entry?: number;
    anchor?: number;
    candle1Ts?: number;
    candles?: Array<{ label: "C1" | "C2" | "C3" | "C4"; ts: number; open: number; high: number; low: number; close: number }>;
  };
  /** Setup 2 chronology captured from the active HTF protected level and its eligible raid. */
  setup1Lifecycle?: {
    idm?: number;
    idmTf?: string;
    idmTs?: number;
    sweepTs?: number;
    poiTapTs?: number;
  };
  setup2?: {
    protectedLevel?: number;
    protectedLevelTs?: number;
    raidTs?: number;
    raidExtreme?: number;
    raidCandle?: { ts: number; open: number; high: number; low: number; close: number };
  };
  protectedLow?: number;
  protectedHigh?: number;
  /** Diagnostic-only decomposition of the existing stop; does not affect execution prices. */
  stopAudit?: {
    anchorPrice: number;
    anchorSource: "SETUP_2_RAID_WICK" | "SCOB_C2_WICK" | "CHOCH_REFINED_STOP_CONSTRAINED_BY_POI" | "LTF_POI_REACTION_EXTREME" | "LTF_LAST_POI_TAP" | "NO_ACTIVE_POI_TAP" | "POI_BOUNDARY" | "PROTECTED_SWING" | "LTF_RESPECTED_SR" | "NO_QUALIFIED_LTF_SR" | "OB_RELATIVE_LIQUIDITY_SWEEP";
    atrBuffer: number;
    spreadBuffer: number;
    totalBuffer: number;
    protectedLevel?: number;
    protectedLevelTs?: number;
    protectedLevelIndex?: number;
    protectedLevelAgeBars?: number;
    protectedLevelTimeframe?: string;
    poiOriginTs?: number;
    protectedLevelAfterPoi?: boolean;
    protectedLevelDistanceFromPoi?: number;
    protectedLevelDistanceFromEntry?: number;
    stopBeyondProtectedLevel: boolean | null;
    stopDistanceFromProtectedLevel?: number;
  };
  /** Estimated bid/ask spread used for SL padding and backtest friction. */
  spread?: number;
  slRoute?: 1 | 2;
  /** 16-diagram institutional rule audit (diagram-engine.ts). */
  institutional?: InstitutionalAudit;
  /** Authoritative closed-candle state-machine output used by Analysis and Chart. */
  institutionalEngine?: import("./institutional-engine-v2").InstitutionalSMCResult;
}
