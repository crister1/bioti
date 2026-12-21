import { describe, expect, it } from "vitest";
import { classifySetupQuality } from "./setup-quality";
import type { ConfluenceModule } from "./types";

const modules: ConfluenceModule[] = [
  { key: "CORE_SMC", label: "Core SMC", points: 35, max: 35, passed: true, detail: "" },
  { key: "SUPPLY_DEMAND", label: "Supply demand", points: 20, max: 20, passed: true, detail: "" },
  { key: "CRT", label: "CRT", points: 15, max: 15, passed: true, detail: "" },
  { key: "BREAKOUT_RETEST", label: "Breakout retest", points: 15, max: 15, passed: true, detail: "" },
  { key: "HORIZONTAL_SR", label: "Horizontal S&R", points: 15, max: 15, passed: true, detail: "" },
];

const base = {
  modules,
  poiStatus: "VALID_PROTECTED" as const,
  ltfTrigger: "SCOB" as const,
  setupState: "TRACKING",
  score: 100,
  threshold: 70,
};

describe("classifySetupQuality", () => {
  it("classifies complete evidence as A+ and READY", () => {
    const result = classifySetupQuality(base);
    expect(result.grade).toBe("A_PLUS");
    expect(result.status).toBe("READY");
    expect(result.passedModules).toBe(5);
  });

  it("does not award A+ before LTF confirmation", () => {
    const result = classifySetupQuality({ ...base, ltfTrigger: "NONE" });
    expect(result.grade).toBe("C");
    expect(result.status).toBe("FORMING");
  });

  it("classifies qualified confirmed setups with fewer corroborating modules as B", () => {
    const partial = modules.map((m, i) => ({ ...m, passed: i < 3, points: i < 3 ? m.max : 0 }));
    const result = classifySetupQuality({ ...base, modules: partial, score: 70 });
    expect(result.grade).toBe("B");
    expect(result.status).toBe("READY");
  });

  it("keeps a valid but unconfirmed setup FORMING", () => {
    const result = classifySetupQuality({ ...base, ltfTrigger: "NONE", score: 55 });
    expect(result.grade).toBe("C");
    expect(result.status).toBe("FORMING");
    expect(result.reasons).toContain("LTF CHoCH or SCOB confirmation is still missing.");
  });

  it("blocks invalid POIs regardless of score", () => {
    const result = classifySetupQuality({ ...base, poiStatus: "INVALID_INDUCEMENT" });
    expect(result.grade).toBe("BLOCKED");
    expect(result.status).toBe("BLOCKED");
  });

  it("blocks failed core validation and invalidated lifecycle", () => {
    const failedCore = modules.map((m) => m.key === "CORE_SMC" ? { ...m, passed: false, points: 0 } : m);
    expect(classifySetupQuality({ ...base, modules: failedCore }).grade).toBe("BLOCKED");
    expect(classifySetupQuality({ ...base, setupState: "INVALIDATED" }).grade).toBe("BLOCKED");
  });

});
