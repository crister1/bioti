## What that line actually means

"SHORT · Bearish HTF — price pinned below range equilibrium" is **not** the Fibonacci premium/discount gate. It comes from the fallback branch in `src/lib/smc/bias.ts` (`structuralBias`): when the HTF candles don't produce a clean higher-high + higher-low or lower-high + lower-low pair, the code falls back to comparing the last close to the midpoint of the HTF range `(highest high + lowest low) / 2`. Below midpoint = SHORT, above = LONG.

You're right that this is the wrong way to decide bias. Two real problems behind it:

1. **The fallback is a range-position read, not a trend read.** It can print "Bearish HTF" during a bullish pullback simply because price sits in the lower half of the lookback window.
2. **The HTF candles are synthetic.** `processSMCStream` builds the HTF/MTF series by aggregating the LTF stream (`buildTimeframeViews`). On Matrix B (M5 → 1H → 4H) each 4H candle needs 48 M5 bars, so a 500-bar M5 fetch yields only ~10 usable 4H candles — below the threshold `findSwings` needs to see two clean swing pairs, which is exactly why it keeps landing in the equilibrium fallback.

## The fix

### 1. Fetch native HTF and MTF candles
Extend the market layer so Analysis and Chart request the matrix's real MTF and HTF series (1H, 4H, 1D from MEXC/Bitget/Pyth) instead of aggregating the LTF stream. Pass them into `processSMCStream` as first-class inputs; keep aggregation only as a fallback when a provider can't serve that timeframe.

### 2. Rewrite bias as a trend read
Replace `structuralBias` with a swing-structure engine on the HTF series:

- Map confirmed swing highs/lows (body-close confirmed, consistent with the strict-mode rule already in `choch.ts`).
- **Bullish** = last confirmed break of structure was a close above the prior swing high, and the most recent swing low is higher than the one before it.
- **Bearish** = last confirmed BOS was a close below the prior swing low, and the most recent swing high is lower than the one before it.
- **No confirmed BOS in the lookback** → bias is `RANGING`, not a coin flip on the midpoint. A ranging HTF produces a neutral verdict and the checklist reports "HTF ranging — no directional mandate" instead of forcing LONG/SHORT.

Reasons become explicit, e.g. "Bearish 4H — close below swing low @ 62,140, lower high confirmed".

### 3. Counter-trend routes bias to the 1H
Keep the existing unlock rule (HTF sweeps a major extreme + MTF prints an opposing CHoCH). When `counterTrendAllowed` is true, the tradable direction is taken from the **MTF (1H) structure read**, not just a flip of the HTF label — so the green banner reflects what the 1H is actually doing. The raw `htfBias` stays reported separately for transparency.

### 4. UI
- Analysis + Chart "HTF Bias" row shows the actual bias timeframe (`4H`, `1D`) next to the direction, and the new reason string.
- `RANGING` renders neutral (muted, not red/green) and the verdict falls to WAIT.
- Counter-trend green banner gains "Bias source: 1H MTF".

## Technical notes

- Files: `src/lib/smc/bias.ts` (rewrite), `src/lib/smc/pipeline.ts` (accept native MTF/HTF inputs, thread `biasTimeframe`), `src/lib/smc/types.ts` (`Direction | "RANGING"` on the bias result, `biasTimeframe` field), `src/lib/market/ohlcv.functions.ts` (multi-timeframe fetch), `src/routes/analysis.tsx`, `src/routes/chart.tsx`.
- The Fibonacci premium/discount gate in `fib.ts` is unchanged — it stays purely an entry-location filter (LONG < 0.50, SHORT > 0.50) and never feeds bias.
- Extra timeframe fetches go through the existing server-side cache so no new rate-limit pressure.
