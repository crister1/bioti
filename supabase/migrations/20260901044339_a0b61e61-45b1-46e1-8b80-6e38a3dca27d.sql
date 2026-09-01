CREATE TABLE public.active_setups (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users ON DELETE CASCADE,
  setup_key TEXT NOT NULL,
  symbol TEXT NOT NULL,
  asset_type TEXT NOT NULL DEFAULT 'crypto',
  pyth_symbol TEXT,
  matrix TEXT NOT NULL,
  ltf TEXT NOT NULL,
  mode TEXT NOT NULL,
  direction TEXT NOT NULL,
  score NUMERIC NOT NULL,
  win_rate NUMERIC NOT NULL DEFAULT 0,
  entry NUMERIC NOT NULL,
  stop_loss NUMERIC NOT NULL,
  tp1 NUMERIC NOT NULL,
  tp2 NUMERIC NOT NULL,
  rr NUMERIC NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, setup_key)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.active_setups TO authenticated;
GRANT ALL ON public.active_setups TO service_role;
ALTER TABLE public.active_setups ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users manage their own active setups" ON public.active_setups FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);