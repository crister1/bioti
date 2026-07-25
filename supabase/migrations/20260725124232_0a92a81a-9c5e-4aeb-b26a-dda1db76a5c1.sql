
-- OHLCV cache (shared, public read)
CREATE TABLE public.ohlcv_cache (
  id BIGSERIAL PRIMARY KEY,
  symbol TEXT NOT NULL,
  exchange TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  open NUMERIC NOT NULL,
  high NUMERIC NOT NULL,
  low NUMERIC NOT NULL,
  close NUMERIC NOT NULL,
  volume NUMERIC NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(symbol, exchange, timeframe, ts)
);
CREATE INDEX idx_ohlcv_lookup ON public.ohlcv_cache(symbol, exchange, timeframe, ts DESC);
GRANT SELECT ON public.ohlcv_cache TO anon, authenticated;
GRANT ALL ON public.ohlcv_cache TO service_role;
ALTER TABLE public.ohlcv_cache ENABLE ROW LEVEL SECURITY;
CREATE POLICY "OHLCV public read" ON public.ohlcv_cache FOR SELECT USING (true);

-- Pyth cache
CREATE TABLE public.pyth_cache (
  id BIGSERIAL PRIMARY KEY,
  symbol TEXT NOT NULL,
  asset_type TEXT NOT NULL,
  price NUMERIC NOT NULL,
  confidence NUMERIC,
  ts TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(symbol, ts)
);
CREATE INDEX idx_pyth_lookup ON public.pyth_cache(symbol, ts DESC);
GRANT SELECT ON public.pyth_cache TO anon, authenticated;
GRANT ALL ON public.pyth_cache TO service_role;
ALTER TABLE public.pyth_cache ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Pyth public read" ON public.pyth_cache FOR SELECT USING (true);

-- Analysis cache (SMC setup snapshots per symbol/timeframe)
CREATE TABLE public.analysis_cache (
  id BIGSERIAL PRIMARY KEY,
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  mode TEXT NOT NULL,
  payload JSONB NOT NULL,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(symbol, timeframe, mode)
);
GRANT SELECT ON public.analysis_cache TO anon, authenticated;
GRANT ALL ON public.analysis_cache TO service_role;
ALTER TABLE public.analysis_cache ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Analysis public read" ON public.analysis_cache FOR SELECT USING (true);

-- Watchlist (per user)
CREATE TABLE public.watchlist_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  asset_type TEXT NOT NULL,
  favorite BOOLEAN NOT NULL DEFAULT false,
  list_name TEXT NOT NULL DEFAULT 'default',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(user_id, symbol, list_name)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.watchlist_assets TO authenticated;
GRANT ALL ON public.watchlist_assets TO service_role;
ALTER TABLE public.watchlist_assets ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Own watchlist" ON public.watchlist_assets FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Trade journal
CREATE TABLE public.trade_journal (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  direction TEXT NOT NULL,
  entry_price NUMERIC,
  stop_loss NUMERIC,
  tp1 NUMERIC,
  tp2 NUMERIC,
  mode TEXT NOT NULL DEFAULT 'strict',
  status TEXT NOT NULL DEFAULT 'planned',
  matrix_score INTEGER,
  r_multiple NUMERIC,
  notes TEXT,
  payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.trade_journal TO authenticated;
GRANT ALL ON public.trade_journal TO service_role;
ALTER TABLE public.trade_journal ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Own trades" ON public.trade_journal FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- User settings
CREATE TABLE public.user_settings (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL DEFAULT 'strict',
  volume_multiplier NUMERIC NOT NULL DEFAULT 1.0,
  fib_min NUMERIC NOT NULL DEFAULT 0.30,
  fib_max NUMERIC NOT NULL DEFAULT 0.50,
  london_kz TEXT NOT NULL DEFAULT '07:00-11:00',
  ny_kz TEXT NOT NULL DEFAULT '12:00-16:00',
  news_blackout BOOLEAN NOT NULL DEFAULT false,
  verify_sl_liquidity BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_settings TO authenticated;
GRANT ALL ON public.user_settings TO service_role;
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Own settings" ON public.user_settings FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
