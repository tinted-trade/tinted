"use client";

import { useEffect } from "react";
import { AssetIcon } from "./AssetIcon";

/**
 * Small building blocks for the terminal. One surface, hairline rules, caps labels,
 * tabular numbers. Colours come from src/styles/tokens.css through Tailwind.
 */

export function Caps({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <span className={`caps ${className}`}>{children}</span>;
}

/** Text tabs on a hairline; the active one is underlined. */
export function Tabs<T extends string>({
  value,
  options,
  onChange,
  className = "",
}: {
  value: T;
  options: { value: T; label: React.ReactNode }[];
  onChange: (v: T) => void;
  className?: string;
}) {
  return (
    <div className={`flex items-stretch gap-4 ${className}`} role="tablist">
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(o.value)}
            className={`-mb-px flex items-center justify-center whitespace-nowrap border-b text-[11.5px] transition-colors max-md:min-h-11 max-md:min-w-11 max-md:text-[12.5px] ${
              active ? "border-text text-text" : "border-transparent text-muted hover:text-text"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Two to five options in a hairline box. */
export function Seg<T extends string>({
  value,
  options,
  onChange,
  className = "",
  size = "sm",
}: {
  value: T;
  options: { value: T; label: React.ReactNode; tone?: "up" | "down" }[];
  onChange: (v: T) => void;
  className?: string;
  size?: "sm" | "lg";
}) {
  return (
    <div className={`grid auto-cols-fr grid-flow-col rounded-sm border border-line ${className}`}>
      {options.map((o, i) => {
        const active = o.value === value;
        const tone =
          active && o.tone === "up"
            ? "text-up shadow-[inset_0_-2px_0_var(--nd-up)]"
            : active && o.tone === "down"
              ? "text-down shadow-[inset_0_-2px_0_var(--nd-down)]"
              : active
                ? "bg-panel2 text-text"
                : "text-muted hover:text-text";
        return (
          <button
            key={o.value}
            onClick={() => onChange(o.value)}
            aria-pressed={active}
            className={`${i ? "border-l border-line" : ""} ${size === "lg" ? "h-10 text-[13px]" : "h-7 text-[11.5px]"} px-2 max-md:min-h-11 font-medium whitespace-nowrap transition-colors ${tone}`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** A number input written on a rule, the way you fill in a paper slip. */
export function Field({
  label,
  suffix,
  value,
  onChange,
  placeholder,
  right,
  disabled,
  big,
}: {
  label: React.ReactNode;
  suffix?: React.ReactNode;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  right?: React.ReactNode;
  disabled?: boolean;
  big?: boolean;
}) {
  return (
    <label className="block">
      <div className="flex items-baseline justify-between gap-2">
        <Caps>{label}</Caps>
        {right && <span className="text-[11px] text-muted">{right}</span>}
      </div>
      <div className="mt-0.5 flex items-center border-b border-line-strong transition-colors focus-within:border-text">
        <input
          inputMode="decimal"
          className={`num w-full min-w-0 bg-transparent outline-none placeholder:text-smoke ${big ? "h-10 text-[22px] max-md:h-11" : "h-8 text-[14px] max-md:h-11"}`}
          value={value}
          placeholder={placeholder ?? "0.00"}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.replace(/[^0-9.]/g, ""))}
        />
        {suffix && <span className="ml-2 shrink-0 text-[11.5px] text-muted">{suffix}</span>}
      </div>
    </label>
  );
}

/** Key and value on one line. With `leader`, a dotted rule joins them, like a receipt. */
export function Row({
  k,
  v,
  tone,
  leader,
}: {
  k: React.ReactNode;
  v: React.ReactNode;
  tone?: "up" | "down" | "muted" | "warn" | "accent";
  leader?: boolean;
}) {
  const c =
    tone === "up"
      ? "text-up"
      : tone === "down"
        ? "text-down"
        : tone === "muted"
          ? "text-muted"
          : tone === "warn"
            ? "text-warn"
            : tone === "accent"
              ? "text-accent"
              : "text-text";
  return (
    <div className="flex items-baseline py-[3px] text-[11.5px]">
      <span className="shrink-0 text-muted">{k}</span>
      {leader ? <span className="mx-2 min-w-4 flex-1 translate-y-[-3px] border-b border-dotted border-line-strong" /> : <span className="flex-1" />}
      <span className={`num shrink-0 text-right ${c}`}>{v}</span>
    </div>
  );
}

export function Btn({
  children,
  onClick,
  tone = "default",
  disabled,
  busy,
  className = "",
  title,
  size = "md",
}: {
  children: React.ReactNode;
  onClick?: () => void;
  tone?: "default" | "paper" | "up" | "down" | "accent" | "ghost";
  disabled?: boolean;
  busy?: boolean;
  className?: string;
  title?: string;
  size?: "sm" | "md" | "lg";
}) {
  const tones = {
    default: "border border-line-strong text-text hover:border-muted",
    paper: "bg-text text-bg hover:bg-[#f6f3ed]",
    up: "bg-up text-bg hover:brightness-110",
    down: "bg-down text-bg hover:brightness-110",
    accent: "bg-accent text-accent-ink hover:brightness-110",
    ghost: "text-muted hover:text-text",
  } as const;
  // On phones every button is at least 44 px tall, so it is easy to hit with a thumb.
  const sizes = { sm: "h-7 px-2.5 text-[11.5px] max-md:min-h-11", md: "h-8 px-3 text-[12px] max-md:min-h-11", lg: "h-10 px-4 text-[13px] max-md:min-h-11" } as const;
  return (
    <button
      title={title}
      onClick={onClick}
      disabled={disabled || busy}
      className={`flex items-center justify-center gap-2 whitespace-nowrap rounded-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-35 ${sizes[size]} ${tones[tone]} ${className}`}
    >
      {busy && <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />}
      {children}
    </button>
  );
}

/** Kept for older callers: the local market icon by symbol (see AssetIcon). `uri` is ignored. */
export function TokenLogo({ symbol, size = 18 }: { uri?: string | null; symbol: string; size?: number }) {
  return <AssetIcon symbol={symbol} size={size} />;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full min-h-16 items-center justify-center px-6 text-center text-[12px] leading-relaxed text-faint">{children}</div>;
}

/** A small sheet that floats over the terminal, anchored by its caller. */
export function Sheet({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`slip-in absolute z-40 border border-line-strong bg-panel shadow-[0_24px_48px_-16px_rgb(0_0_0/0.75)] ${className}`}>{children}</div>;
}

/** Closes a sheet when the user clicks outside `ref` or presses Escape. */
export function useDismiss(ref: React.RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [ref, open, close]);
}

/** A numbered list of steps that the terminal runs on its own, with the live one marked. */
export function Progress({ steps }: { steps: { label: string; status: string; detail?: string; error?: string }[] }) {
  return (
    <ol className="space-y-1.5">
      {steps.map((s, i) => (
        <li key={i} className="text-[11.5px]">
          <div className="flex items-baseline gap-2.5">
            <span className="num w-3 shrink-0 text-faint">{i + 1}</span>
            <span
              className={
                s.status === "error" ? "text-down" : s.status === "done" ? "text-muted" : s.status === "active" ? "text-text" : "text-faint"
              }
            >
              {s.label}
            </span>
            <span className="ml-auto shrink-0 text-[10.5px]">
              {s.status === "done" && <span className="text-up">Done</span>}
              {s.status === "active" && <span className="text-accent">Now</span>}
              {s.status === "error" && <span className="text-down">Stopped</span>}
            </span>
          </div>
          {s.status === "active" && s.detail && <div className="ml-[22px] mt-0.5 text-[10.5px] text-faint">{s.detail}</div>}
          {s.error && <div className="ml-[22px] mt-0.5 text-[11px] leading-snug text-down/90">{s.error}</div>}
        </li>
      ))}
    </ol>
  );
}

/** An on or off switch drawn as a small box. */
export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-4 w-7 shrink-0 rounded-xs border transition-colors ${on ? "border-text bg-text" : "border-line-strong"}`}
    >
      <span className={`absolute top-[2px] h-2.5 w-2.5 rounded-[1px] transition-all ${on ? "left-[13px] bg-bg" : "left-[2px] bg-muted"}`} />
    </button>
  );
}
