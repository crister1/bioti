# P0 institutional recovery

## What broke
A remote API push truncated `institutional-engine-v2.ts` / replaced analysis with a placeholder on `main`. Smaller files (`institutional-risk.ts`, `atr.ts`, `AGENTS.md`, removal of `.env`) landed correctly.

## P0 corrections (intended)
1. **Entry** at OB mean-threshold `(high+low)/2`, not LTF confirmation close.
2. **Stop buffer** = `max(3bps × |wick|, ATR × multiple)` with multiples crypto 1.8 / commodity 1.0 / FX 0.5.
3. **M5 matrices** enforce London/NY UTC killzones.
4. **No invented LONG** when HTF `trend === 0` (ranging).
5. **`.env`** removed from the repo.

## Restore on a local checkout
```bash
bash scripts/restore-p0-institutional.sh
git add src/lib/smc/institutional-engine-v2.ts src/lib/smc/institutional-analysis-v2.ts
git commit -m "fix(smc): P0 institutional entry/stop/killzone/direction corrections"
git push origin HEAD
```

Or copy the already-patched sources from the project artifacts folder if you have them:
- `artifacts/p0-patch/institutional-engine-v2.ts`
- `artifacts/p0-patch/institutional-analysis-v2.ts`

Base commit for recovery: `165ec401c1`.
