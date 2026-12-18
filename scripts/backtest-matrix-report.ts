import { mkdirSync, writeFileSync } from "node:fs";
import { ALL_MATRICES, TF_MINUTES } from "../src/lib/smc/matrix";
import { runBacktest } from "../src/lib/smc/backtest";
import type { Candle, Timeframe } from "../src/lib/smc/types";

const DAYS = Number(process.env.BACKTEST_DAYS ?? 90);
const SELECTED_SYMBOL = process.env.BACKTEST_SYMBOL;
const SELECTED_MATRIX = process.env.BACKTEST_MATRIX;
const SELECTED_MODE = process.env.BACKTEST_MODE;
const now = Date.now();
const VALID_SYMBOLS = ["BTCUSDT", "XAUUSD"] as const;
const VALID_MODES = ["strict", "frequency"] as const;
if (!Number.isInteger(DAYS) || DAYS < 1 || DAYS > 365) throw new Error("BACKTEST_DAYS must be an integer from 1 to 365");
if (SELECTED_SYMBOL && !VALID_SYMBOLS.includes(SELECTED_SYMBOL as typeof VALID_SYMBOLS[number])) throw new Error(`Unsupported BACKTEST_SYMBOL: ${SELECTED_SYMBOL}`);
if (SELECTED_MATRIX && !ALL_MATRICES.some((matrix) => matrix.name === SELECTED_MATRIX)) throw new Error(`Unsupported BACKTEST_MATRIX: ${SELECTED_MATRIX}`);
if (SELECTED_MODE && !VALID_MODES.includes(SELECTED_MODE as typeof VALID_MODES[number])) throw new Error(`Unsupported BACKTEST_MODE: ${SELECTED_MODE}`);

function makeCandles(symbol: string, count: number, seed: number): Candle[] {
  const interval = 60_000;
  const end = Math.floor(now / interval) * interval - interval;
  const startTs = end - (count - 1) * interval;
  let state = seed >>> 0;
  const random = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
  let price = symbol === "BTCUSDT" ? 65000 : 2600;
  const volatility = symbol === "BTCUSDT" ? 0.0018 : 0.0009;
  const result: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const cycle = Math.sin(i / 37) * volatility * 0.45;
    const drift = (random() - 0.5) * volatility * 2 + cycle;
    const open = price;
    const close = Math.max(0.01, open * (1 + drift));
    const wick = Math.abs(random() - 0.5) * volatility * 1.8;
    result.push({ ts: startTs + i * interval, open, high: Math.max(open, close) * (1 + wick), low: Math.min(open, close) * (1 - wick), close, volume: 100 + random() * 900 });
    price = close;
  }
  return result;
}

function aggregateFromM1(base: Candle[], timeframe: Timeframe): Candle[] {
  const interval = TF_MINUTES[timeframe] * 60_000;
  const buckets = new Map<number, Candle[]>();
  for (const candle of base) {
    const bucketTs = Math.floor(candle.ts / interval) * interval;
    const bucket = buckets.get(bucketTs) ?? [];
    bucket.push(candle);
    buckets.set(bucketTs, bucket);
  }
  return [...buckets.entries()].sort((a, b) => a[0] - b[0])
    .filter(([, bucket]) => bucket.length === interval / 60_000)
    .map(([ts, bucket]) => ({
      ts,
      open: bucket[0].open,
      high: Math.max(...bucket.map((c) => c.high)),
      low: Math.min(...bucket.map((c) => c.low)),
      close: bucket[bucket.length - 1].close,
      volume: bucket.reduce((sum, c) => sum + c.volume, 0),
    }));
}

type Row = {
  symbol: string;
  matrix: string;
  ltf: string;
  mtf: string;
  htf: string;
  mode: string;
  candles: number;
  evaluations: number;
  trades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  avgR: number;
  profitFactor: number | null;
  confluenceAverage: number;
  confluenceMaximum: number;
  rejectedConfluence: number;
  rejectedHtfBias: number;
  rejectedPoi: number;
  rejectedPoiTap: number;
  rejectedPrematureLtf: number;
  rejectedEntryDistance: number;
  rejectedStopGeometry: number;
  rejectedTargetReward: number;
  rejectedFriction: number;
  qualifiedSignals: number;
  noFillSetups: number;
  filteredSetups: number;
  moduleBreakdown: Record<string, { passed: number; failed: number; points: number }>;
};

const rows: Row[] = [];
for (const symbol of (SELECTED_SYMBOL ? [SELECTED_SYMBOL] : ["BTCUSDT", "XAUUSD"])) {
  const seedBase = symbol === "BTCUSDT" ? 20261218 : 20261219;
  for (const matrix of ALL_MATRICES.filter((candidate) => !SELECTED_MATRIX || candidate.name === SELECTED_MATRIX)) {
    const ltfInterval = TF_MINUTES[matrix.ltf];
    const historyDays = DAYS + 30;
    const base = makeCandles(symbol, historyDays * 24 * 60, seedBase);
    const fullLtf = aggregateFromM1(base, matrix.ltf);
    const mtf = aggregateFromM1(base, matrix.mtf);
    const htf = aggregateFromM1(base, matrix.htf);
    const evalStart = Math.max(0, fullLtf.length - Math.ceil(DAYS * 24 * 60 / ltfInterval));
    const ltf = fullLtf.slice(Math.max(0, evalStart - 200));
    for (const mode of (SELECTED_MODE ? [SELECTED_MODE] : ["strict", "frequency"]) as ("strict" | "frequency")[]) {
      const result = runBacktest({
        symbol,
        assetType: symbol === "BTCUSDT" ? "crypto" : "commodity",
        matrix,
        mode,
        candles: ltf,
        mtfCandles: mtf,
        htfCandles: htf,
        window: 200,
        fillWindow: 30,
        holdWindow: 60,
        requirePoiReach: false,
      });
      rows.push({
        symbol,
        matrix: matrix.name,
        ltf: matrix.ltf,
        mtf: matrix.mtf,
        htf: matrix.htf,
        mode,
        candles: ltf.length,
        evaluations: result.signalsScored,
        trades: result.totalTrades,
        wins: result.winningTrades ?? 0,
        losses: result.losingTrades ?? 0,
        winRate: result.totalTrades ? result.winRate : null,
        avgR: result.avgR,
        profitFactor: result.totalTrades > 0 && Number.isFinite(result.profitFactor) ? result.profitFactor : null,
        confluenceAverage: result.signalsScored
          ? (result.confluenceScoreSum ?? 0) / result.signalsScored
          : 0,
        confluenceMaximum: result.confluenceScoreMax ?? 0,
        rejectedConfluence: result.rejectedConfluence ?? 0,
        rejectedHtfBias: result.rejectedHtfBias ?? 0,
        rejectedPoi: result.rejectedPoi ?? 0,
        rejectedPoiTap: result.rejectedPoiTap ?? 0,
        rejectedPrematureLtf: result.rejectedPrematureLtf ?? 0,
        rejectedEntryDistance: result.rejectedEntryDistance ?? 0,
        rejectedStopGeometry: result.rejectedStopGeometry ?? 0,
        rejectedTargetReward: result.rejectedTargetReward ?? 0,
        rejectedFriction: result.rejectedFriction ?? 0,
        qualifiedSignals: result.qualifiedSignals,
        noFillSetups: result.noFillSetups,
        filteredSetups: result.filteredSetups,
        moduleBreakdown: result.confluenceModules ?? {},
      });
    }
  }
}

if (rows.length === 0) throw new Error("No backtest rows generated; check matrix selectors.");
const expectedRows = (SELECTED_SYMBOL ? 1 : 2) * (SELECTED_MATRIX ? 1 : ALL_MATRICES.length) * (SELECTED_MODE ? 1 : 2);
if (rows.length !== expectedRows) throw new Error(`Expected ${expectedRows} diagnostic rows, received ${rows.length}`);
const generatedAt = new Date().toISOString();
const payload = {
  generatedAt,
  dataType: "deterministic synthetic OHLCV; not exchange history",
  periodDays: DAYS,
  evaluationMode: "every closed LTF candle (step=1)",
  confluenceThreshold: 70,
  symbols: ["BTCUSDT", "XAUUSD"],
  rows,
};
mkdirSync("artifacts", { recursive: true });
writeFileSync("artifacts/backtest-matrix-diagnostic.json", JSON.stringify(payload, null, 2));

const header = [
  "| Symbol | Matrix (LTF/MTF/HTF) | Mode | Evaluations | Trades | Win rate | Avg R | PF | Avg score | Max score | Below 70 | HTF rejects | POI rejects | LTF rejects | Entry rejects | Stop rejects | Target rejects | Friction rejects | No fill |",
  "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
];
const body = rows.map((r) => [
  r.symbol,
  `${r.matrix} (${r.ltf}/${r.mtf}/${r.htf})`,
  r.mode,
  r.evaluations,
  r.trades,
  r.winRate == null ? "N/A" : `${r.winRate.toFixed(1)}%`,
  r.avgR.toFixed(3),
  r.profitFactor == null ? "N/A" : r.profitFactor.toFixed(2),
  r.confluenceAverage.toFixed(1),
  r.confluenceMaximum,
  r.rejectedConfluence,
  r.rejectedHtfBias,
  r.rejectedPoi + r.rejectedPoiTap,
  r.rejectedPrematureLtf,
  r.rejectedEntryDistance,
  r.rejectedStopGeometry,
  r.rejectedTargetReward,
  r.rejectedFriction,
  r.noFillSetups,
].join(" | "));
const report = [
  `# BIÓTI ${DAYS}-Day Matrix / Mode Diagnostic`,
  "",
  `Generated: ${generatedAt}`,
  "",
  "> Synthetic deterministic OHLCV only. These results validate pipeline behavior and rejection accounting; they are not historical-market performance or evidence of a profitable edge.",
  "",
  `- Evaluation horizon: ${DAYS} days of LTF candles, preceded by 30 days of shared M1 warm-up and 200 LTF structure candles.`,
  `- Matrices: ${ALL_MATRICES.map((m) => m.name).join(", ")}. Modes: Strict and Frequency. Symbols: ${SELECTED_SYMBOL ?? "BTCUSDT and XAUUSD"}.`,
  `- Confluence threshold remains **70**. Every closed LTF candle is evaluated (step=1); no setup-skipping sampling is used.`,
  "",
  "## Results",
  "",
  ...header,
  ...body,
  "",
  "## Rejection funnel interpretation",
  "",
  "- **Below 70**: setups rejected by the fixed confluence threshold.",
  "- **HTF rejects**: failed HTF directional-bias checklist.",
  "- **POI rejects**: invalid/unprotected POI plus missing POI tap before confirmation.",
  "- **LTF rejects**: no eligible LTF trigger or premature confirmation.",
  "- **No fill**: qualified limit setups not reached within the fill window (including unfilled runners).",
  "- JSON contains per-module pass/fail/point totals and geometry, target-reward, friction and fill counters for every symbol/matrix/mode combination.",
  "",
  "All timeframes are aggregated from the same deterministic M1 path into UTC-aligned complete candles. Zero-trade rows report N/A for win rate and profit factor.",
  "",
].join("\n");
writeFileSync("artifacts/backtest-matrix-diagnostic.md", report);
console.log(report);
