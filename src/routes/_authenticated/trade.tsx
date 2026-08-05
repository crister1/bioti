import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";

export const Route = createFileRoute("/_authenticated/trade")({
  head: () => ({
    meta: [
      { title: "Trade — BIÓTI" },
      { name: "description", content: "Broker execution hub — coming soon." },
      { property: "og:title", content: "Trade — BIÓTI" },
      { property: "og:description", content: "Broker execution hub — coming soon." },
    ],
  }),
  component: TradePage,
});

function TradePage() {
  return (
    <AppShell title="Trade" subtitle="Coming soon">
      <div className="mx-3 rounded-2xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
        Broker execution hub is under construction.
      </div>
    </AppShell>
  );
}