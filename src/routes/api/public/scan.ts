import { createFileRoute } from '@tanstack/react-router'
/**
 * DECOMMISSIONED — Zero-Cost Client Scanning.
 *
 * The per-minute database job and its key table have been removed: Active Execution now runs
 * 100% client-side in src/lib/scanner/scan-runner.ts (module-level, survives navigation and
 * refresh) streaming candles straight from the data providers. This route is kept only so old
 * scheduled callers get a clean 200 instead of a 404; it performs no work and costs nothing.
 */
export const Route = createFileRoute("/api/public/scan")({
  server: {
    handlers: {
      POST: async () => Response.json({ ok: true, decommissioned: true }),
      GET: async () => Response.json({ ok: true, decommissioned: true }),
    },
  },
});
