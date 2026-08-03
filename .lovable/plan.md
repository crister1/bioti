## What's wrong with the backtester

I reviewed `src/lib/smc/backtest.ts` and how `src/routes/chart.tsx` calls it. The engine runs, but five bugs make its numbers unreliable.

### 1. The same setup is counted as many separate trades
The loop advances 4 candles at a time, while a trade is held for up to 60 candles. So one setup gets re-detected and re-recorded up to 15 times, each with nearly identical entry/SL/TP and the same outcome. Trade count, win rate and profit factor are all distorted by these duplicates.

**Fix:** track the exit index of the open trade and skip any signal that starts before it (one position at a time), plus de-duplicate identical entry/SL levels.

### 2. Entries are assumed filled instantly, even when price never got there
Entry is the order-block mean (`entryConservative`), which normally sits away from the current price. The exit loop starts scanning at the signal candle itself, so:
- a stop can be "hit" before price ever traded at the entry, and
- if price has already run past the entry, the trade books an instant win.

**Fix:** first walk forward until a candle actually trades through the entry price (limit fill), with a fill-timeout of N candles; only then start SL/TP scanning from that candle. Unfilled setups are recorded as "no fill", not as trades.

### 3. The backtest sees no real MTF/HTF data, so it doesn't match the live analysis
The chart page passes only the LTF slice. The pipeline then aggregates MTF/HTF from that slice — a 120-candle M15 window yields roughly one 1D bar, so bias and POI resolution degrade to noise. Live analysis, by contrast, gets native 1H/4H/1D candles. Same symbol, same moment, different result.

**Fix:** widen the rolling window (e.g. 300 LTF candles minimum) and pass time-aligned slices of the already-fetched native MTF/HTF candle arrays into `runBacktest`, so each historical step is scored with the same inputs the live pipeline uses.

### 4. The M15 cross-hierarchy feed is fake
For the M15 matrix the backtest builds a "M5 hierarchy" from the *same M15 slice*, labelling it MATRIX_B and aggregating with M15 ratios. The override logic then compares a stream against itself, so it can never reproduce the live M5-vs-M15 behaviour.

**Fix:** pass the real M5 and 4H candle arrays (the chart page already fetches them for the M15 matrix) and slice them by timestamp for each step; skip the override when they're absent instead of faking it.

### 5. Open trades are silently discarded
If neither SL nor TP is hit inside 60 candles, the trade is dropped entirely. That removes exactly the trades that went nowhere, biasing win rate upward.

**Fix:** close them at the last candle's price, mark the outcome by sign of R, and report a separate "timed out" count.

### Also worth correcting
- Losses are hardcoded at `-1R`; once fills are correct this should be computed from the actual exit so partial/gap fills are honest.
- The equity curve is pushed in entry order but stamped with exit time, so it can go backwards in time — sort by exit timestamp.
- When a single candle spans both SL and TP, SL is taken first. That's the conservative choice; I'll keep it and document it in the results panel.

## Technical notes
Changes are limited to `src/lib/smc/backtest.ts` (fill model, one-position state, timeout handling, extended `BacktestOptions` for native MTF/HTF and real cross-hierarchy candles) and the call sites in `src/routes/chart.tsx` (pass the candle arrays it already holds, raise the minimum window). `BacktestResult` gains `noFillSetups` and `timedOutTrades`; the existing stats grid gets those two tiles. The hardcoded 75-point confluence rule and the M1/M15 TP1 win rule stay exactly as they are.
