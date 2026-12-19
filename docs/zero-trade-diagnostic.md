# BIÓTI zero-trade diagnosis and repair

## What was repaired

1. **Historical POI reachability** — backtests default to `requirePoiReach: false`. The live pipeline can retain its proximity gate, while historical reachability is proven by forward OHLC candles and the limit-fill simulation.
2. **POI track consistency** — when the pipeline selects the MTF decisional POI, Setup 1 is evaluated against that selected POI and its own LTF inducement stream. The Extreme-only liquidity-raid fallback cannot overwrite a selected Decisional track.
3. **First forward candle** — the first candle after the signal's closed-candle cutoff is eligible to fill the limit.
4. **Setup lifecycle** — a setup is consumed only after a fill, or after its forward fill window expires, price runs through target, or pre-entry invalidation occurs. A temporary no-fill does not permanently suppress future opportunities.
5. **No fabricated scanner performance** — zero historical trades are unvalidated; they are never converted into an invented win rate or presented as a passing historical result.
6. **Rejection funnel** — diagnostics record below-threshold confluence, missing POI tap, confluence score distribution and per-module pass/fail/point totals alongside bias, POI, LTF, geometry, target, friction and fill counters.

The confluence threshold remains **70**. The threshold was not lowered to manufacture more trades.

## Historical backtest data policy

The backtester uses provider-supplied OHLCV history. It requests a 30-day window plus timeframe warm-up and validates minimum historical coverage before running. If the required provider history is unavailable, the run must stop and report insufficient coverage rather than silently substituting fabricated candles.

Provider history is subject to each provider's actual endpoint limits and available market history. A 30-day request is not proof that every symbol, timeframe, or provider can supply the full window; inspect the coverage diagnostics for each run.

**No synthetic 90-day performance matrix is maintained or used.** Synthetic candles are not exchange history and must not be used to make profitability claims.

## Interpreting zero-trade results

A zero-trade result is not a win, a loss, or evidence of profitability. Treat it as an unvalidated sample and inspect the rejection funnel in order:

- Confirm the requested symbol, market type and timeframe data loaded.
- Confirm each required timeframe has sufficient closed-candle coverage.
- Inspect bias and POI selection/reachability.
- Inspect LTF confirmation and confluence score distributions.
- Inspect geometry, target, friction and limit-fill rejections.

Do not loosen strategy thresholds solely to force trades. First identify the exact stage rejecting valid setups, then test a narrowly scoped change against real provider candles.
