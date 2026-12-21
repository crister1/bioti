-- Persist one-time live consumption of institutional order blocks.
-- Identity includes the OB origin and geometry; a genuinely new OB gets a new key.
ALTER TABLE public.active_setups
  ADD COLUMN IF NOT EXISTS poi_key text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS public.consumed_order_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  poi_key text NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, poi_key)
);

CREATE INDEX IF NOT EXISTS consumed_order_blocks_user_consumed_idx
  ON public.consumed_order_blocks (user_id, consumed_at DESC);

GRANT SELECT, INSERT ON public.consumed_order_blocks TO authenticated;
GRANT ALL ON public.consumed_order_blocks TO service_role;
ALTER TABLE public.consumed_order_blocks ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users read their consumed order blocks"
  ON public.consumed_order_blocks FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "Users consume their own order blocks"
  ON public.consumed_order_blocks FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);
