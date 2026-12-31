CREATE TABLE IF NOT EXISTS public.live_execution_outcomes (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users ON DELETE CASCADE,
  setup_key TEXT NOT NULL,
  symbol TEXT NOT NULL,
  asset_type TEXT NOT NULL DEFAULT 'crypto',
  matrix TEXT NOT NULL,
  mode TEXT NOT NULL,
  direction TEXT NOT NULL,
  entry NUMERIC NOT NULL,
  stop_loss NUMERIC NOT NULL,
  tp1 NUMERIC NOT NULL,
  tp2 NUMERIC NOT NULL,
  setup_at TIMESTAMPTZ NOT NULL,
  filled_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','FILLED','TP1_HIT','TP2_HIT','STOPPED')),
  tp1_hit BOOLEAN NOT NULL DEFAULT FALSE,
  outcome TEXT CHECK (outcome IN ('WIN','LOSS')),
  regime_at_setup TEXT,
  regime_at_entry TEXT,
  regime_at_resolution TEXT,
  last_processed_ts BIGINT NOT NULL,
  r_multiple NUMERIC,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, setup_key)
);
CREATE INDEX IF NOT EXISTS live_execution_outcomes_scope_idx
  ON public.live_execution_outcomes (user_id, symbol, matrix, mode, resolved_at DESC);
ALTER TABLE public.live_execution_outcomes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage their own live execution outcomes" ON public.live_execution_outcomes;
CREATE POLICY "Users manage their own live execution outcomes" ON public.live_execution_outcomes
  FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.live_execution_outcomes TO authenticated;
GRANT ALL ON public.live_execution_outcomes TO service_role;
