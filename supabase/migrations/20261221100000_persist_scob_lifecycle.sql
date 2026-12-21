-- Persist SCOB lifecycle on the existing active setup row; no new worker or table.
ALTER TABLE public.active_setups
  ADD COLUMN IF NOT EXISTS phase text NOT NULL DEFAULT 'CONFIRMED',
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

ALTER TABLE public.active_setups
  DROP CONSTRAINT IF EXISTS active_setups_phase_check;

ALTER TABLE public.active_setups
  ADD CONSTRAINT active_setups_phase_check
  CHECK (phase IN ('PRE_ENTRY', 'CONFIRMED', 'CANCELLED'));
