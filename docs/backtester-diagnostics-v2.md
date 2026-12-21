# Backtester diagnostics (v2)

The corrected backtester is intentionally stricter than the legacy simulation.

## Execution gates

| Gate | Default | Purpose |
|---|---:|---|
| HTF bias | Must pass the engine checklist | Rejects trades against an unapproved hierarchy direction. |
| POI validity | `VALID_PROTECTED` | Rejects invalid or unprotected zones. |
| LTF confirmation | SCOB or CHOCH + displacement FVG | Rejects unconfirmed and premature structure shifts. |
| POI tap timing | Tap must precede the confirmation timestamp | Prevents a later POI tap from retroactively validating an earlier LTF trigger. |
| Entry distance | ≤ 3.0 LTF ATR | Avoids chasing stale/far-away entries. |
| Stop distance | Minimum 0.5 × matrix-routed stop ATR | Rejects stops that are too tight to represent meaningful structure. There is deliberately no arbitrary upper cap: a valid protected swing takes precedence, and wide risk is exposed to reward/friction gates and diagnostics. |
| Net TP2 reward | ≥ 1.5R after modeled friction | Avoids targets that cannot pay for the risk and costs. |
| TP2 distance | ≤ 8.0 LTF ATR | Rejects structurally overextended targets unlikely to be reached within the execution horizon. |
| Friction share | ≤ 15% of gross TP2 reward | Rejects setups whose spread and fees consume too much of the opportunity. |

The minimum is configurable through `BacktestOptions`. Stop distance is reported in both the matrix-routed ATR used to construct the stop and LTF ATR for comparison. A hard 3-ATR ceiling is intentionally not applied: it could reject a legitimate structural invalidation level or silently encourage a stop to be moved inside structure. Wide stops must still pass the net-reward and friction checks. These are diagnostic starting thresholds, not optimized values.

## Outcome accounting

- TP1 realizes the configured partial size (default 50%).
- The remaining position moves to break-even after TP1.
- If TP1 and the original stop are both inside the same OHLC candle, the simulator assumes the stop happened first.
- Net R is realized gross R minus modeled spread and round-trip fees.
- A win is strictly `net R > 0`; touching TP1 alone does not make a trade a win.
- The corrected ledger uses the `bioti.bt.v2` namespace so old v1 outcomes do not contaminate corrected statistics.

## Loss analysis

Each trade stores its LTF model, HTF bias, bias timeframe, POI track, confluence score, entry distance in ATR, stop distance in ATR, gross target R, target distance in ATR, friction R, TP1 partial R and realized gross R.

`diagnoseBacktestTrades()` groups results by LTF model, HTF bias, POI track and exit reason, and surfaces negative-net and cost-heavy trades.

The rejection counters on `BacktestResult` identify setups rejected by HTF bias, POI validity, premature confirmation, entry distance, stop geometry, target reward and friction.

## Important limitation

These checks improve measurement and reject known execution-quality problems. They do not guarantee a higher live win rate. Validate the new defaults against out-of-sample real candle data and compare each rejection category before changing the thresholds.
