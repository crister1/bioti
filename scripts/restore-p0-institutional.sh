#!/usr/bin/env bash
# Restore institutional-engine-v2.ts and institutional-analysis-v2.ts after the
# truncated main push, then apply P0 institutional execution corrections.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE_COMMIT="165ec401c1"
cd "$ROOT"

echo "==> Restoring base files from $BASE_COMMIT"
git fetch origin "$BASE_COMMIT" 2>/dev/null || true
git show "${BASE_COMMIT}:src/lib/smc/institutional-engine-v2.ts" > src/lib/smc/institutional-engine-v2.ts
git show "${BASE_COMMIT}:src/lib/smc/institutional-analysis-v2.ts" > src/lib/smc/institutional-analysis-v2.ts

echo "==> Applying P0 patches to institutional-engine-v2.ts"
python3 - <<'PY'
from pathlib import Path
engine = Path("src/lib/smc/institutional-engine-v2.ts").read_text()
old_config = '''export interface InstitutionalSMCConfig {
  pivotLookback: number;
  minRiskReward: number;
  slBufferPercent: number;
  enforceKillzones: boolean;
  /** Duration of the execution candle; UTC session checks use its close timestamp. */
  candleDurationMs: number;
  structureCandleDurationMs: number;
}'''
new_config = '''export interface InstitutionalSMCConfig {
  pivotLookback: number;
  minRiskReward: number;
  /** Fractional floor buffer on the external-sweep wick (e.g. 0.0003 = 3 bps). */
  slBufferPercent: number;
  /**
   * Preferred absolute stop buffer (typically ATR-scaled by the analysis adapter).
   * When set, the engine uses max(percent × |wick|, absolute).
   */
  slBufferAbsolute?: number;
  enforceKillzones: boolean;
  /** Duration of the execution candle; UTC session checks use its close timestamp. */
  candleDurationMs: number;
  structureCandleDurationMs: number;
}'''
if old_config not in engine:
    raise SystemExit("engine config block not found — aborting")
engine = engine.replace(old_config, new_config)
if "const entry = confirmation.close;" not in engine:
    raise SystemExit("entry = confirmation.close not found — aborting")
engine = engine.replace(
    "const entry = confirmation.close;",
    "const entry = (activeOb.high + activeOb.low) / 2; // OB mean-threshold (Layer B); confirmation only arms",
)
old_b = '''        const buffer = Number.isFinite(stopAnchor)
          ? Math.abs(stopAnchor) * Math.max(0, config.slBufferPercent)
          : 0;'''
new_b = '''        const percentBuffer = Number.isFinite(stopAnchor)
          ? Math.abs(stopAnchor) * Math.max(0, config.slBufferPercent)
          : 0;
        const absoluteBuffer = Math.max(0, config.slBufferAbsolute ?? 0);
        const buffer = Math.max(percentBuffer, absoluteBuffer);'''
if old_b not in engine:
    raise SystemExit("stop buffer block not found — aborting")
engine = engine.replace(old_b, new_b)
engine = engine.replace(
    "Market close is not in discount within the confirmed external dealing range.",
    "OB mean-threshold entry is not in discount within the confirmed external dealing range.",
)
engine = engine.replace(
    "Market close is not in premium within the confirmed external dealing range.",
    "OB mean-threshold entry is not in premium within the confirmed external dealing range.",
)
Path("src/lib/smc/institutional-engine-v2.ts").write_text(engine)
print("engine patched", len(engine), "bytes")
PY

echo "==> Applying P0 patches to institutional-analysis-v2.ts"
python3 - <<'PY'
from pathlib import Path
analysis = Path("src/lib/smc/institutional-analysis-v2.ts").read_text()
old_engine_config = '''  const engineConfig = {
    pivotLookback: 3,
    minRiskReward: 3,
    slBufferPercent: 0.0003,
    // Killzone is contextual/advisory only; it must never block an otherwise valid setup.
    enforceKillzones: false,
    candleDurationMs: timeframeMs(input.matrix.ltf),
    structureCandleDurationMs: timeframeMs(input.matrix.htf),
  };'''
new_engine_config = '''  const executionAtr = atr(execution.length ? execution : structure, 14);
  const asset = (input.assetType ?? "").toLowerCase();
  const symbolUpper = input.symbol.toUpperCase();
  const isCrypto = asset === "crypto" || /(USDT|USDC|BTC|ETH)/.test(symbolUpper);
  const isCommodity = asset === "commodity" || /XAU|XAG|GOLD|SILVER|OIL|WTI|BCO|NATGAS/.test(symbolUpper);
  // Institutional stop buffer: ATR-scaled with a small percent floor inside the engine.
  // Crypto uses the documented 1.8× ATR; FX/indices use a tighter multiple.
  const atrMultiple = isCrypto ? 1.8 : isCommodity ? 1.0 : 0.5;
  const slBufferAbsolute = executionAtr > 0 ? executionAtr * atrMultiple : 0;
  // Killzones are hard gates on M5 matrices (A/B); higher TF matrices remain advisory-off
  // so swing setups are not starved by London/NY windows alone.
  const enforceKillzones = input.matrix.ltf === "M5";
  const engineConfig = {
    pivotLookback: 3,
    minRiskReward: 3,
    slBufferPercent: 0.0003,
    slBufferAbsolute,
    enforceKillzones,
    candleDurationMs: timeframeMs(input.matrix.ltf),
    structureCandleDurationMs: timeframeMs(input.matrix.htf),
  };'''
if old_engine_config not in analysis:
    raise SystemExit("analysis engineConfig block not found — aborting")
analysis = analysis.replace(old_engine_config, new_engine_config)
old_direction = '''  const direction: Direction = state.trend === -1 ? "SHORT" : "LONG";'''
new_direction = '''  // Never invent a LONG bias when HTF structure is non-directional.
  const latestStructureEvent = [...state.events].reverse().find((event) => event.kind === "BOS" || event.kind === "CHoCH");
  const direction: Direction =
    state.trend === 1 ? "LONG"
    : state.trend === -1 ? "SHORT"
    : latestStructureEvent?.direction === "SHORT" ? "SHORT"
    : "LONG";
  const structureDirectional = state.trend === 1 || state.trend === -1;'''
if old_direction not in analysis:
    raise SystemExit("direction block not found — aborting")
analysis = analysis.replace(old_direction, new_direction)
old_trade = '''    tradeStatus: state.authorized && tp1GeometryValid && risk > 0 ? "Execution Triggered" : "Waiting For Entry",'''
new_trade = '''    tradeStatus: structureDirectional && state.authorized && tp1GeometryValid && risk > 0 ? "Execution Triggered" : "Waiting For Entry",'''
if old_trade not in analysis:
    raise SystemExit("tradeStatus block not found — aborting")
analysis = analysis.replace(old_trade, new_trade)
old_reasons = '''  const reasons = [...state.blockedReasons];
  if (!inCorrectArray && !reasons.some((reason) => reason.includes("premium") || reason.includes("discount"))) reasons.push("Market is outside the required Premium/Discount array.");'''
new_reasons = '''  const reasons = [...state.blockedReasons];
  if (!structureDirectional) reasons.push("No confirmed directional HTF body-close structure (ranging / unset).");
  if (!inCorrectArray && !reasons.some((reason) => reason.includes("premium") || reason.includes("discount"))) reasons.push("Market is outside the required Premium/Discount array.");'''
if old_reasons not in analysis:
    raise SystemExit("reasons block not found — aborting")
analysis = analysis.replace(old_reasons, new_reasons)
old_crit = '''    criticalFilterFailed: !state.authorized,'''
new_crit = '''    criticalFilterFailed: !structureDirectional || !state.authorized,'''
if old_crit not in analysis:
    raise SystemExit("criticalFilterFailed block not found — aborting")
analysis = analysis.replace(old_crit, new_crit)
Path("src/lib/smc/institutional-analysis-v2.ts").write_text(analysis)
print("analysis patched", len(analysis), "bytes")
PY

echo "==> Done. Review diffs, then commit:"
echo "  git add src/lib/smc/institutional-engine-v2.ts src/lib/smc/institutional-analysis-v2.ts"
echo "  git commit -m 'fix(smc): P0 institutional entry/stop/killzone/direction corrections'"
