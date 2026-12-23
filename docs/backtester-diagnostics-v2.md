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
| Net execution-target reward | ≥ 1.0R after modeled friction by default | M5 fast tier is validated against TP1 because it closes the full position there; other tiers are validated against TP2. |
| Target distance | Recorded in LTF ATR | Diagnostic only; no hard distance cap is applied because valid liquidity objectives can sit beyond a fixed ATR threshold. |
| Friction share | ≤ 15% of gross execution-target reward | Uses TP1 on M5 fast tiers and TP2 on M15 tiers. |

The minimum is configurable through `BacktestOptions`. Stop distance is reported in both the matrix-routed ATR used to construct the stop and LTF ATR for comparison. A hard 3-ATR ceiling is intentionally not applied: it could reject a legitimate structural invalidation level or silently encourage a stop to be moved inside structure. Wide stops must still pass the net-reward and friction checks. These are diagnostic starting thresholds, not optimized values.

## Strategy qualification gate

A trade is actionable only when all of the following are true:

- The existing six-rule Core SMC checklist passes (the un-swept-pools-beyond-SL item remains advisory for protective management).
- Total confluence is at least 70/100.
- At least two supplemental confluence modules pass.
- At least one supplemental confirmation is price/structure based: Structural Breakout & Retest or Macro Horizontal S&R. The two volume-derived modules (Supply/Demand and CRT) cannot qualify a trade by themselves.
- Both the executable limit entry and the live market price must be on the correct side of the external dealing-range equilibrium (LONG in discount; SHORT in premium).
- The LTF confirmation and protected-POI lifecycle requirements remain mandatory.

This is a deterministic selectivity gate, not a win-probability estimate. It is applied through the existing analysis result and therefore powers the existing checklist and execution consumers without changing the UI. Its impact must be measured across every symbol, matrix, mode and non-overlapping date window before the threshold is tuned.

## Setup-quality classification

Live analysis now reports a rule-evidence grade alongside the raw confluence score:

| Grade | Definition |
|---|---|
| `A+` | All five existing confluence modules pass, with valid core SMC, protected POI, and confirmed LTF trigger. |
| `A` | At least four modules pass and the existing confluence threshold and LTF confirmation are met, with valid core SMC and protected POI. |
| `B` | Existing confluence threshold and LTF confirmation are met, with valid core SMC and protected POI. |
| `C` | The POI/core are valid, but the setup is still forming or has not met the qualification/confirmation requirements. |
| `BLOCKED` | Core SMC validation fails, the POI is not `VALID_PROTECTED`, or the setup lifecycle is invalidated. |

`READY`, `FORMING`, and `BLOCKED` describe lifecycle/qualification status. Module counts and reason strings expose the evidence behind each grade. Countertrend eligibility is not independently penalized: the engine's existing countertrend exception remains authoritative. Grades are deterministic rule-completeness labels, not estimated win probabilities. The legacy `winRateProjection` field is retained for compatibility only and must not be interpreted as calibrated probability; empirical calibration belongs to Phase 7.

## Market-regime classification

The analysis page reports a contextual regime using completed HTF and MTF candles:

- `TRENDING`: HTF and MTF structural reads agree directionally and the last 20 HTF closes have at least 0.30 directional efficiency.
- `RANGING`: both structural reads are ranging and directional efficiency is at most 0.25.
- `TRANSITIONAL`: structural reads disagree, or price efficiency does not support a trend/range label.
- `UNKNOWN`: either feed has insufficient history (21 HTF / 20 MTF bars) or invalid candle data; the engine does not guess.

Volatility is reported independently by comparing 14-bar average true range with its 20-bar baseline: `EXPANDING` at 1.35 or higher, `CONTRACTING` at 0.75 or lower, otherwise `NORMAL`. The efficiency and volatility ratios are diagnostics, not calibrated probabilities. Historical trades retain the regime observed at signal time and the diagnostics group net outcomes by regime. This classification is informational only: it does not change HTF bias, direction, the countertrend exception, confluence, or execution eligibility.

## Phase 8 controlled historical comparison

The Chart backtest now runs the existing Strict and Frequency modes sequentially against one immutable native-candle snapshot. It does not start concurrent backtests and it does not refetch candles between the two runs.

- LTF, MTF and HTF streams must have one matching provider identity and a genuine shared timestamp window. BTC confluence streams, when required, must also use that same provider.
- The snapshot fingerprint includes symbol, matrix, timeframe, provider, timestamps and native OHLCV values. The comparison refuses mismatched snapshot identifiers or invalid provider/window metadata.
- Both modes receive the exact same closed LTF, MTF, HTF and BTC arrays, same asset type, same matrix, same execution assumptions, same fees/spread model, and same date window.
- Runs are sequential under the existing exclusive backtest lock. Live chart polling and BTC polling remain paused until both results have been saved.
- Both result ledgers are updated independently under their existing per-symbol / matrix / mode localStorage keys. No DB writes or new server workloads are introduced.
- Reported deltas include trade count, win rate, profit factor, average R, net R and maximum equity drawdown in R. An unbounded profit factor (no gross losses) is shown as infinity, not coerced to zero.
- The comparison is explicitly Strict versus Frequency mode. These modes are not separate historical source revisions; the result must not be described as proof that Phase 1–7 improved the engine versus its pre-repair code.
- This is an in-sample controlled comparison. It does not tune thresholds, establish statistical significance, or replace Phase 9's untouched out-of-sample validation. No performance claim is justified until the same controlled protocol is run across multiple assets, matrices and non-overlapping windows.

## Empirical win-probability calibration

A displayed probability is derived only from completed, net-R trade outcomes in the local per-symbol / matrix / mode backtest ledger. Confluence points and setup-quality grades are not converted directly into percentages.

- Each new trade records its signal cutoff (`signalTs`) and actual outcome resolution time (`resolvedTs`), separately from its entry timestamp.
- Historical predictions use an expanding walk-forward: a trade can only use outcomes whose `resolvedTs` is strictly earlier than its `signalTs`. The trade's own result and unresolved positions are never training observations.
- Cohorts are selected hierarchically: matching confluence-score band plus market regime, then matching score band, then all prior trades. The first cohort with at least 30 resolved observations is used.
- A Beta(1,1) smoothing prior prevents a small sample from reporting 0% or 100%. The estimate is accompanied by a 95% Wilson interval and exact wins / sample count.
- If no eligible cohort has 30 resolved observations, the engine displays no probability; it reports the available sample count instead.
- Walk-forward predictions are evaluated with Brier score, log loss and reliability bins (mean predicted probability versus observed net win rate). Lower Brier / log loss is better; reliability bins reveal over- or under-confidence.
- A net win is strictly realized net R > 0 after modeled spread and fees. A TP touch is not a win if net R is non-positive.
- Old cached ledger entries without provable signal and resolution timestamps are excluded from calibration. Re-running overlapping historical windows refreshes those trades with the required chronology; no timestamps are inferred.
- The estimate shown beside a live READY setup uses only previously resolved outcomes from the same symbol, matrix and mode. It is historical evidence, not a guarantee and not an independently validated forward forecast.

This phase is a calibration implementation and walk-forward diagnostic, not proof of predictive edge. Phase 8 compares the model under controlled historical conditions; Phase 9 must validate it on untouched out-of-sample periods before any claim of predictive performance.

All calibration runs in the browser from the existing localStorage trade ledger. It creates no database tables, server functions, scheduled jobs, background workers, or additional Lovable Cloud workload.

## Outcome accounting

- TP1 realizes the configured partial size (default 50%) on M15 tiers; M5 fast tiers close the full position at TP1.
- TP2 prefers the nearest unswept opposing liquidity pool on the POI track's native target timeframe (MTF for DECISIONAL, HTF for EXTREME). If that native feed has fewer than 30 bars, the existing MTF fallback is used and recorded. Structural swing/dealing-range levels are fallbacks; an ATR projection is used only when no valid structural objective exists.
- The engine does not skip a nearer liquidity pool to force a minimum R. If that objective cannot pay the configured reward after friction, the backtester rejects the setup rather than targeting through it.
- Target provenance is included in setup diagnostics so an ATR fallback is distinguishable from a real liquidity objective.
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

## Institutional scanner qualification

Scanner promotion is stricter than the backtest display threshold. A candidate must have at least 35 resolved trades in the exact symbol / matrix / mode sample, an observed net win rate of at least 90%, profit factor greater than 1, positive average net R, and a 95% Wilson lower confidence bound of at least 90%. Open TP1 runners are excluded from the validation sample; only fully resolved trades count. Thirty-five consecutive net-positive trades is the smallest sample that can meet that confidence-bound requirement. This intentionally prefers no setup over a weakly supported setup; it does not manufacture trades or guarantee future performance. The gate is applied uniformly to every supported matrix and both modes.

A win is now defined consistently throughout trade creation, headline statistics, grouped diagnostics, and empirical calibration as realized net R > 0 after modeled spread and fees. TP1 touch remains a separate execution statistic and is not sufficient to classify a trade as a win when the final realized net result is zero or negative.
