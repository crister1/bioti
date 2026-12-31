CREATE TABLE IF NOT EXISTS public.live_learning_insights (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  matrix TEXT NOT NULL,
  mode TEXT NOT NULL,
  resolved_sample_count INTEGER NOT NULL DEFAULT 0,
  regime_performance JSONB NOT NULL DEFAULT '[]'::jsonb,
  pattern_performance JSONB NOT NULL DEFAULT '[]'::jsonb,
  adaptive_shadow JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, symbol, matrix, mode)
);
CREATE INDEX IF NOT EXISTS live_learning_insights_scope_idx
  ON public.live_learning_insights (user_id, symbol, matrix, mode);
ALTER TABLE public.live_learning_insights ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage their own live learning insights" ON public.live_learning_insights;
CREATE POLICY "Users manage their own live learning insights" ON public.live_learning_insights
  FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.live_learning_insights TO authenticated;
GRANT ALL ON public.live_learning_insights TO service_role;
