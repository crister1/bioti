## Backtester diagnosis and fixes

### How many candles actually run today
- The chart page fetches up to **2500 LTF candles** (`limit: 2500`), plus 1000 MTF / 500 HTF, and 1500 M5 + 500 4H when the M15 matrix is selected.
- The "Candles" selector offers 500 / 1000 / 2000 / 3000, default **2000** — so 3000 can never be reached with a 2500-candle fetch.
- Inside `runBacktest` the sweep starts at index `window` (200) and stops 5 bars before the end. With the default 2000-candle slice, only **~1795 candles are actually evaluated**; the first 200 are warm-up.

**Fix:** raise the LTF fetch to the exchange maximum the pager can serve, show the true evaluated count in the UI ("2000 loaded · 1795 evaluated · 200 warm-up"), and drop selector options above what was fetched.

### Errors found in the engine

1. **Market fills break the "OB entry only" rule.** When price has already passed the order-block mean, the engine fills at the signal candle's open instead of the OB level. That is a different price from the one the strategy publishes, and it inflates both wins and losses.
   **Fix:** remove the market-fill path. A setup is only a trade if a candle actually trades through the OB mean threshold inside the fill window; otherwise it is a no-fill.

2. **Higher-timeframe look-ahead.** `upTo()` keeps every HTF bar whose open timestamp is ≤ the cutoff — a 1D bar that opened this morning is included while it is still forming, so the historical bias is partly computed from candles that had not closed yet.
   **Fix:** only include HTF/MTF bars whose *close* time is ≤ the cutoff (drop the last, still-forming bar).

3. **TP1 vs TP2 is not measured.** TP1 only ends a trade on M1/M15; on every other timeframe a TP1 touch is invisible, so there is no way to see whether the trade reached the first target before reversing.
   **Fix:** on every timeframe, record TP1 as a milestone (touched / not touched) while continuing to manage the trade to SL or TP2 as the matrix rules require. Report the outcome as an explicit `SL | TP1 | TP2 | TIMEOUT` label per trade, with counters for each.

4. **Silent drops are not accounted for.** Setups rejected for non-finite or zero risk `continue` without incrementing any counter, so "signals seen" never reconciles with trades + filtered + no-fill.
   **Fix:** count every rejection reason and show a reconciliation line: signals scored → ≥75 → valid POI → filled → resolved.

5. **Equity curve / stats stay as they are** — one position at a time, SL-first when a candle spans both levels. Those are correct and will be kept and documented.

### What the run will report
For every candle in the window the engine scores the full Bióti checklist, and records a signal only where the score is **≥75 at a valid POI**. Each such signal is entered at the **OB mean threshold only**, then tracked forward to whichever prints first: SL, TP1, TP2 (or a timeout close). The results panel gains **SL hits / TP1 hits / TP2 hits / Timed out / No fill** tiles plus the reconciliation line above.

### Chart page checklist
The chart page currently shows only the 6 core SMC rules. The analysis page also lists the other four confluence engines. The chart checklist will be extended with the same four rows, each with its points contribution:
- Volume-Backed S&D Wick Zone (20)
- CRT Volatility Recovery (15)
- Structural Breakout & Retest (15)
- Macro Horizontal S&R (15)
plus a score footer (`total/100 · trigger ≥75`) matching the analysis page.

## Technical notes
Changes: `src/lib/smc/backtest.ts` (drop market fill, close-time-aware `upTo`, per-trade `exitReason` and TP1 milestone, rejection counters), `src/lib/smc/backtest-cache.ts` (carry the new counters through `statsFromTrades`), and `src/routes/chart.tsx` (larger LTF fetch, evaluated-candle readout, new stat tiles, four extra checklist rows reusing `analysis.confluence.modules.slice(1)`). The 75-point threshold, POI validity gate and one-position-at-a-time rule are unchanged.
