"use client";

import { useEffect } from "react";

/**
 * A sheet that rises from the bottom of a phone screen over a dimmed page.
 * Tap outside, the close button or Esc to dismiss. The body scrolls inside the sheet.
 */
export function MobileSheet({
  title,
  onClose,
  children,
}: {
  title: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", key);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end bg-bg/70"
      role="dialog"
      aria-modal="true"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="slip-in flex max-h-[88dvh] flex-col rounded-t-md border-t border-line-strong bg-panel pb-[env(safe-area-inset-bottom)]">
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line pl-4">
          <div className="flex min-w-0 items-center gap-2 text-[13px] font-medium">{title}</div>
          <button onClick={onClose} className="flex h-12 w-12 items-center justify-center text-muted transition-colors hover:text-text" aria-label="Close">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
              <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
      </div>
    </div>
  );
}

/** The bar pinned to the bottom of a phone screen, above the home indicator. */
export function BottomBar({ children }: { children: React.ReactNode }) {
  return (
    <div className="shrink-0 border-t border-line bg-bg px-3 pb-[calc(8px+env(safe-area-inset-bottom))] pt-2">
      <div className="flex gap-2">{children}</div>
    </div>
  );
}
