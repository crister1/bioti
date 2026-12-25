# BIÓTI V2 institutional backtest diagnosis

## Authoritative strategy path

All live analysis, scanning and backtests route through `processSMCStream()` to `institutional-analysis-v2.ts` and the sole trade-authorization state machine in `institutional-engine-v2.ts`.

A trade must pass this sequence in order:

1. Confirmed HTF external structure and directional bias.
2. Valid protected external level and its anchored external dealing range.
3. Qualified directional order block formed by sweep, displacement, FVG and body-close structure break.
4. First qualifying directional IDM in the required Premium/Discount half.
5. Confirmed IDM sweep.
6. Subsequent tap of the selected, still-valid OB.
7. Closed-candle LTF CHoCH/engulfing confirmation after the tap.
8. Stop-loss beyond the exact external-liquidity sweep wick that qualified the selected OB.
9. TP2 at the exact opposing external dealing-range boundary.
10. Gross TP2 reward of at least 3R.

The protected boundary and TP2 must be the same confirmed external dealing-range pivots used to define the range. If that range is unavailable or mismatched, there is no valid TP2 and the setup cannot be authorized.

Legacy dual-setup, SCOB, legacy POI/zone selection, ATR-distance reach filters and MTF-alignment gates are not part of this execution path. MTF alignment is optional. Kill zones are advisory only and never block an otherwise valid V2 setup.

## Historical candle policy

- Use native provider OHLCV candles only. Never synthesize, pad, or resample candles.
- Use the complete available closed-candle history by default. There is no fixed 200-candle warm-up, rolling history cap, or skipped final-five-candle window.
- The backtest evaluates every eligible closed-candle cutoff. An explicit `window` is reserved for deliberate diagnostic runs.
- MTF and HTF streams are independently filtered to candles that had closed at each historical cutoff; no lookahead is permitted.
- The signal is generated from closed candles. Forward outcome resolution uses the subsequent available candles and does not manufacture a timeout exit.

A requested 30-day window is only as complete as the provider's available native history. Report actual coverage for each symbol, matrix and timeframe; never imply missing provider candles were present.

## Interpreting zero-trade results

Zero trades means the evaluated history did not produce a setup that passed the complete V2 lifecycle and execution checks. It is not a win, a loss, or evidence of profitability.

Inspect the rejection funnel in this order:

- HTF trend, confirmed protected high/low and external dealing-range availability.
- Qualified OB anatomy, directional POI geometry and invalidation state.
- Correct IDM location, confirmation, sweep and sweep-to-subsequent-tap chronology.
- Closed-candle LTF confirmation after the selected POI tap.
- Correct Premium/Discount location, external TP2 geometry and minimum 3R.
- Directional stop/target geometry and execution friction.

POI distance from current price is diagnostic only; it does not disqualify a structurally valid setup. Do not loosen structural rules merely to increase trade count.

## Confluence and empirical calibration

Core Institutional SMC is the sole authorization gate and currently contributes 60 points to the 60-point threshold. The retained checklist modules remain advisory and cannot create a trade when Core SMC fails.

Empirical win-rate output is withheld until there are at least 30 resolved outcomes for the exact symbol, matrix and mode. Unresolved runners and legacy records without valid chronology are excluded.