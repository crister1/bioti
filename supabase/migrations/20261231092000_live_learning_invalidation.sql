ALTER TABLE public.live_execution_outcomes
  DROP CONSTRAINT IF EXISTS live_execution_outcomes_status_check;
ALTER TABLE public.live_execution_outcomes
  ADD CONSTRAINT live_execution_outcomes_status_check
  CHECK (status IN ('PENDING','FILLED','TP1_HIT','TP2_HIT','STOPPED','INVALIDATED'));
