-- Record which pending setup won a concurrent POI claim.
-- This lets another browser distinguish the same setup being confirmed from a duplicate setup.
ALTER TABLE public.consumed_order_blocks
  ADD COLUMN IF NOT EXISTS active_setup_id uuid;
