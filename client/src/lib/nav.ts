import { Bot, Briefcase, FileCog, LayoutDashboard, Layers, Orbit, Send, Settings, type LucideIcon } from "lucide-react";
import { useCallback } from "react";
import { useSearchParams } from "react-router";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  blurb: string;
}

export const NAV: NavItem[] = [
  { to: "/", label: "Cockpit", icon: LayoutDashboard, blurb: "Pipeline at a glance" },
  { to: "/triage", label: "Triage", icon: Layers, blurb: "Approve or skip scored matches" },
  { to: "/jobs", label: "Jobs", icon: Briefcase, blurb: "Search every posting" },
  { to: "/applications", label: "Applications", icon: Send, blurb: "Sent CVs, caps and to-dos" },
  { to: "/constellation", label: "Constellation", icon: Orbit, blurb: "Companies × role families graph" },
  { to: "/copilot", label: "Copilot", icon: Bot, blurb: "Ask Claude about your pipeline" },
  { to: "/config", label: "Config", icon: FileCog, blurb: "Edit config/*.yaml: profile, roles, exclusions, answers" },
  { to: "/settings", label: "Settings", icon: Settings, blurb: "Connection, Claude key, thresholds" },
];

/** The job drawer is URL state (?job=123) so any view can open it and the back button closes it. */
export function useJobDrawer() {
  const [params, setParams] = useSearchParams();
  const raw = params.get("job");
  const openId = raw && /^\d+$/.test(raw) ? Number(raw) : null;
  const open = useCallback(
    (id: number) =>
      setParams((p) => {
        const n = new URLSearchParams(p);
        n.set("job", String(id));
        return n;
      }),
    [setParams],
  );
  const close = useCallback(
    () =>
      setParams((p) => {
        const n = new URLSearchParams(p);
        n.delete("job");
        return n;
      }),
    [setParams],
  );
  return { openId, open, close };
}
