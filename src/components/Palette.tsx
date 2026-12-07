"use client";

import { useEffect, useRef } from "react";

/** One keyboard key, drawn as a small box. */
export function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="num inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-xs border border-line-strong px-1 text-[10px] leading-none text-muted">
      {children}
    </kbd>
  );
}

/** Filter chips under the search field. */
export function Chips<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: React.ReactNode }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4 md:mx-0 md:flex-wrap md:overflow-visible md:px-0">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          aria-pressed={o.value === value}
          className={`h-6 shrink-0 rounded-xs border px-2 text-[11.5px] transition-colors max-md:min-h-11 max-md:px-3 max-md:text-[12.5px] ${
            o.value === value ? "border-line-strong bg-panel2 text-text" : "border-line text-muted hover:text-text"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A centred search palette over a dimmed terminal. Arrows move, Enter picks, Esc closes.
 * The caller renders rows and marks the active one; rows carry data-row={index}.
 */
export function PaletteShell({
  query,
  onQuery,
  placeholder,
  count,
  active,
  onActive,
  onEnter,
  onClose,
  filters,
  header,
  footer,
  children,
}: {
  query: string;
  onQuery: (v: string) => void;
  placeholder: string;
  count: number;
  active: number;
  onActive: (i: number) => void;
  onEnter: (i: number) => void;
  onClose: () => void;
  filters?: React.ReactNode;
  header?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    input.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  useEffect(() => {
    list.current?.querySelector(`[data-row="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      onActive(count ? (active + 1) % count : 0);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      onActive(count ? (active - 1 + count) % count : 0);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (count) onEnter(active);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-center bg-bg/75 px-2 pt-2 md:px-4 md:pt-[9vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="slip-in flex h-fit max-h-[calc(100dvh-16px)] w-full md:max-h-[78vh] max-w-[760px] flex-col overflow-hidden rounded-md border border-line-strong bg-panel"
        onKeyDown={onKey}
      >
        <div className="flex items-center gap-3 border-b border-line px-4">
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden className="shrink-0 text-faint">
            <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            ref={input}
            value={query}
            onChange={(e) => {
              onQuery(e.target.value);
              onActive(0);
            }}
            placeholder={placeholder}
            className="h-12 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
            spellCheck={false}
            autoComplete="off"
          />
          <button onClick={onClose} className="flex min-h-11 min-w-11 shrink-0 items-center justify-end md:min-h-0 md:min-w-0" title="Close">
            <Kbd>Esc</Kbd>
          </button>
        </div>
        {filters && <div className="border-b border-line px-4 py-2.5">{filters}</div>}
        {header}
        <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
          {children}
        </div>
        <div className="hidden items-center gap-4 border-t border-line px-4 py-2 text-[11px] text-faint md:flex">
          <span className="flex items-center gap-1.5">
            <Kbd>&uarr;</Kbd>
            <Kbd>&darr;</Kbd> move
          </span>
          <span className="flex items-center gap-1.5">
            <Kbd>&crarr;</Kbd> open
          </span>
          <span className="ml-auto">{footer}</span>
        </div>
      </div>
    </div>
  );
}
