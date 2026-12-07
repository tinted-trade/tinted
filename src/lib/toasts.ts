"use client";

import { create } from "zustand";
import { uiText } from "./copy";

export interface Toast {
  id: number;
  kind: "info" | "ok" | "error";
  title: string;
  body?: string;
  signature?: string;
}

interface ToastStore {
  toasts: Toast[];
  push(t: Omit<Toast, "id">): number;
  update(id: number, t: Partial<Toast>): void;
  dismiss(id: number): void;
}

let seq = 1;

export const useToasts = create<ToastStore>((set, get) => ({
  toasts: [],
  push: (t) => {
    const id = seq++;
    set({ toasts: [...get().toasts, { ...t, id }].slice(-5) });
    if (t.kind !== "info") setTimeout(() => get().dismiss(id), t.kind === "error" ? 12_000 : 8_000);
    return id;
  },
  update: (id, t) => {
    set({ toasts: get().toasts.map((x) => (x.id === id ? { ...x, ...t } : x)) });
    if (t.kind && t.kind !== "info") setTimeout(() => get().dismiss(id), t.kind === "error" ? 12_000 : 8_000);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((x) => x.id !== id) }),
}));

export const toast = (t: Omit<Toast, "id">) => useToasts.getState().push(t);

/** Runs an action with a pending toast that turns into success or error. */
export async function withToast<T>(
  title: string,
  run: () => Promise<T>,
  opts: { done?: string; signatureOf?: (r: T) => string | undefined } = {},
): Promise<T | undefined> {
  const id = toast({ kind: "info", title, body: "Waiting for signature" });
  try {
    const r = await run();
    useToasts.getState().update(id, {
      kind: "ok",
      title: opts.done ?? title,
      body: undefined,
      signature: opts.signatureOf?.(r) ?? (typeof r === "string" ? r : undefined),
    });
    return r;
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e);
    useToasts.getState().update(id, { kind: "error", body: cleanError(msg) });
    return undefined;
  }
}

export function cleanError(msg: string): string {
  const json = msg.match(/\{"error":"([^"]+)"\}/);
  if (json) return uiText(json[1]);
  if (/User rejected|rejected the request/i.test(msg)) return "Cancelled in wallet.";
  return uiText(msg.split("\n").filter(Boolean).pop()?.slice(0, 220) ?? msg);
}
