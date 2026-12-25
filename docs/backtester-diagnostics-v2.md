# BIÓTI V2 backtester diagnostics

## Authoritative strategy and execution sequence

Live analysis, scanner evaluation and backtests share one decision path:

`processSMCStream()` → `institutional-analysis-v2.ts` → `institutional-engine-v2.ts`.

The V2 state machine is the sole trade-authorization authority. A setup must satisfy, in order:

1. Confirmed directional HTF external structure.
2. Valid protected external high/low and matching external dealing range.
3. Qualified directional OB formed by liquidity sweep, displacement, FVG and body-close structure break.
4. First confirmed directional IDM in the required Premium/Discount half and on the POI-facing side of the OB.
5. IDM sweep.
6. Subsequent tap of that same valid OB.
7. Closed-candle LTF CHoCH/engulfing confirmation after the tap.
8. Structural TP2 at the exact opposing external dealing-range boundary.
9. Stop-loss beyond the exact external-liquidity sweep wick tied to the selected OB.\n10. Gross TP2 reward of at least 3R.

The protected range anchor and TP2 boundary must be the exact same confirmed external pivots used to define the dealing range. If the range or boundary is unavailable or inconsistent, no TP2 is valid and the engine cannot authorize the setup.

Legacy dual-setup, SCOB, legacy POI/zone selection, OB-mid limit-fill and ATR-distance reachability paths are retired. MTF alignment is optional and is not a trade gate. Kill zones are advisory only.

## Backtest data and chronology

- Use native provider OHLCV candles only; never synthesize, pad or resample candles.
- The default backtest uses the complete available closed-candle history. There is no fixed 200-bar warm-up, rolling lookback cap, or skipped final-five-candle window.
- Every eligible closed-candle cutoff is evaluated. An explicit `window` is only for deliberate diagnostic runs.
- MTF and HTF candles are filtered to those fully closed at each historical cutoff. No future or still-forming candle may influence a signal.
- The signal is generated from the closed-candle prefix; the next available LTF candle is the entry/fill candle. Forward outcome resolution uses only later candles.
- Unresolved trades remain unresolved/open. The simulator does not invent timeout exits.

A 30-day request is limited by the provider's actual available history. Report coverage per symbol, matrix and timeframe. Missing candles must never be replaced with synthetic data.

## Execution and risk diagnostics

| Check | Current behavior |
|---|---|
| Core SMC | Sole authorization gate; 60/60 points when the V2 engine authorizes. |
| Total confluence | 60-point threshold. Supplemental checklist modules remain advisory and cannot create a trade or veto Core SMC. |
| POI distance | Diagnostic only; no ATR-distance rejection gate. |
| MTF alignment | Optional; no mandatory alignment gate. |
| Kill zone | Advisory only; never blocks a valid setup. |
| Structural stop | Anchored beyond the exact external-liquidity sweep wick tied to the selected OB, never at the OB boundary. |\n| Stop distance | Backtest quality check defaults to at least 0.5 of the matrix-routed stop ATR. |
| Gross TP2 reward | Mandatory minimum 3.00R. |
| Net target after friction | Defaults to at least 1.00R after modeled spread and fees. |
| Friction share | Defaults to no more than 15% of gross TP2 reward. |
| Target distance | Recorded in LTF ATR for diagnostics; no fixed ATR target-distance cap. |

The stop-distance, net-target and friction-share checks are backtest execution-quality filters; they do not replace or weaken the V2 structural authorization sequence. The engine's 3R calculation is measured to TP2, not TP1.

## Target and outcome accounting

- TP2 is the opposing external dealing-range boundary: external HIGH for LONG and external LOW for SHORT. It is not selected independently from internal liquidity pools or ATR projections.
- TP1 uses a valid opposing internal FVG midpoint between entry and TP2; when no such FVG exists, the engine uses its 2R fallback, bounded by TP2.
- All matrices use the same backtest exit model: realize 50% at TP1, move the remaining stop to breakeven, and manage the runner to TP2 or SL.
- If TP1 and the stop are both inside the same OHLC candle, the simulator assumes the stop happened first.
- Net R is realized gross R minus modeled spread and round-trip fees.
- A win is strictly realized net R > 0. TP1 touch alone is not a win if the final realized net result is zero or negative.
- A TP1 partial with an unresolved runner is exposed as an open runner and excluded from resolved-outcome qualification and empirical calibration.

Target provenance is stored in diagnostics. A valid V2 runner target must be reported as `DEALING_RANGE`; missing structural TP2 is reported as `NO_VALID_TARGET`.

## Reading zero-trade results

Zero trades means the available history did not produce a setup that passed the complete V2 lifecycle and execution checks. It is not a win, loss, or evidence of profitability.

Inspect the rejection funnel in order:

- Confirmed HTF direction, protected external level and external dealing-range availability.
- Qualified OB anatomy, protected-level geometry and OB invalidation.
- IDM pivot location, confirmation, sweep and sweep-to-subsequent-tap chronology.
- Closed-candle LTF confirmation after the selected POI tap.
- Premium/Discount location, exact external TP2 geometry and gross 3R.
- Stop geometry, modeled friction and net execution reward.

Do not loosen structural rules solely to force trades. POI distance is not an eligibility rule.

## Scanner qualification and empirical calibration

Scanner promotion requires a minimum of 35 fully resolved trades for the exact symbol/matrix/mode sample, observed net win rate of at least 70%, profit factor above 1 and positive average net R. Open TP1 runners are excluded; every resolved outcome must have valid signal and resolution timestamps.

Empirical win-rate output is withheld until at least 30 resolved outcomes are available for the exact symbol, matrix and mode. Walk-forward estimates may use only outcomes resolved strictly before the signal being evaluated. Legacy cached records without provable signal/resolution chronology are excluded.

Confluence points and setup-quality grades are rule-completeness diagnostics, not win probabilities. No probability is displayed when the required sample is unavailable.

## Controlled Strict/Frequency comparison

Strict and Frequency comparisons must use the exact same immutable provider-native LTF, MTF and HTF snapshot, symbol, matrix, date window, asset type, fees and spread assumptions. Runs are sequential under the existing backtest lock. A comparison is refused when provider identity, timestamp coverage or snapshot fingerprints do not match.

A Strict/Frequency comparison is in-sample and does not prove that a previous engine revision improved profitability. Validate any performance claim on untouched out-of-sample periods across multiple symbols, matrices and non-overlapping windows.

## Important limitation

These checks enforce chronology and measure historical execution outcomes. They do not guarantee a higher live win rate or establish predictive edge. Use real provider candles, preserve all structural rules, and treat insufficient or unresolved samples as unvalidated.
