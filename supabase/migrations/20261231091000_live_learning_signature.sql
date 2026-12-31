ALTER TABLE public.live_execution_outcomes
  ADD COLUMN IF NOT EXISTS pattern_signature JSONB;
