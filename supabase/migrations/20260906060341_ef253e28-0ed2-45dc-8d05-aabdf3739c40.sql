ALTER TABLE public.user_settings ADD COLUMN IF NOT EXISTS auto_favorites boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.scan_state (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  cursor integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.scan_state TO authenticated;
GRANT ALL ON public.scan_state TO service_role;
ALTER TABLE public.scan_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Own scan state" ON public.scan_state FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
