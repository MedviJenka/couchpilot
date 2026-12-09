import { useSyncExternalStore } from "react";

/** Per-viewer preferences, kept in this browser only. Every storage access is guarded: private windows throw. */
export type ThemePref = "system" | "dark" | "light";
export type Effort = "low" | "medium" | "high";

export interface Prefs {
  theme: ThemePref;
  displayName: string;
  /** Show the built-in demo data even when a live store is configured. (The store itself comes from .env, not from here.) */
  demo: boolean;
  claudeModel: string;
  claudeEffort: Effort;
  /** Claude key in localStorage (survives restarts) instead of sessionStorage (gone when the tab closes). */
  rememberKey: boolean;
  /** Mirrors scoring.digest_min / strong_min and auto_apply.min_fit in config/profile.yaml. */
  digestMin: number;
  strongMin: number;
  autoMin: number;
}

export const DEFAULT_PREFS: Prefs = {
  theme: "system",
  displayName: "",
  demo: false,
  claudeModel: "claude-opus-5-5",
  claudeEffort: "medium",
  rememberKey: false,
  digestMin: 60,
  strongMin: 80,
  autoMin: 85,
};

const PREFS_KEY = "couchpilot.prefs.v1";
const CLAUDE_KEY = "couchpilot.claude-key";

function safeGet(store: () => Storage, key: string): string | null {
  try {
    return store().getItem(key);
  } catch {
    return null;
  }
}
function safeSet(store: () => Storage, key: string, value: string | null): void {
  try {
    if (value === null) store().removeItem(key);
    else store().setItem(key, value);
  } catch {
    /* storage blocked: the value lives for this page load only */
  }
}
const local = () => window.localStorage;
const session = () => window.sessionStorage;

let current: Prefs = load();
const listeners = new Set<() => void>();

function load(): Prefs {
  const raw = safeGet(local, PREFS_KEY);
  if (!raw) return { ...DEFAULT_PREFS };
  try {
    return { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<Prefs>) };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function readPrefs(): Prefs {
  return current;
}

export function setPrefs(patch: Partial<Prefs>): void {
  current = { ...current, ...patch };
  safeSet(local, PREFS_KEY, JSON.stringify(current));
  if ("theme" in patch) applyTheme(current.theme);
  if ("rememberKey" in patch) moveClaudeKey(current.rememberKey);
  listeners.forEach((l) => l());
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}

// ---- theme -----------------------------------------------------------------------------------------------------------
const media = typeof window !== "undefined" ? window.matchMedia?.("(prefers-color-scheme: dark)") : undefined;

export function resolvedTheme(pref: ThemePref): "dark" | "light" {
  if (pref === "system") return media && !media.matches ? "light" : "dark"; // dark-first when the OS says nothing
  return pref;
}

export function applyTheme(pref: ThemePref): void {
  const theme = resolvedTheme(pref);
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#0b0d12" : "#f5f6f8");
}

media?.addEventListener?.("change", () => {
  if (current.theme === "system") {
    applyTheme("system");
    listeners.forEach((l) => l());
  }
});

// ---- Claude key (bring your own) -------------------------------------------------------------------------------------
// The key never leaves this browser except in requests to api.anthropic.com. It is not part of the prefs blob.
let keyVersion = 0;
const keyListeners = new Set<() => void>();

export function getClaudeKey(): string {
  return safeGet(session, CLAUDE_KEY) ?? safeGet(local, CLAUDE_KEY) ?? "";
}

export function setClaudeKey(key: string): void {
  const value = key.trim() || null;
  safeSet(session, CLAUDE_KEY, null);
  safeSet(local, CLAUDE_KEY, null);
  if (value) safeSet(current.rememberKey ? local : session, CLAUDE_KEY, value);
  keyVersion++;
  keyListeners.forEach((l) => l());
}

function moveClaudeKey(remember: boolean): void {
  const key = getClaudeKey();
  if (!key) return;
  safeSet(session, CLAUDE_KEY, null);
  safeSet(local, CLAUDE_KEY, null);
  safeSet(remember ? local : session, CLAUDE_KEY, key);
}

export function useClaudeKey(): string {
  useSyncExternalStore(
    (cb) => {
      keyListeners.add(cb);
      return () => keyListeners.delete(cb);
    },
    () => keyVersion,
  );
  return getClaudeKey();
}

export function maskKey(key: string): string {
  if (!key) return "";
  return key.length <= 14 ? "••••" : `${key.slice(0, 10)}…${key.slice(-4)}`;
}
