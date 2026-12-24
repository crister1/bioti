import { loadBtcCandles, needsBtcFilter, type BTCCandles } from "@/lib/smc/btc-context";
import { formatPrice } from "@/lib/format-price";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { getOhlcv } from "@/lib/market/ohlcv.functions";
import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { SymbolPicker } from "@/components/SymbolPicker";
import { ActiveExecution } from "@/components/ActiveExecution";
import type { MarketSymbol } from "@/lib/market/symbol-types";
import { listFavorites, addFavorite, removeFavorite } from "@/lib/market/favorites";
import { RefreshCw, Star, TriangleAlert, CircleCheck, CircleX, ChevronDown } from "lucide-react";
import {
  ALL_MATRICES,
  MATRIX_C,
  formatMatrix,
  processSMCStream,
  closedUpTo,
  type Candle,
  type Mode,
  type TimeframeMatrix,
} from "@/lib/smc";

export const Route = createFileRoute("/_authenticated/analysis")({
  head: () => ({
    meta: [
      { title: "Analysis — BIÓTI" },
      { name: "description", content: "Real-time SMC setup analysis with matrix confluence scoring." },
      { property: "og:title", content: "Analysis — BIÓTI" },
      { property: "og:description", content: "Live SMC engine with 6-rule verification and 100-pt confluence matrix." },
    ],
  }),
  component: AnalysisPage,
});

const DEFAULT_ASSET: MarketSymbol = { symbol: "BTC/USDT", type: "crypto", venue: "mexc" };

function sameCandleSeries(a: Candle[], b: Candle[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (left.ts !== right.ts || left.open !== right.open || left.high !== right.high ||
      left.low !== right.low || left.close !== right.close || left.volume !== right.volume) return false;
  }
  return true;
}

function AnalysisPage() {
  const [asset, setAsset] = useState<MarketSymbol>(DEFAULT_ASSET);
  const [favorites, setFavorites] = useState<MarketSymbol[]>([]);
  const symbol = asset.symbol;
  const favSymbols = favorites.map((f) => f.symbol);

  // Favourites are account-bound (backend), never device-bound.
  useEffect(() => {
    void listFavorites().then(setFavorites).catch((e) => console.error("[favorites] load", e));
  }, []);

  const toggleFavorite = (s: MarketSymbol) => {
    const exists = favorites.some((x) => x.symbol === s.symbol);
    setFavorites((f) => (exists ? f.filter((x) => x.symbol !== s.symbol) : [...f, s]));
    void (exists ? removeFavorite(s.symbol) : addFavorite(s))
      .catch((e) => console.error("[favorites] save", e))
      .then(() => listFavorites().then(setFavorites).catch(() => {}));
  };
  const [matrix, setMatrix] = useState<TimeframeMatrix>(MATRIX_C);
  const [mode, setMode] = useState<Mode>("strict");
  const [volumeMultiplier, setVolumeMultiplier] = useState(1);
  const [requireMtfAlignment, setRequireMtfAlignment] = useState(false);
  const [requireHtfAlignment, setRequireHtfAlignment] = useState(false);
  const [engineOpen, setEngineOpen] = useState(true);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [mtfCandles, setMtfCandles] = useState<Candle[]>([]);
  const [htfCandles, setHtfCandles] = useState<Candle[]>([]);
  const [source, setSource] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [lastUpdate, setLastUpdate] = useState<number>(0);
  const fetchOhlcv = useServerFn(getOhlcv);
  const tick = useRef(0);

  const load = async () => {
    setLoading(true);
    try {
      const base = { symbol, assetType: asset.type, pythSymbol: asset.pythSymbol };
      const [res, mtfRes, htfRes] = await Promise.all([
        fetchOhlcv({ data: { ...base, timeframe: matrix.ltf, limit: 3000 } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.mtf, limit: 1000 } }),
        fetchOhlcv({ data: { ...base, timeframe: matrix.htf, limit: 2000 } }),
      ]);
      setCandles((previous) => sameCandleSeries(previous, res.candles) ? previous : res.candles);
      setMtfCandles((previous) => sameCandleSeries(previous, mtfRes.candles) ? previous : mtfRes.candles);
      setHtfCandles((previous) => sameCandleSeries(previous, htfRes.candles) ? previous : htfRes.candles);
      setSource(res.source);
      setLastUpdate(Date.now());
    } catch (e) {
      console.error("[analysis] ohlcv error", e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); /* eslint-disable-next-line */ }, [symbol, matrix, asset.type]);
  useEffect(() => {
    const id = setInterval(() => { tick.current++; void load(); }, 15000);
    return () => clearInterval(id);
    // eslint-disable-next-line
  }, [symbol, matrix, asset.type]);

  const [btcCtx, setBtcCtx] = useState<BTCCandles | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    setBtcCtx(undefined);
    if (!needsBtcFilter(symbol, asset.type)) return;
    const run = () => loadBtcCandles(matrix, fetchOhlcv as never, { micro: 3000, inter: 1000, macro: 500 }).then((b) => { if (alive && b) setBtcCtx((previous) => previous && sameCandleSeries(previous.micro, b.micro) && sameCandleSeries(previous.inter, b.inter) && sameCandleSeries(previous.macro, b.macro) && previous.source === b.source ? previous : b); }).catch(() => {});
    void run();
    const id = setInterval(run, 15000);
    return () => { alive = false; clearInterval(id); };
    // eslint-disable-next-line
  }, [symbol, matrix, asset.type]);
  const analysis = useMemo(() => {
    if (candles.length < 60) return null;
    // Only CLOSED bars may inform structure — the forming bar is look-ahead, LTF included.
    const now = Date.now();
    const ltfClosed = closedUpTo(candles, now) ?? candles;
    const mtfClosed = closedUpTo(mtfCandles, now) ?? mtfCandles;
    const htfClosed = closedUpTo(htfCandles, now) ?? htfCandles;
    return processSMCStream({
      btc: btcCtx ? { macro: closedUpTo(btcCtx.macro, now) ?? btcCtx.macro, inter: closedUpTo(btcCtx.inter, now) ?? btcCtx.inter, micro: closedUpTo(btcCtx.micro, now) ?? btcCtx.micro } : undefined,
      symbol, matrix, mode, ltfCandles: ltfClosed, mtfCandles: mtfClosed, htfCandles: htfClosed, volumeMultiplier, requireMtfAlignment, requireHtfAlignment, assetType: asset.type,
    });
  }, [candles, mtfCandles, htfCandles, symbol, matrix, mode, volumeMultiplier, requireMtfAlignment, requireHtfAlignment, btcCtx]);

  if (!analysis) {
    return (
      <AppShell title="Analysis" subtitle={loading ? "Loading live data…" : "Awaiting data"}>
        <div className="mx-3 my-6 rounded-2xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">
          {loading ? "Streaming candles from MEXC/Bitget…" : "No candles yet — tap refresh."}
        </div>
      </AppShell>
    );
  }

  const scorePct = Math.min(100, Math.max(0, analysis.confluence.total));
  const scoreLabel = analysis.confluence.triggered
    ? `Strategy Qualified — ${analysis.confluence.total}/100 (≥${analysis.confluence.threshold})`
    : `Strategy Filtered — ${analysis.confluence.total}/100 (requires ≥${analysis.confluence.threshold} + independent confirmations)`;
    const ltfTriggerLabel = analysis.ltfTrigger === "SCOB"
    ? `4-Candle SCOB (${analysis.scob?.phase ?? "PRE_ENTRY"})`
    : analysis.ltfTrigger === "CHOCH" ? "LTF CHoCH Confirmed" : "Awaiting LTF Confirmation";
  const entrySourceLabel = analysis.ltfTrigger === "NONE" ? "MTF POI" : "LTF Confirmation";

  return (
    <AppShell
      title="Analysis"
      subtitle={source ? `Live via ${source.toUpperCase()} · ${matrix.ltf}` : `SMC engine · ${matrix.ltf}`}
      headerRight={
        <button
          onClick={() => void load()}
          className="h-9 w-9 rounded-full bg-card border border-border flex items-center justify-center"
          aria-label="Rescan"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
        </button>
      }
    >
      <div className="mx-3 mb-3 flex gap-2">
        <SymbolPicker
          value={asset}
          onChange={setAsset}
          favorites={favSymbols}
          onToggleFavorite={toggleFavorite}
          className="flex-1"
        />
        <button className="rounded-xl border border-border bg-card px-3 text-[11px] font-medium uppercase">{asset.type}</button>
        <button
          onClick={() => toggleFavorite(asset)}
          aria-label="Toggle favourite"
          className="h-10 w-10 rounded-xl border border-border bg-card flex items-center justify-center"
        >
          <Star className={`h-4 w-4 ${favSymbols.includes(symbol) ? "fill-primary text-primary" : "text-muted-foreground"}`} />
        </button>
      </div>
      <div className="mx-3 mb-3 flex gap-2">
        <div className="flex-1 rounded-xl border border-border bg-card px-3 py-2.5 text-[13px] font-medium text-muted-foreground">
          Feed: {(source || asset.venue).toUpperCase()}
        </div>
        <MatrixSelect value={matrix} onChange={setMatrix} className="flex-1" />
      </div>

      <div className="mx-3 mb-3 grid grid-cols-4 gap-2">
        <button onClick={() => void load()} className="rounded-xl border border-border bg-card py-2 text-[11px]">Scan</button>
        <button className="rounded-xl bg-primary text-primary-foreground py-2 text-[11px] font-semibold">Save plan</button>
        <button className="rounded-xl border border-border bg-card py-2 text-[11px]">Scan Favs</button>
        <button onClick={() => toggleFavorite(asset)} className="rounded-xl border border-border bg-card py-2 text-[11px]">{favSymbols.includes(symbol) ? "− Remove Fav" : "+ Add Fav"}</button>
      </div>

      {lastUpdate ? (
        <div className="mx-3 mb-2 text-[10px] text-muted-foreground text-right">
          Last stream: {new Date(lastUpdate).toLocaleTimeString()} · auto 15s
        </div>
      ) : null}

      <div className="mx-3 mb-3 flex items-center justify-between text-[11px] text-muted-foreground">
        <span>Interpret</span>
        <button
          onClick={() => setMode(mode === "strict" ? "frequency" : "strict")}
          className="text-primary font-semibold tracking-wide"
        >
          {mode === "strict" ? "STRICT →" : "FREQUENCY →"}
        </button>
      </div>

      {analysis.counterTrendAllowed ? (
        <div className="mx-3 mb-3 rounded-2xl border border-bull/40 bg-bull/10 p-4">
          <div className="flex items-center gap-2 text-bull font-semibold text-sm">
            <CircleCheck className="h-4 w-4" /> Counter-trend unlocked — {analysis.direction}
          </div>
          <p className="mt-1 text-[11px] text-bull/90">{analysis.counterTrendReason}</p>
          <p className="mt-1 text-[10px] text-bull/70">Bias source: {analysis.biasTimeframe} MTF</p>
        </div>
      ) : null}


      {analysis.criticalFilterFailed ? (
        <div className="mx-3 mb-3 rounded-2xl border border-bear/40 bg-bear/10 p-4">
          <div className="flex items-center gap-2 text-bear font-semibold text-sm">
            <TriangleAlert className="h-4 w-4" /> Critical filter failed
          </div>
          <ul className="mt-2 space-y-1 text-[11px] text-bear/90 list-disc pl-5">
            {analysis.failureReasons.map((r) => <li key={r}>{r}</li>)}
          </ul>
        </div>
      ) : null}

      <div className="mx-3 mb-3 rounded-2xl border border-border bg-card p-4">
        <div className="flex items-center justify-between">
          <div className="font-semibold text-sm">Current Setup</div>
        </div>
        <div className="mt-2 flex flex-wrap gap-2 text-[10px]">
          <Chip className={analysis.direction === "SHORT" ? "text-bear border-bear/40" : "text-bull border-bull/40"}>
            {analysis.direction === "SHORT" ? "↓" : "↑"} {analysis.direction}
          </Chip>
          <Chip>{analysis.tradeStatus}</Chip>
          <Chip>POI: OB + IDM</Chip>
          <Chip>SL buf 1.8× ATR</Chip>
          <Chip className={analysis.fibZone === "PREMIUM" ? "text-bear border-bear/40" : "text-bull border-bull/40"}>
            {analysis.fibZone} {(analysis.fibLevel * 100).toFixed(0)}%
          </Chip>
          <Chip>{formatMatrix(matrix)}</Chip>
        </div>

        <dl className="mt-3 divide-y divide-border text-[12px]">
          <Row label="Pair"><span>{symbol.replace("/", "")}</span></Row>
          <Row label="Direction"><span className={analysis.direction === "SHORT" ? "text-bear" : "text-bull"}>{analysis.direction}</span></Row>
          <Row label={`HTF Bias (${matrix.htf})`}>
            <span className={analysis.htfBias === "SHORT" ? "text-bear" : analysis.htfBias === "LONG" ? "text-bull" : "text-muted-foreground"}>
              {analysis.htfBias} · {analysis.biasReason}
            </span>
          </Row>
          <Row label="Bias source"><span>{analysis.biasTimeframe} structure{analysis.counterTrendAllowed ? " · counter-trend" : ""}</span></Row>
          <Row label="LTF / MTF / HTF"><span>{matrix.ltf} · {matrix.mtf} · {matrix.htf}</span></Row>
          <Row label="LTF Execution Trigger"><span>{ltfTriggerLabel}</span></Row>
          <Row label={`Entry A · Aggressive (${entrySourceLabel}${analysis.ltfTrigger === "NONE" ? " FVG" : " Level"})`}><span className="tabular-nums">{fmt(analysis.entryAggressive)}</span></Row>
          <Row label={`Entry B · Conservative (${entrySourceLabel}${analysis.ltfTrigger === "NONE" ? " Midpoint" : " Level"})`}><span className="tabular-nums text-bull">{fmt(analysis.entryConservative)}</span></Row>
          <Row label="Stop Loss (1.8× ATR buffered)"><span className="tabular-nums text-bear">{fmt(analysis.stopLoss)}</span></Row>
          <Row label="Inducement (IDM)"><span className="tabular-nums">{fmt(analysis.inducement.price)} · {analysis.inducement.state}</span></Row>
          <Row label="Take Profit 1 (60% of TP2)"><span className="tabular-nums">{fmt(analysis.tp1)}</span></Row>
          <Row label="Take Profit 2 (major swing)"><span className="tabular-nums">{fmt(analysis.tp2)}</span></Row>
          <Row label="Realised R:R"><span className="tabular-nums">1:{analysis.rr.rr.toFixed(2)}</span></Row>
          <Row label="Current Live Price"><span className="tabular-nums">{fmt(analysis.currentPrice)}</span></Row>
          <Row label="ATR (14)"><span className="tabular-nums">{analysis.atr14.toFixed(4)}</span></Row>
          <Row label="Un-swept pools beyond SL"><span className="tabular-nums text-warn">{analysis.unsweptPools}</span></Row>
          <Row label="Trade Status"><span className={analysis.confluence.triggered ? "text-bull" : "text-warn"}>{analysis.tradeStatus}</span></Row>
        </dl>

        <div className="mt-4 rounded-xl border border-border/70 bg-muted/20 p-3">
          <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Live structural evidence · engine source values</div>
          <dl className="mt-2 divide-y divide-border/60 text-[11px]">
            <Row label="External dealing range"><span className="tabular-nums">{fmt(analysis.dealingRange.low)} — {fmt(analysis.dealingRange.high)}</span></Row>
            <Row label="Equilibrium · 50%"><span className="tabular-nums">{fmt(analysis.dealingRange.equilibrium)}</span></Row>
            <Row label="Protected HTF low / high"><span className="tabular-nums">{analysis.protectedLow != null ? fmt(analysis.protectedLow) : "not confirmed"} / {analysis.protectedHigh != null ? fmt(analysis.protectedHigh) : "not confirmed"}</span></Row>
            <Row label={`Selected POI · ${analysis.poiOrigin ?? "—"}`}><span className="tabular-nums">{fmt(analysis.poi.ob.low)} — {fmt(analysis.poi.ob.high)} · {analysis.poi.status}</span></Row>
            <Row label="POI midpoint"><span className="tabular-nums">{fmt(analysis.poi.ob.mid)}</span></Row>
            <Row label="FVG bounds"><span className="tabular-nums">{analysis.poi.fvg ? `${fmt(analysis.poi.fvg.low)} — ${fmt(analysis.poi.fvg.high)}` : "no selected FVG"}</span></Row>
            <Row label="Liquidity raid"><span>{analysis.liquiditySweep?.swept ? `${analysis.liquiditySweep.timeframe ?? "—"} · level ${fmt(analysis.liquiditySweep.level ?? 0)} · wick ${fmt(analysis.liquiditySweep.price ?? 0)}` : "not confirmed"}</span></Row>
            <Row label="Body-close CHoCH"><span>{analysis.choch.valid ? `${analysis.choch.validationType} · level ${fmt(analysis.choch.preRaidLevel ?? 0)}` : analysis.choch.message}</span></Row>
            <Row label="Setup lifecycle"><span>{analysis.setupModel ?? "NONE"} · {analysis.setupState ?? "—"}</span></Row>
            <Row label="LTF confirmation"><span>{analysis.ltfTrigger ?? "NONE"} · {analysis.scob?.phase ?? "—"}</span></Row>
            <Row label="TP2 provenance"><span>{analysis.targetAudit?.tp2Source ?? "not available"} · {analysis.targetAudit?.targetTimeframe ?? "—"}</span></Row>
          </dl>
          {analysis.institutional ? (
            <div className="mt-3 border-t border-border/60 pt-2">
              <div className="text-[10px] font-semibold uppercase tracking-wide">16-diagram institutional audit · {analysis.institutional.applied ? "APPLIED" : "NOT APPLIED"}</div>
              {analysis.institutional.skippedReason ? <p className="mt-1 text-[10px] text-muted-foreground">{analysis.institutional.skippedReason}</p> : null}
              <ul className="mt-2 space-y-1">
                {analysis.institutional.checks.map((check) => (
                  <li key={check.key} className="text-[10px] text-muted-foreground">
                    <span className={check.passed ? "text-bull" : check.hard ? "text-bear" : "text-warn"}>{check.passed ? "PASS" : check.hard ? "BLOCK" : "FAIL"}</span>
                    {" · "}{check.label} · diagrams {check.diagrams.join(", ")} · {check.detail}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

        <p className="mt-3 text-[10px] text-muted-foreground">
          Core checklist: {analysis.checklist.filter((r) => r.passed).length}/6 · Full strategy gate: {analysis.confluence.triggered ? "QUALIFIED" : "FILTERED"}. {analysis.failureReasons.slice(0, 1).join(" · ")}
        </p>

        <div className="mt-4">
          <div className="flex items-center justify-between text-[10px] uppercase tracking-widest text-muted-foreground">
            <span>Confluence</span>
            <span className="tabular-nums">{scorePct}%</span>
          </div>
          <div className="mt-1 h-1.5 rounded-full bg-muted overflow-hidden">
            <div
              className="h-full rounded-full transition-all"
              style={{
                width: `${scorePct}%`,
                background: analysis.confluence.triggered ? "var(--bull)" : "linear-gradient(90deg, var(--warn), var(--bull))",
              }}
            />
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground">{scoreLabel}</div>
        </div>

        <ul className="mt-4 space-y-1.5">
          {analysis.checklist.map((r) => <ChecklistRow key={r.key} passed={r.passed} label={r.label} detail={r.detail} />)}
          {analysis.confluence.modules.map((m) => (
            <ChecklistRow key={m.key} passed={m.passed} label={`${m.label} (+${m.max} pts)`} detail={m.detail} accent />
          ))}
        </ul>

        <div className="mt-3 flex items-center justify-between text-[10px] uppercase tracking-widest text-muted-foreground">
          <span>Mode: <span className="text-foreground font-semibold">{mode.toUpperCase()}</span></span>
             <span>Confluence tier: <span className={analysis.confluence.triggered ? "text-bull" : "text-bear"}>{analysis.confluence.triggered ? "FULL STRATEGY QUALIFIED" : "FULL STRATEGY FILTERED"}</span></span>
        </div>
      </div>

      <div className="mx-3 mb-3 rounded-2xl border border-border bg-card p-4">
        <div className="flex items-center justify-between text-sm font-semibold">
          <span>Setup quality evidence</span>
          <span>{analysis.setupQuality.grade.replace("_", " ")} · {analysis.setupQuality.status}</span>
        </div>
        <p className="mt-1 text-[10px] text-muted-foreground">
          {analysis.setupQuality.passedModules}/{analysis.setupQuality.totalModules} confluence modules passed · {analysis.setupQuality.score}/100 heuristic points. This is rule completeness, not win probability.
        </p>
        {analysis.setupQuality.reasons.length > 0 ? (
          <ul className="mt-2 list-disc space-y-1 pl-4 text-[10px] text-muted-foreground">
            {analysis.setupQuality.reasons.slice(0, 4).map((reason) => <li key={reason}>{reason}</li>)}
          </ul>
        ) : (
          <p className="mt-2 text-[10px] text-bull">All confluence modules and required setup evidence are present.</p>
        )}
      </div>

      <div className="mx-3 mb-3 grid grid-cols-2 gap-3">
        <StatCard label="Setup quality" value={analysis.setupQuality.grade.replace("_", " ")} sub={analysis.setupQuality.status} />
        <StatCard label="Market regime" value={analysis.marketRegime.regime} sub={`${analysis.marketRegime.volatility} volatility · ${analysis.marketRegime.confidence} confidence`} />
        <StatCard
          label="Killzone"
          value={analysis.killzone.name}
          sub={analysis.killzone.active ? "Active" : "Off"}
          valueColor={analysis.killzone.active ? "text-bull" : "text-muted-foreground"}
        />
        <StatCard label="BSL distance" value={`${analysis.bslDistancePct.toFixed(2)}%`} sub={`@ ${fmt(analysis.bsl)}`} />
        <StatCard label="SSL distance" value={`${analysis.sslDistancePct.toFixed(2)}%`} sub={`@ ${fmt(analysis.ssl)}`} />
      </div>

      <ActiveExecution favorites={favorites} mode={mode} volumeMultiplier={volumeMultiplier} />

      <div className="mx-3 mb-6 rounded-2xl border border-border bg-card">
        <button onClick={() => setEngineOpen((o) => !o)} className="w-full flex items-center justify-between px-4 py-3 text-sm">
          <span className="font-semibold">Engine settings</span>
          <ChevronDown className={`h-4 w-4 transition-transform ${engineOpen ? "" : "-rotate-90"}`} />
        </button>
        {engineOpen ? (
          <div className="px-4 pb-4 space-y-4 text-[12px]">
            <SliderRow label={`Volume multiplier — ${volumeMultiplier.toFixed(2)}×`} value={volumeMultiplier} onChange={setVolumeMultiplier} min={0.5} max={3} step={0.05} />
            <label className="flex items-center justify-between rounded-xl border border-border bg-surface/60 px-3 py-2">
              <span><span className="block text-[12px] font-medium">Require MTF alignment</span><span className="block text-[10px] text-muted-foreground">Block setups when matrix MTF disagrees with trade direction</span></span>
              <input type="checkbox" checked={requireMtfAlignment} onChange={(e) => setRequireMtfAlignment(e.target.checked)} className="h-4 w-4 accent-primary" />
            </label>
            <label className="flex items-center justify-between rounded-xl border border-border bg-surface/60 px-3 py-2">
              <span><span className="block text-[12px] font-medium">Require HTF alignment</span><span className="block text-[10px] text-muted-foreground">Block setups when matrix HTF disagrees with trade direction</span></span>
              <input type="checkbox" checked={requireHtfAlignment} onChange={(e) => setRequireHtfAlignment(e.target.checked)} className="h-4 w-4 accent-primary" />
            </label>
            <SliderRow label="Discount Fib window — 0.30 to 0.50" value={0.5} onChange={() => undefined} min={0.3} max={0.8} step={0.05} />
            <div className="grid grid-cols-2 gap-3">
              <SettingField label="London killzone" value="07:00 — 11:00 UTC" />
              <SettingField label="NY killzone" value="12:00 — 16:00 UTC" />
            </div>
            <ToggleRow label="News blackout" sub="Skip 30 min before / 15 min after high-impact" />
            <ToggleRow label="Verify SL liquidity" sub="Invalidate setup if un-swept pools sit directly beyond SL" defaultOn />
          </div>
        ) : null}
      </div>
    </AppShell>
  );
}

function fmt(n: number) {
  return formatPrice(n);
}


function Chip({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`rounded-full border border-border bg-muted/40 px-2 py-1 text-[10px] font-medium ${className}`}>{children}</span>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between py-2">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function ChecklistRow({ passed, label, detail, accent }: { passed: boolean; label: string; detail: string; accent?: boolean }) {
  return (
    <li className={`flex items-center justify-between gap-2 rounded-xl border border-border/60 ${accent ? "bg-surface-2/40" : "bg-surface/60"} px-3 py-2`}>
      <div className="flex items-center gap-2">
        {passed ? <CircleCheck className="h-4 w-4 text-bull" /> : <CircleX className="h-4 w-4 text-muted-foreground" />}
        <span className="text-[12px] font-medium">{label}</span>
      </div>
      <span className="text-[10px] text-muted-foreground text-right">{detail}</span>
    </li>
  );
}

function StatCard({ label, value, sub, valueColor }: { label: string; value: string; sub: string; valueColor?: string }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <div className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className={`mt-1 text-2xl font-bold tabular-nums ${valueColor ?? ""}`}>{value}</div>
      <div className="text-[10px] text-muted-foreground mt-0.5">{sub}</div>
    </div>
  );
}

function Select({ value, onChange, options, className = "" }: { value: string; onChange: (v: string) => void; options: string[]; className?: string }) {
  return (
    <div className={`relative ${className}`}>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full appearance-none rounded-xl border border-border bg-card px-3 py-2.5 text-[13px] font-medium pr-8"
      >
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
    </div>
  );
}

function MatrixSelect({ value, onChange, className = "" }: { value: TimeframeMatrix; onChange: (m: TimeframeMatrix) => void; className?: string }) {
  return (
    <div className={`relative ${className}`}>
      <select
        value={value.name}
        onChange={(e) => onChange(ALL_MATRICES.find((m) => m.name === e.target.value) ?? MATRIX_C)}
        className="w-full appearance-none rounded-xl border border-border bg-card px-3 py-2.5 text-[13px] font-medium pr-8"
      >
        {ALL_MATRICES.map((m) => <option key={m.name} value={m.name}>{m.ltf} · MTF {m.mtf} · HTF {m.htf}</option>)}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
    </div>
  );
}

function SliderRow({ label, value, onChange, min, max, step }: { label: string; value: number; onChange: (n: number) => void; min: number; max: number; step: number }) {
  return (
    <div>
      <div className="mb-1 text-[11px] text-muted-foreground">{label}</div>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-primary" />
    </div>
  );
}

function SettingField({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-border bg-surface/60 px-3 py-2">
      <div className="text-[10px] text-muted-foreground uppercase tracking-widest">{label}</div>
      <div className="text-[12px] font-medium mt-0.5">{value}</div>
    </div>
  );
}

function ToggleRow({ label, sub, defaultOn }: { label: string; sub: string; defaultOn?: boolean }) {
  const [on, setOn] = useState(!!defaultOn);
  return (
    <div className="flex items-center justify-between rounded-xl border border-border bg-surface/60 px-3 py-2">
      <div>
        <div className="text-[12px] font-medium">{label}</div>
        <div className="text-[10px] text-muted-foreground">{sub}</div>
      </div>
      <button onClick={() => setOn((v) => !v)} className={`h-6 w-11 rounded-full transition-colors ${on ? "bg-primary" : "bg-muted"} relative`}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-background transition-transform ${on ? "translate-x-5" : "translate-x-0.5"}`} />
      </button>
    </div>
  );
}
