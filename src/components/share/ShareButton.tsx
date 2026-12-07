"use client";

import { useState } from "react";
import type { ShareCard } from "@/lib/share";
import { ShareDialog } from "./ShareDialog";

/**
 * A small button that opens the share card for a position. `card` is read when it is clicked, so the card
 * holds the figures of that moment and does not move while the trader looks at it.
 */
export function ShareButton({ card, compact = false, className = "" }: { card: () => ShareCard | null; compact?: boolean; className?: string }) {
  const [open, setOpen] = useState<ShareCard | null>(null);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(card())}
        title="Share P&L card"
        aria-label="Share P&L card"
        className={`inline-flex shrink-0 items-center justify-center rounded-xs text-faint transition-colors hover:text-text ${compact ? "h-5 w-5" : "h-6 w-6 max-md:h-11 max-md:w-11"} ${className}`}
      >
        <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden>
          <path d="M7 9V1.5M4 4.5l3-3 3 3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M2.5 7.5v4.5h9V7.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && <ShareDialog card={open} onClose={() => setOpen(null)} />}
    </>
  );
}
