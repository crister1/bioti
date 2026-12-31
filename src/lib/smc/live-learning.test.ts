import { describe, expect, it } from "vitest";
import type { Candle } from "./types";
import { assessAdaptiveShadow, buildRegimePerformance, classifyLiveRegime } from "./live-learning";

function bars(closes: number[]): Candle[] {
  return closes.map((close,i)=>({ts:i+1,open:close,high:close+1,low:close-1,close,volume:100}));
}

describe("live learning intelligence", () => {
  it("classifies a directional sequence as bullish trend", () => {
    const candles = bars(Array.from({length:40},(_,i)=>100+i*2));
    expect(classifyLiveRegime(candles).regime).toBe("TREND_BULLISH");
  });

  it("keeps adaptive suggestions neutral below 30 resolved outcomes", () => {
    const rows = Array.from({length:29},(_,i)=>({regime_at_entry:"RANGING",outcome:i<25?"WIN":"LOSS"}));
    const assessment = assessAdaptiveShadow("RANGING",rows);
    expect(assessment.suggestedScoreAdjustment).toBe(0);
    expect(assessment.applied).toBe(false);
  });

  it("reports performance separately for each entry regime", () => {
    const report = buildRegimePerformance([
      {regime_at_entry:"RANGING",outcome:"WIN",r_multiple:2},
      {regime_at_entry:"RANGING",outcome:"LOSS",r_multiple:-1},
      {regime_at_entry:"TREND_BULLISH",outcome:"WIN",r_multiple:3},
    ]);
    expect(report.find(x=>x.regime==="RANGING")?.winRate).toBe(0.5);
    expect(report.find(x=>x.regime==="TREND_BULLISH")?.averageR).toBe(3);
  });
});
