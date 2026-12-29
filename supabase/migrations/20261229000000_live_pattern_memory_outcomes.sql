-- Durable, user-scoped evidence for LIVE Pattern Memory.
-- Rows represent only filled and resolved trades. No-fill, open and breakeven
-- outcomes are intentionally not representable in this table.

CREATE TABLE public.live_pattern_memory_outcomes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  setup_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  matrix TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('strict', 'frequency')),
  direction TEXT NOT NULL CHECK (direction IN ('LONG', 'SHORT')),
  setup_model TEXT NOT NULL,
  poi_type TEXT NOT NULL,
  ltf_confirmation TEXT NOT NULL,
  entry_pd_zone TEXT NOT NULL,
  htf_pd_qualified BOOLEAN NOT NULL,
  entry_price NUMERIC NOT NULL CHECK (entry_price > 0),
  filled_at TIMESTAMPTZ NOT NULL,
  exit_price NUMERIC NOT NULL CHECK (exit_price > 0),
  resolved_at TIMESTAMPTZ NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('WIN', 'LOSS')),
  r_multiple NUMERIC NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT live_pattern_outcome_resolution_after_fill CHECK (resolved_at > filled_at),
  CONSTRAINT live_pattern_outcome_user_setup_unique UNIQUE (user_id, setup_id)
);

CREATE INDEX idx_live_pattern_outcomes_scope
  ON public.live_pattern_memory_outcomes
  (user_id, symbol, matrix, mode, resolved_at DESC);

ALTER TABLE public.live_pattern_memory_outcomes ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can read own live pattern outcomes"
  ON public.live_pattern_memory_outcomes
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- Inserts are user-scoped. The application must only call this after it has
-- independently verified both the fill and the final WIN/LOSS resolution.
CREATE POLICY "Users can insert own live pattern outcomes"
  ON public.live_pattern_memory_outcomes
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

-- Deliberately no UPDATE or DELETE policy: resolved evidence is append-only.
GRANT SELECT, INSERT ON public.live_pattern_memory_outcomes TO authenticated;
GRANT ALL ON public.live_pattern_memory_outcomes TO service_role;
