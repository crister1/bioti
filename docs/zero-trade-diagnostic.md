# BIÓTI zero-trade diagnosis and repair

## What was repaired

1. **Historical POI reachability** — backtests now default to `requirePoiReach: false`. The live pipeline can retain its proximity gate, while historical reachability is proven by forward OHLC candles and the limit-fill simulation.
2. **POI track consistency** — when the pipeline selects the MTF decisional POI, Setup 1 is now evaluated against that selected POI and its own LTF inducement stream. The Extreme-only liquidity-raid fallback is no longer allowed to overwrite a selected Decisional track.
3. **First forward candle** — candle `i`, the first candle after the signal's closed-candle cutoff, is now eligible to fill the limit. The prior loop began at `i + 1` and silently skipped it.
4. **Setup lifecycle** — a setup is consumed only after a fill, or after its forward fill window expires / price runs through target / pre-entry invalidation. A temporary no-fill does not permanently suppress future opportunities.
5. **No fabricated scanner performance** — zero historical trades no longer become an invented 80% win rate. A zero-trade sample is unvalidated and is not promoted as a passing historical result.
6. **Rejection funnel** — the backtest now records below-threshold confluence, missing POI tap, confluence score distribution and per-module pass/fail/point totals in addition to existing bias, POI, LTF, geometry, target, friction and fill counters.

The confluence threshold remains **70**. No filter was loosened by lowering the score threshold.

## 90-day synthetic matrix report

Run:

```bash
bun run backtest:matrix-report
```

The runner generates:

- `artifacts/backtest-matrix-diagnostic.md`
- `artifacts/backtest-matrix-diagnostic.json`

Coverage is BTCUSDT and XAUUSD across matrices A–D and both Strict and Frequency modes (16 runs). It generates deterministic synthetic OHLCV, uses native LTF/MTF/HTF series, includes 30 days of MTF/HTF warm-up, and evaluates a 90-day LTF window. Every closed LTF candle is evaluated (step=1); the 16 runs are sharded into separate GitHub Actions jobs, with up to four jobs running concurrently. This avoids silently skipping candidate setups.

The report shows trades, net win rate, average R, profit factor, confluence score distribution, rejection counts, no-fill counts and module-level score breakdowns. Empty samples are rendered as `N/A`, not a fabricated percentage.

**Important:** synthetic candles are diagnostic fixtures, not exchange history. This report can establish whether the engine reaches each pipeline stage and whether the repaired code behaves consistently; it cannot establish real-market profitability. Use exchange OHLCV for a performance claim.
