import type { ChecklistRule, ConfluenceModule } from "@/lib/smc";

interface SetupChecklistProps {
  rules: ChecklistRule[];
  modules: ConfluenceModule[];
}

export function SetupChecklist({ rules, modules }: SetupChecklistProps) {
  const advisoryModules = modules.filter((module) => module.key !== "CORE_SMC");
  return (
    <section className="mx-3 mb-3 rounded-2xl border border-border bg-card px-4 py-4">
      <h2 className="mb-4 text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
        Setup Checklist
      </h2>
      <ul className="space-y-3">
        {rules.map((rule) => (
          <ChecklistItem key={rule.key} passed={rule.passed} label={rule.label} detail={rule.detail} />
        ))}
        {advisoryModules.map((module) => (
          <ChecklistItem
            key={module.key}
            passed={module.passed}
            label={module.label}
            detail={module.detail}
          />
        ))}
      </ul>
    </section>
  );
}

function ChecklistItem({ passed, label, detail }: { passed: boolean; label: string; detail: string }) {
  return (
    <li className="flex items-start gap-3">
      <span
        aria-label={passed ? "Passed" : "Not passed"}
        className={`mt-[7px] h-2.5 w-2.5 shrink-0 rounded-full ${passed ? "bg-emerald-400" : "bg-rose-500"}`}
      />
      <div className="min-w-0 flex-1">
        <div className={`text-[15px] leading-5 ${passed ? "text-foreground" : "text-muted-foreground"}`}>
          {label}
        </div>
        <div className="mt-0.5 text-[12px] leading-[1.45] text-muted-foreground">
          {detail}
        </div>
      </div>
    </li>
  );
}
