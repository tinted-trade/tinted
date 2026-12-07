"use client";

import { explorerTx } from "@/lib/format";
import { useToasts } from "@/lib/toasts";

export function Toasts() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="pointer-events-none fixed bottom-10 right-4 z-50 flex w-80 flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`slip-in pointer-events-auto rounded-sm border border-line-strong bg-panel px-3 py-2.5 shadow-[0_24px_48px_-16px_rgb(0_0_0/0.75)] ${
            t.kind === "error" ? "shadow-[inset_2px_0_0_var(--nd-down)]" : t.kind === "ok" ? "shadow-[inset_2px_0_0_var(--nd-up)]" : ""
          }`}
        >
          <div className="flex items-start gap-2">
            <span
              className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                t.kind === "error" ? "bg-down" : t.kind === "ok" ? "bg-up" : "bg-accent"
              }`}
            />
            <div className="min-w-0 flex-1">
              <div className="text-[12px] font-medium">{t.title}</div>
              {t.body && <div className="mt-0.5 break-words text-[11px] text-muted">{t.body}</div>}
              {t.signature && (
                <a href={explorerTx(t.signature)} target="_blank" rel="noreferrer" className="mt-1 inline-block text-[11px] text-muted underline decoration-line-strong underline-offset-2 hover:text-text">
                  View transaction
                </a>
              )}
            </div>
            <button onClick={() => dismiss(t.id)} className="text-[11px] text-faint hover:text-text">
              Close
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
