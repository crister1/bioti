import { CircleCheck, CircleX, ShieldAlert } from "lucide-react";
import type { InstitutionalAudit as Audit } from "@/lib/smc";
import { formatPrice } from "@/lib/format-price";

const MODEL_LABEL: Record<Audit["ltfModel"], string> = {
  NONE: "Awaiting LTF model",
  CHOCH: "CHoCH",
  CHOCH_FVG: "CHoCH + FVG",
  SCOB: "SCOB",
  UNICORN: "Unicorn (Breaker + FVG)",
  IFVG: "Inversion FVG",
};

export function InstitutionalAudit({ audit }: { audit?: Audit }) {
  if (!audit) return null;
  if (!audit.applied) {
    return (
      <div className="mx-3 mb-3 rounded-2xl border border-border bg-card p-4 text-[11px] text-muted-foreground">
        Diagram audit idle — {audit.skippedReason}.
      </div>
    );
  }
  const r = audit.dealingRange;
  return (
    <div className={`mx-3 mb-3 rounded-2xl border p-4 ${audit.blocked ? "border-bear/40 bg-bear/5" : "border-border bg-card"}`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <ShieldAlert className="h-4 w-4 text-primary" /> Institutional audit
        </div>
        <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[10px]">{MODEL_LABEL[audit.ltfModel]}</span>
      </div>
      {audit.blocked ? <p className="mt-2 text-[11px] text-bear">Hard diagram rule failed — Core SMC demoted, trade not triggered.</p> : null}
      {audit.rescuedBy ? <p className="mt-2 text-[11px] text-bull">LTF confirmation supplied by the {audit.rescuedBy} model.</p> : null}
      {r ? (
        <p className="mt-2 text-[10px] tabular-nums text-muted-foreground">
          Range {formatPrice(r.low)} → {formatPrice(r.high)} · EQ {formatPrice(r.equilibrium)} · {r.anchor === "PROTECTED_SWING" ? "protected" : "fallback"}
          {audit.entryDepth != null ? ` · entry ${(audit.entryDepth * 100).toFixed(0)}%` : ""}
        </p>
      ) : null}
      <ul className="mt-3 space-y-1.5">
        {audit.checks.map((c) => (
          <li key={c.key} className="flex items-start justify-between gap-2 rounded-xl border border-border/60 bg-surface/60 px-3 py-2">
            <div className="flex items-start gap-2">
              {c.passed ? <CircleCheck className="mt-0.5 h-4 w-4 text-bull" /> : <CircleX className={`mt-0.5 h-4 w-4 ${c.hard ? "text-bear" : "text-muted-foreground"}`} />}
              <div>
                <div className="text-[12px] font-medium">{c.label}</div>
                <div className="text-[10px] text-muted-foreground">Diagram {c.diagrams.join(", ")}{c.hard ? " · hard" : " · advisory"}</div>
              </div>
            </div>
            <span className="max-w-[55%] text-right text-[10px] text-muted-foreground">{c.detail}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
