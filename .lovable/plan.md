## Goal

Two engine fixes, both flowing through `processSMCStream` so the analysis page, chart page and backtester all inherit them.

---

## 1. Direction-aware LTF CHoCH checklist

Today `detectCHoCH` is only ever asked "is there a CHoCH in the bias direction?" and returns the first match. It has no notion of a CHoCH printed against the bias.

**New behaviour in `src/lib/smc/choch.ts`:**
- Return the **index/timestamp** of the confirming candle for a CHoCH (both strict and frequency paths already know it).
- Add `detectLatestCHoCH(candles, mode)` that runs the detector for **both** directions and returns whichever CHoCH confirmed most recently, with its direction and bar index.

**New gating in `src/lib/smc/pipeline.ts`:**
Let `biasDir` be the resolved tradable direction and `lastChoch` the most recent LTF CHoCH of either direction.

| Case | Checklist |
|---|---|
| Latest LTF CHoCH is in the bias direction | passed (as today, still requires a valid HTF/MTF POI tap) |
| Latest LTF CHoCH is opposite the bias, and the bias has **not** flipped since | **failed** — detail: "LTF CHoCH printed against the {bias} bias" |
| Bias BOS confirming the current bias printed **after** that opposite CHoCH (i.e. bias flipped to match it) | passed, labelled in the new bias direction |

"Bias flipped after" is measured by comparing the CHoCH bar timestamp against the timestamp of the most recent confirmed HTF/MTF BOS that set the current bias — `structuralBias` in `src/lib/smc/bias.ts` will expose that BOS timestamp (it already computes it internally).

Nothing else about strict/frequency CHoCH mechanics changes.

---

## 2. M15 hierarchy borrows the opposing M5 hierarchy setup

Scope: **only** when the selected matrix is C (LTF M15 · MTF 1H · HTF 1D).

**Trigger conditions (all must hold):**
- The M15 hierarchy bias and the M5 hierarchy (M5 · 1H · 4H) bias are **opposite**.
- Price is inside — or has just touched — the M15 hierarchy POI/OB (same ATR tolerance already used for `priceAtPOI`).
- A CHoCH in the M5-hierarchy direction is confirmed on the **M5 LTF**, even though the M15 LTF has none.

**Effects:**
- The CHoCH checklist row on the M15 setup is marked **passed**, detail: "M5 LTF CHoCH confirmed at the M15 POI".
- The **whole current setup is swapped to the M5 hierarchy output**: direction, OB/POI, Entry A + Entry B, Stop Loss (with its 1.8× ATR buffer), TP1/TP2, R:R, inducement, BSL/SSL and fib zone all come from the M5-hierarchy run.
- Remaining checklist rows and the confluence score are taken from the M5-hierarchy run too, so the displayed setup and its validation stay internally consistent.
- A badge on the Current Setup card marks the override: "M5 hierarchy override — setup sourced from M5 · 1H · 4H".

**Data plumbing:** running matrix C now needs M5 and 4H series in addition to M15/1H/1D. `src/routes/analysis.tsx` and `src/routes/chart.tsx` will fetch those two extra series when matrix C is selected and pass them into the pipeline as an optional `crossHierarchy` input. When the extra series are absent (e.g. provider gap), the pipeline behaves exactly as it does today.

**Backtester:** `src/lib/smc/backtest.ts` calls the same pipeline; for M15 backtests it will supply the aggregated M5/4H views so the override is exercised historically as well. The existing hardcoded ≥75 score rule, M1/M15 un-swept-liquidity rejection and TP1-as-win accounting are unchanged.

---

## Not changing

- Strict/frequency CHoCH internals, OB detection + mean-threshold invalidation, fib gating, SL/ATR buffer, TP1/TP2 maths, bias engine rules, matrix A/B behaviour, page layouts (beyond the one override badge).
