import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";
import { Download, User, LogOut } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/profile")({
  head: () => ({
    meta: [
      { title: "Profile — BIÓTI" },
      { name: "description", content: "Your BIÓTI trader profile, engine mode and trade journal." },
      { property: "og:title", content: "Profile — BIÓTI" },
      { property: "og:description", content: "Trader profile, engine mode and exportable trade journal." },
    ],
  }),
  component: ProfilePage,
});

function ProfilePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState<string | null>(null);

  useEffect(() => {
    void supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? null));
  }, []);

  const signOut = async () => {
    await queryClient.cancelQueries();
    queryClient.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  };

  const exportCSV = () => {
    const csv = "id,symbol,direction,entry,sl,tp1,tp2,mode,status,r_multiple,created_at\n";
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "bioti-trade-journal.csv";
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <AppShell title="Profile">
      <div className="mx-3 rounded-2xl border border-border bg-card px-4 py-3 flex items-center gap-3">
        <div className="h-10 w-10 rounded-full bg-surface-2 flex items-center justify-center">
          <User className="h-5 w-5 text-muted-foreground" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-semibold">{email ?? "BIÓTI Trader"}</div>
          <div className="text-[11px] text-muted-foreground">Strict mode · 6/6 rules</div>
        </div>
      </div>

      {email ? (
        <button
          onClick={() => void signOut()}
          className="mx-3 mt-3 w-[calc(100%-1.5rem)] rounded-2xl border border-border bg-card px-4 py-3 flex items-center justify-center gap-2 text-sm font-medium"
        >
          <LogOut className="h-4 w-4" /> Sign out
        </button>
      ) : (
        <button
          onClick={() => navigate({ to: "/auth" })}
          className="mx-3 mt-3 w-[calc(100%-1.5rem)] rounded-2xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground"
        >
          Sign in
        </button>
      )}

      <div className="mx-3 mt-3 rounded-2xl border border-border bg-card p-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-semibold">Trade Journal</div>
            <div className="text-[11px] text-muted-foreground">No trades logged yet. Saved plans and executed setups will appear here.</div>
          </div>
          <button onClick={exportCSV} className="flex items-center gap-1.5 text-primary text-[12px] font-medium">
            <Download className="h-4 w-4" /> Export CSV
          </button>
        </div>
      </div>
    </AppShell>
  );
}