## Institutional SMC Remediation

### Scope
- Gate stale/out-of-range POIs in the checklist and require both valid entry-side and live-market Premium/Discount alignment.
- Anchor confirmed CHoCH/SCOB entries, stops, targets, and R:R to the LTF confirmation while preserving the existing matrix risk rules.
- Make backtests evaluate fills from the next candle, use TP2 as the only pre-fill runner barrier, reuse stable higher-timeframe calculations, and run only the selected mode on demand.
- Show LTF trigger/entry source and confirmation levels in the existing Analysis and Chart displays without changing layout or styling.
- Add focused regression coverage and run `bunx vitest run src/lib/smc/institutional.test.ts`.

### Technical details
- Keep the ≥75 confluence gate, ≥75 Active Execution confluence and ≥70% win-rate gates, strict ≥0.1-pip sweeps, and current provider/UI structure.
- Share a per-backtest structural cache keyed by the latest MTF/HTF candle timestamps; cache bias, both POIs, protected levels, and PD range calculations.
- Preserve prior-mode results and execute an unrun mode only when the user requests it.
