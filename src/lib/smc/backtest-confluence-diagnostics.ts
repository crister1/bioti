import { CONFLUENCE_THRESHOLD } from "./confluence";

export interface ConfluenceModuleInput {
  key: string;
  label: string;
  points: number;
  max: number;
  passed: boolean;
}
export interface ChecklistInput {
  key: string;
  label: string;
  passed: boolean;
  detail?: string;
}
export interface ConfluenceDiagnostics {
  evaluations: number;
  scoreSum: number;
  scoreMax: number;
  scoreBuckets: Record<string, number>;
  modules: Record<string, { label: string; max: number; passed: number; failed: number; pointsAwarded: number }>;
  checklistFailures: Record<string, { label: string; failed: number }>;
  checklistFailureDetails: Record<string, { label: string; detail: string; failed: number }>;
  /** Engine authorization blockers, counted independently for every successful analysis evaluation. */
  coreBlockReasons: Record<string, { reason: string; failed: number }>;
  coreSMCPassed: number;
  coreSMCPassedBelowThreshold: number;
  coreSMCPassedNoSupplementalModules: number;
}
const BUCKETS = ["0-39", "40-49", "50-59", "60-69", "70-79", "80-89", "90-100"] as const;
export function createConfluenceDiagnostics(): ConfluenceDiagnostics {
  return {
    evaluations: 0, scoreSum: 0, scoreMax: 0,
    scoreBuckets: Object.fromEntries(BUCKETS.map((key) => [key, 0])),
    modules: {}, checklistFailures: {}, checklistFailureDetails: {}, coreBlockReasons: {},
    coreSMCPassed: 0, coreSMCPassedBelowThreshold: 0, coreSMCPassedNoSupplementalModules: 0,
  };
}
export function recordConfluenceEvaluation(
  diagnostics: ConfluenceDiagnostics,
  score: number,
  modules: ConfluenceModuleInput[],
  checklist: ChecklistInput[],
  threshold = CONFLUENCE_THRESHOLD,
  blockedReasons: string[] = [],
): void {
  diagnostics.evaluations++;
  const safeScore = Number.isFinite(score) ? score : 0;
  diagnostics.scoreSum += safeScore;
  diagnostics.scoreMax = Math.max(diagnostics.scoreMax, safeScore);
  const bucket = safeScore < 40 ? "0-39" : safeScore < 50 ? "40-49" : safeScore < 60 ? "50-59" : safeScore < 70 ? "60-69" : safeScore < 80 ? "70-79" : safeScore < 90 ? "80-89" : "90-100";
  diagnostics.scoreBuckets[bucket]++;
  for (const module of modules) {
    const stat = diagnostics.modules[module.key] ?? { label: module.label, max: module.max, passed: 0, failed: 0, pointsAwarded: 0 };
    stat.label = module.label;
    stat.max = module.max;
    if (module.passed) stat.passed++;
    else stat.failed++;
    stat.pointsAwarded += Number.isFinite(module.points) ? module.points : 0;
    diagnostics.modules[module.key] = stat;
  }
  for (const rawReason of blockedReasons) {
    const reason = rawReason.trim();
    if (!reason) continue;
    const stat = diagnostics.coreBlockReasons[reason] ?? { reason, failed: 0 };
    stat.failed++;
    diagnostics.coreBlockReasons[reason] = stat;
  }
  for (const rule of checklist) {
    if (rule.passed) continue;
    const stat = diagnostics.checklistFailures[rule.key] ?? { label: rule.label, failed: 0 };
    stat.label = rule.label;
    stat.failed++;
    diagnostics.checklistFailures[rule.key] = stat;
    const detail = rule.detail?.trim();
    if (detail) {
      const detailKey = `${rule.key}::${detail}`;
      const detailStat = diagnostics.checklistFailureDetails[detailKey] ?? { label: rule.label, detail, failed: 0 };
      detailStat.failed++;
      diagnostics.checklistFailureDetails[detailKey] = detailStat;
    }
  }
  const core = modules.find((module) => module.key === "CORE_SMC");
  const supplemental = modules.filter((module) => module.key !== "CORE_SMC");
  if (core?.passed) {
    diagnostics.coreSMCPassed++;
    if (safeScore < threshold) diagnostics.coreSMCPassedBelowThreshold++;
    if (supplemental.length > 0 && supplemental.every((module) => !module.passed)) {
      diagnostics.coreSMCPassedNoSupplementalModules++;
    }
  }
}

/** True only for below-threshold evaluations whose Core SMC anchor passed. */
export function isCoreSMCShadowCandidate(
  score: number,
  modules: ConfluenceModuleInput[],
  threshold = 70,
): boolean {
  return Number.isFinite(score) &&
    score < threshold &&
    modules.some((module) => module.key === "CORE_SMC" && module.passed);
}
