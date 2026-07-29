## Goal

Drop the newly added strict 6-rule Order Block engine and go back to the previous, simpler OB detection — keeping only one addition: the mean-threshold invalidation rule. The recently fixed CHoCH logic stays untouched.

## Changes

**1. Remove the new OB engine**
- Delete `src/lib/smc/orderblocks.ts` (sweep / displacement / imbalance / BOS / mitigation logic added last turn).
- Remove its import from `src/lib/smc/pois.ts`.

**2. Restore the previous OB detection in `src/lib/smc/pois.ts`**
Back to the original scan: walk candles backwards and take the last opposing candle immediately before an impulse that closes past it.
- Bullish: candle i is bearish, candle i+1 is bullish and closes above high[i] → zone = high/low of candle i.
- Bearish: candle i is bullish, candle i+1 is bearish and closes below low[i] → zone = high/low of candle i.

**3. Add ONLY Rule 6 (Invalidation / Mean Threshold)**
For each candidate zone, compute the 50% midpoint of candle i's **body** — `(open + close) / 2`.
- Bullish zone: if any later candle **closes below** that midpoint, the zone is invalid — skip it and keep scanning further back.
- Bearish zone: if any later candle **closes above** that midpoint, the zone is invalid — skip it and keep scanning further back.

The first still-valid zone found is returned as the POI order block. The OB `mid` used for the conservative (Layer B) entry becomes this body midpoint (mean threshold), consistent with the invalidation level.

**4. Backtester**
`runBacktest` calls `processSMCStream`, which builds POIs through `buildPOI`, so the reverted detector plus the invalidation rule flow into every backtested setup automatically. No other backtest rules change: the hardcoded 75-point matrix threshold, the M1/M15 un-swept-liquidity rejection, and the M1/M15 TP1-as-win accounting all stay as they are.

## Not changing

- `src/lib/smc/choch.ts` and the CHoCH checklist gating (LTF CHoCH at a valid HTF/MTF POI).
- Bias, fib, liquidity/BSL-SSL, SL/ATR buffer, TP1/TP2 logic.
- Any UI layout.
