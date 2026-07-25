import type { RRProfile } from "./types";

export function calculateRR(params: { entry: number; direction: "LONG" | "SHORT"; crtActive: boolean; brActive: boolean; crtWickExtreme?: number; structuralSwing?: number; tick?: number; }): RRProfile {
  const tick = params.tick ?? 0.01;
  const { entry, direction } = params;
  let stopLoss: number; let rrTarget: number; let profile: RRProfile["profile"];
  if (params.crtActive && params.crtWickExtreme != null) {
    profile = "A_VELOCITY";
    stopLoss = direction === "LONG" ? params.crtWickExtreme - tick : params.crtWickExtreme + tick;
    rrTarget = 5;
  } else if (params.brActive && params.structuralSwing != null) {
    profile = "B_STRUCTURAL";
    stopLoss = direction === "LONG" ? params.structuralSwing - tick : params.structuralSwing + tick;
    rrTarget = 3;
  } else {
    profile = "NONE";
    stopLoss = direction === "LONG" ? entry * 0.99 : entry * 1.01;
    rrTarget = 2;
  }
  const risk = Math.abs(entry - stopLoss);
  const tp2 = direction === "LONG" ? entry + risk * rrTarget : entry - risk * rrTarget;
  const tp1 = direction === "LONG" ? entry + (tp2 - entry) * 0.6 : entry - (entry - tp2) * 0.6;
  return { profile, entry, stopLoss, tp1, tp2, rr: rrTarget };
}