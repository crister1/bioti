CREATE TABLE public.scan_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cache_key text NOT NULL UNIQUE,
  symbol text NOT NULL,
  matrix text NOT NULL,
  mode text NOT NULL,
  found boolean NOT NULL DEFAULT false,
  payload jsonb,
  scanned_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON public.scan_cache TO authenticated;
GRANT ALL ON public.scan_cache TO service_role;

ALTER TABLE public.scan_cache ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Shared scan cache readable by signed-in users"
  ON public.scan_cache FOR SELECT TO authenticated USING (true);

CREATE POLICY "Signed-in users can write shared scan cache"
  ON public.scan_cache FOR INSERT TO authenticated WITH CHECK (true);

CREATE POLICY "Signed-in users can refresh shared scan cache"
  ON public.scan_cache FOR UPDATE TO authenticated USING (true) WITH CHECK (true);

CREATE INDEX scan_cache_scanned_at_idx ON public.scan_cache (scanned_at DESC);

CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END; $$ LANGUAGE plpgsql SET search_path = public;

CREATE TRIGGER update_scan_cache_updated_at BEFORE UPDATE ON public.scan_cache
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();