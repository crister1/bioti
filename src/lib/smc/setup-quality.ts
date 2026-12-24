import type { ConfluenceModule, POIStatus } from "./types";

export type SetupQualityGrade = "A_PLUS" | "A" | "B" | "C" | "BLOCKED";
export type SetupQualityStatus = "READY" | "FORMING" | "BLOCKED";

export interface SetupQuality {
  grade: SetupQualityGrade;
  status: SetupQualityStatus;
  score: number;
  passedModules: number;
  totalModules: number;
  coreValid: boolean;
  poiValid: boolean;
  ltfConfirmed: boolean;
  confluenceQualified: boolean;
  reasons: string[];
}

/**
 * Evidence-based setup classification. Grades describe rule completeness, not
 * estimated win probability. Existing confluence points and execution threshold
 * remain the source of numeric qualification.
 */
export function classifySetupQuality(input: {
  modules: ConfluenceModule[];
  poiStatus: POIStatus;
  ltfTrigger: "CHOCH" | "ENGULFING" | "NONE";
  setupState?: string;
  score: number;
  threshold: number;
  /** The complete strategy gate, including independent corroboration requirements. */
  confluenceQualified?: boolean;
}): SetupQuality {
  const core = input.modules.find((module) => module.key === "CORE_SMC");
  const coreValid = Boolean(core?.passed);
  const poiValid = input.poiStatus === "VALID_PROTECTED";
  const ltfConfirmed = input.ltfTrigger !== "NONE";
  const confluenceQualified = input.confluenceQualified ??
    (Number.isFinite(input.score) && input.score >= input.threshold);
  const passedModules = input.modules.filter((module) => module.passed).length;
  const totalModules = input.modules.length;
  const invalidated = input.setupState === "INVALIDATED";
  const blocked = !coreValid || !poiValid || invalidated;
  const reasons: string[] = [];

  if (!coreValid) reasons.push("Core SMC validation has not passed.");
  if (!poiValid) reasons.push("The selected POI is not valid and protected.");
  if (invalidated) reasons.push("The setup lifecycle is invalidated.");
  if (!ltfConfirmed) reasons.push("LTF CHoCH or engulfing confirmation is still missing.");
  if (!confluenceQualified) reasons.push(`Confluence is below the existing ${input.threshold}-point qualification threshold.`);
  for (const module of input.modules) {
    if (!module.passed && module.key !== "CORE_SMC") reasons.push(`${module.label} is not confirmed.`);
  }

  let grade: SetupQualityGrade;
  if (blocked) grade = "BLOCKED";
  else if (totalModules > 0 && passedModules === totalModules && confluenceQualified && ltfConfirmed) grade = "A_PLUS";
  else if (passedModules >= 4 && confluenceQualified && ltfConfirmed) grade = "A";
  else if (confluenceQualified && ltfConfirmed) grade = "B";
  else grade = "C";

  const status: SetupQualityStatus = blocked
    ? "BLOCKED"
    : confluenceQualified && ltfConfirmed ? "READY" : "FORMING";

  return {
    grade,
    status,
    score: Number.isFinite(input.score) ? input.score : 0,
    passedModules,
    totalModules,
    coreValid,
    poiValid,
    ltfConfirmed,
    confluenceQualified,
    reasons,
  };
}
