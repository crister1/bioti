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
  /** Candle-open time at which the selected post-BOS IDM pivot became confirmed. */
  inducementAvailableTs?: number;
  inducementIndex?: number;
  inducementIsEqual?: boolean;
  inducementDistanceToPoiPercent?: number;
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

export interface AnalysisResult {
  symbol: string;
  matrix: TimeframeMatrix;
  mode: Mode;
  direction: Direction;
  currentPrice: number;
  atr14: number;
  entryAggressive: number; // LTF displacement FVG midpoint (diagnostic)
  entryConservative: number; // LTF Execution OB proximal-boundary entry
  stopLoss: number;
  inducement: { price: number; state: "pending" | "swept" };
  tp1: number;
  tp2: number;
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
  /** Current market price location in the canonical HTF dealing range (0=low, 1=high). */
  fibLevel: number;
  /** Premium/discount classification of currentPrice, not the proposed entry. */
  fibZone: "PREMIUM" | "DISCOUNT" | "EQUILIBRIUM";
  entryPdZone?: "PREMIUM" | "DISCOUNT" | "EQUILIBRIUM" | "UNAVAILABLE";
  /** First failing gate(s) reported by the institutional state machine for backtest diagnostics. */
  institutionalRejectionReasons?: string[];
  patternMemory?: { key: string; decision: "APPROVED" | "BLOCKED" | "UNPROVEN"; wins: number; losses: number; resolved: number; winRate: number | null; reason: string };
  patternMemoryPreference?: number;
  checklist: ChecklistRule[];
  confluence: {
    modules: ConfluenceModule[];
    total: number;
    threshold: number;
    triggered: boolean;
  };
  rr: RRProfile;
  winRateProjection: number;
  criticalFilterFailed: boolean;
  failureReasons: string[];
  tradeStatus: TradeStatus;
  choch: CHoCHResult;
  poi: POI;
  /** Primary HTF order block selected and validated by the institutional state machine. */
  institutionalOb?: OrderBlock | null;
  /** Separate post-tap LTF execution order block; never replaces the Primary HTF POI. */
  institutionalExecutionOb?: OrderBlock | null;
  /** Mandatory displacement-linked FVG qualifying the LTF execution order block. */
  institutionalExecutionFvg?: FairValueGap | null;
  /** Two-Tier BTC Confluence audit (altcoins only, when BTC context was supplied). */
  btcConfluence?: import("./twoTierBtcConfluence").ModifierOutput;
  /** Extreme POI premium/discount eligibility of the MTF Decisional POI, evaluated on closed native Extreme-hierarchy candles at this setup cutoff. */
  htfPdQualified?: boolean | null;
  /** Authorized institutional primary OB midpoint location within the captured HTF dealing range (0=low, 100=high). */
  extremePoiFibPercent?: number | null;
  /** Exact protected→external HTF dealing range used by the institutional primary OB and entry qualification. */
  extremePoiPdRange?: { high: number; low: number; equilibrium: number } | null;
  /** Dual-POI track the setup was built on. */
  poiTrack?: "DECISIONAL" | "EXTREME";
  setupModel?: "SETUP_1_INDUCED_OB" | "SETUP_2_LIQUIDITY_RAID" | "SETUP_3_INSTITUTIONAL" | "NONE";
  setupState?: "AWAITING_LTF_CONFIRMATION" | "AWAITING_LTF_CHOCH" | "VALID_LIQUIDITY_RAID" | "TRACKING" | "INVALIDATED";
  /** Which LTF confirmation won the race. */
  ltfTrigger?: "CHOCH" | "SCOB";
  /** For CHoCH setups, records whether the main post-tap or IDM-led alternative path confirmed. */
  ltfChochType?: "MAIN_CHOCH" | "ALTERNATIVE_CHOCH";
  scob?: { phase: "NONE" | "PRE_ENTRY" | "TRIGGERED" | "CANCELLED"; reason: string; entry?: number; anchor?: number; candle1Ts?: number };
  protectedLow?: number;
  protectedHigh?: number;
  /** Estimated bid/ask spread used for SL padding and backtest friction. */
  spread?: number;
  slRoute?: 1 | 2;
}