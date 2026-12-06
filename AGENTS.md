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
- BTC Two-Tier confluence modifier is applied only as a post-score adjustment in processSMCStream when `btc` candles are passed (crypto altcoins); callers load BTC via btc-context's 15s shared cache — keeps the core engines untouched and avoids per-pair BTC refetches.

- OANDA practice is the first OHLCV source for any non-crypto symbol in `oanda-catalog.ts`; calls run server-side via dynamic import of `oanda.server.ts`, live prices are polled (edge runtime cannot hold streams).

- TF hierarchy is Model 1 + Matrix D: A 1m/5m/15m, B 5m/15m/1H, C 15m/1H/4H, D 15m/4H/1D (src/lib/smc/matrix.ts); checklist engines run on the matrix-native timeframe from pdMatrixResolver, CHoCH always on the LTF.

- Institutional structural logic lives in src/lib/smc/institutional.ts: protected High/Low validation, Decisional/Extreme dual-POI routing (Setup 1/2), 3-Bar SCOB Pre-Entry/trigger/cancel lifecycle, and matrix-routed SL/TP buffers; pipeline consumes it rather than re-deriving these rules.

- Active Execution scans run 100% client-side in scan-runner.ts; /api/public/scan and the pg_cron job + key/cursor tables were decommissioned, so no background compute runs when the user is away.

- Backtest friction: R is reduced by estimated bid/ask spread (asset-sensitive, institutional.ts) plus the flat 4 bps round-trip fee; M5 banks at TP1 for every matrix fast tier.

- Backtests pass a per-run pipeline structure cache keyed by matrix/mode and the latest closed MTF/HTF timestamps; memoize only stable higher-timeframe structure and PD calculations while recomputing live-price gates each step.
