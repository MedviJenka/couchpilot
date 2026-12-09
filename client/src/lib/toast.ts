import { useSyncExternalStore } from "react";

export type ToastTone = "info" | "good" | "warning" | "critical" | "live";

export interface Toast {
  id: number;
  title: string;
  body?: string;
  tone: ToastTone;
  action?: { label: string; run: () => void };
  ttl: number;
}

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function toast(t: Omit<Toast, "id" | "ttl" | "tone"> & { tone?: ToastTone; ttl?: number }): number {
  const id = nextId++;
  const item: Toast = { tone: "info", ttl: 4500, ...t, id };
  toasts = [...toasts.slice(-4), item];
  emit();
  if (item.ttl > 0) window.setTimeout(() => dismiss(id), item.ttl);
  return id;
}

export function dismiss(id: number): void {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

export function useToasts(): Toast[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => toasts,
  );
}
