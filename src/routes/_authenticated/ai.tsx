import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";
import { Bot } from "lucide-react";

export const Route = createFileRoute("/_authenticated/ai")({
  head: () => ({
    meta: [
      { title: "AI Interpreter — BIÓTI" },
      { name: "description", content: "SMC Newbie Interpreter — beginner-friendly explanations of live setups." },
      { property: "og:title", content: "AI Interpreter — BIÓTI" },
      { property: "og:description", content: "Streaming AI agent grounded in the BIÓTI engine, with whale / small-fish analogies." },
    ],
  }),
  component: AIPage,
});

function AIPage() {
  return (
    <AppShell title="Interpreter" subtitle="SMC Newbie Interpreter">
      <div className="mx-3 rounded-2xl border border-border bg-card p-6 text-center">
        <div className="mx-auto h-14 w-14 rounded-full bg-primary/10 flex items-center justify-center mb-3">
          <Bot className="h-6 w-6 text-primary" />
        </div>
        <div className="font-semibold">Interpreter — Phase 3</div>
        <p className="text-xs text-muted-foreground mt-1">
          Streaming interpreter grounded in the BIÓTI engine with whale / small-fish analogies, TAKE / SKIP / WAIT verdicts and cached deterministic outputs per symbol lands next release.
        </p>
      </div>
    </AppShell>
  );
}