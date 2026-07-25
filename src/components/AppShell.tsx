import type { ReactNode } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { Menu, LineChart, BarChart3, Activity, Bot, Briefcase, User } from "lucide-react";

const NAV = [
  { to: "/", label: "Market", icon: BarChart3 },
  { to: "/chart", label: "Chart", icon: LineChart },
  { to: "/analysis", label: "Analysis", icon: Activity },
  { to: "/ai", label: "AI", icon: Bot },
  { to: "/trade", label: "Trade", icon: Briefcase },
  { to: "/profile", label: "Profile", icon: User },
] as const;

export function AppShell({ title, subtitle, children, headerRight }: { title: string; subtitle?: string; children: ReactNode; headerRight?: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <header className="sticky top-0 z-40 bg-background/95 backdrop-blur border-b border-border">
        <div className="px-4 pt-3 pb-2 flex items-center justify-between">
          <div className="flex items-center gap-3 text-[10px] tracking-[0.3em] text-muted-foreground uppercase">
            <Menu className="h-4 w-4" />
            <span>BIÓTI</span>
          </div>
          <div>{headerRight}</div>
        </div>
        <div className="px-4 pb-3">
          <h1 className="text-3xl font-bold tracking-tight leading-none">{title}</h1>
          {subtitle ? <p className="mt-1 text-xs text-muted-foreground">{subtitle}</p> : null}
        </div>
      </header>

      <main className="flex-1 pb-24">{children}</main>

      <nav className="fixed bottom-0 inset-x-0 z-50 border-t border-border bg-background/95 backdrop-blur">
        <div className="mx-auto max-w-lg grid grid-cols-6">
          {NAV.map((item) => {
            const active = pathname === item.to;
            const Icon = item.icon;
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`flex flex-col items-center justify-center gap-1 py-2 text-[10px] transition-colors ${active ? "text-primary" : "text-muted-foreground hover:text-foreground"}`}
              >
                <Icon className="h-5 w-5" strokeWidth={active ? 2.4 : 1.8} />
                <span className={active ? "font-semibold" : ""}>{item.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}