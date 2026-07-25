# BIÓTI — SMC Trading Dashboard Build Plan

Full spec is ~2 weeks of engineering. I'll ship in 4 phases so each turn delivers a working, testable slice instead of one broken mega-commit. Analysis page is priority; Trade page stays blank per your ask.

---

## Phase 1 (this turn) — Foundation + Analysis page

**Backend**
- Enable Lovable Cloud (Postgres + edge/server functions + secrets).
- Tables: `watchlist_assets`, `trade_journal`, `ohlcv_cache`, `pyth_cache`, `analysis_cache`, `user_settings`. RLS + grants per policy.

**Design system** (`src/styles.css`)
- AMOLED dark: `--background: oklch(0.02 0 0)`, deep card `oklch(0.08 0.005 250)`, primary emerald `oklch(0.72 0.18 155)`, danger `oklch(0.65 0.22 27)`, muted borders. Inter font via `<link>` in `__root`. Semantic tokens only.

**Mobile shell**
- Sticky top header (hamburger + BIÓTI logo + page title).
- Fixed bottom tab bar: Market · Chart · Analysis · AI · Trade · Profile (6 icons, active = emerald).
- Routes: `/` → Market (watchlist), `/chart`, `/analysis`, `/ai`, `/trade` (blank placeholder), `/profile`.

**Analysis page (full)**
- Symbol / exchange / timeframe selectors with the strict 3-tier matrix auto-lock (M1→M15→1H · M5→1H→4H · M15→1H→1D).
- Scan / Save plan / Scan Favs / Add Fav actions. STRICT ↔ FREQUENCY toggle.
- Critical filter red banner when rules fail.
- Current Setup table (Pair, Direction, LTF/MTF/HTF, Entry A aggressive FVG 0.5, Entry B conservative OB 0.5, SL, IDM, TP1, TP2, live price, ATR, un-swept pools, trade status).
- **Matrix Confluence progress bar** bound to 0–100 score, header text "Filtered — X/100 Matrix Score" or "Execution Triggered — X/100".
- 6-rule SMC checklist + 4 new confluence nodes (S&D +20, CRT +15, BR +15, S&R +15).
- Win-rate projection, killzone (London/NY/Silver Bullet), BSL/SSL distance %.
- Engine Settings drawer at bottom: volume mult, Fib window, London/NY killzones, news blackout, verify SL liquidity toggle, strict-mode switch.

**SMC engine (TypeScript, modular, tested-shape)**
- `src/lib/smc/` : `matrix.ts` (3-tier), `liquidity.ts` (BSL/SSL invert), `choch.ts` (strict + frequency two-signature), `pois.ts` (No-Sweep-No-POI), `fib.ts`, `atr.ts`, `pipeline.ts` (`processSMCStream()`), `confluence.ts` (5 modules, 100pt), `rr.ts` (Profile A velocity 1:5 / Profile B structural 1:3).
- Pure functions on candle arrays; runs on server fn + client with same code.

## Phase 2 — Chart page + live data + backtest

- MEXC WS (primary) + Bitget REST fallback for crypto OHLCV; Pyth Hermes WS for forex/commodities/indices/stocks. Server functions `getOhlcv`, `getLivePrice`. `ohlcv_cache` table + cron caching via `pg_cron` calling `/api/public/cache-refresh`.
- Chart page with **TradingView Lightweight Charts**, symbol/exchange/TF selectors matching Analysis, overlays for OB / FVG / entries / SL / TP1 / TP2 / IDM, setup checklist sidebar.
- Backtest engine at bottom of chart: up to 50k candles, strict vs frequency toggle, outputs win rate, PF, trades, avg R, equity curve, Body-close vs Wick CHoCH comparison.

## Phase 3 — AI Interpreter + Volume pipeline

- `/ai` page: "SMC Newbie Interpreter" chat, streaming via `google/gemini-2.5-flash`, server route `src/routes/api/chat.ts`. System prompt: whale/small-fish analogies, "bus already left the station" for invalid, TAKE/SKIP/WAIT verdict, Honey Pot distance, confidence score. Server-cached structural analysis per symbol.
- Volume pipeline server fns computing RVOL, CVD/implied delta, institutional surge (RVOL ≥ 2.10× + 3:1 imbalance). Endpoint `/api/v1/smc-volume?symbol=&type=`. Ring buffers per asset, 60-min rolling.

## Phase 4 — Market + Profile + polish

- Market/Watchlist page: promo gradient banner ("Love BIÓTI?"), collapsible sections Crypto / Stocks / Commodities / Forex, MarketRow with icon, ticker, name, price, %chg (green/red), add-list, favorites.
- Profile page: BIÓTI Trader card (strict mode · N/6 rules), Trade Journal list, **CSV export**.
- Search 1500+ pairs modal on Chart/Analysis selectors (Crypto/Forex/Comm./Idx./Stock tabs).
- Head metadata per route, sitemap.xml, robots.txt.

---

## Technical notes

- Fonts: Inter via `<link>` in `__root.tsx` head, never `@import` in CSS.
- All state-driving SMC logic is pure and lives in `src/lib/smc/*` so the same code powers Analysis UI, backtest, and AI context.
- No mocks in shipped Analysis: it consumes the real engine over cached OHLCV. Phase 1 seeds `ohlcv_cache` with a BTCUSDT M15 fixture so the page renders real numbers before the WS lands in phase 2.
- Trade page: intentionally blank placeholder ("Coming soon") per your instruction.
- AI Interpreter uses `google/gemini-2.5-flash`, chat-route streaming pattern, deterministic per-symbol cache.

Starting Phase 1 immediately after you approve.