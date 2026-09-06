-- lovable-cron-fallback-reviewed: 1440 runs/day; live intraday SMC setups must be validated and invalidated within a minute while users are offline, so a per-minute scan is the required cadence.
CREATE TABLE IF NOT EXISTS public.scan_cron_key (
  id integer PRIMARY KEY DEFAULT 1,
  key text NOT NULL
);
GRANT ALL ON public.scan_cron_key TO service_role;
ALTER TABLE public.scan_cron_key ENABLE ROW LEVEL SECURITY;
INSERT INTO public.scan_cron_key (id, key) VALUES (1, 'c081ab0b8a5c9c5eab8d14537fe954f0d02af411')
ON CONFLICT (id) DO UPDATE SET key = EXCLUDED.key;

SELECT cron.unschedule('bioti-active-execution-scan') WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'bioti-active-execution-scan'
);

SELECT cron.schedule(
  'bioti-active-execution-scan',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := 'https://project--2e7d1551-93a2-4618-849a-19c802f1543c.lovable.app/api/public/scan',
    headers := '{"Content-Type": "application/json", "x-scan-key": "c081ab0b8a5c9c5eab8d14537fe954f0d02af411"}'::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
  $$
);
