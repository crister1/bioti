<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show  up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->
- BTC context and the standalone Two-Tier modifier are not connected to the V2 authorization path. Do not claim they affect live or backtest scores unless a matrix-correct integration is explicitly implemented and tested.

- OANDA practice is the first OHLCV source for any non-crypto symbol in `oanda-catalog.ts`; calls run server-side via dynamic import of `oanda.server.ts`, live prices are polled (edge runtime cannot hold streams).

- TF hierarchy is Model 1 + Matrix D: A 1m/5m/15m, B 5m/15m/1H, C 15m/1H/4H, D 15m/4H/1D (src/lib/smc/matrix.ts); checklist engines run on the matrix-native timeframe from pdMatrixResolver, CHoCH always on the LTF.

- The active institutional decision authority is src/lib/smc/institutional-engine-v2.ts, adapted by src/lib/smc/institutional-analysis-v2.ts and routed through processSMCStream in pipeline.ts. It owns confirmed external protected swings, displacement/FVG-qualified OBs, directional IDM sweeps, subsequent POI taps, closed-candle LTF confirmation, stops beyond the exact external-liquidity sweep wick tied to the selected OB, structural TP2 and the minimum 3R gate. Shared protected-level primitives live in institutional-structure.ts; backtest execution costs live in institutional-risk.ts. Do not reintroduce the retired dual-setup, SCOB, or legacy POI/zone-selection pipeline.

- Active Execution scans run 100% client-side in scan-runner.ts; /api/public/scan and the pg_cron job + key/cursor tables were decommissioned, so no background compute runs when the user is away.

- Backtest friction: R is reduced by the asset-sensitive estimated bid/ask spread plus the flat 4 bps round-trip fee from institutional-risk.ts; runner resolution remains TP2-based.

- Backtests pass a per-run cache of confirmed HTF institutional structure keyed by symbol, matrix and closed HTF timestamps; recompute execution-timeframe lifecycle and live-price gates at each evaluation.

- P0 institutional execution (2026-12-25): authorized entry is the OB mean-threshold (Layer B), not the LTF confirmation close. Confirmation only arms the setup. Absolute stop buffer is ATR-scaled (crypto 1.8×, commodity 1.0×, FX/other 0.5×) with a 3 bps percent floor. M5 matrices enforce London/NY UTC killzones. Non-directional HTF structure (trend=0) never invents a LONG bias for authorization.
