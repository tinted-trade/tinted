"use client";

import { useEffect, useRef, useState } from "react";

const reduced = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * A number that rolls to its new value instead of jumping, and warms to the up or down colour for a moment
 * when it changes. `format` turns the in-between values into text, so the figure keeps its shape while it moves.
 */
export function Roll({
  value,
  format,
  className = "",
  flash = true,
  ms = 520,
  render,
}: {
  value: number | null | undefined;
  format: (v: number | null) => string;
  /** Optional richer rendering of the rolling value; `format` still decides when it counts as a change. */
  render?: (v: number | null) => React.ReactNode;
  className?: string;
  flash?: boolean;
  ms?: number;
}) {
  const target = value != null && Number.isFinite(value) ? value : null;
  const [shown, setShown] = useState<number | null>(target);
  const [dir, setDir] = useState<"up" | "down" | null>(null);
  const from = useRef<number | null>(target);
  const raf = useRef(0);
  const tick = useRef(0);

  useEffect(() => {
    const start = from.current;
    if (target == null || start == null || reduced() || start === target) {
      from.current = target;
      setShown(target);
      return;
    }
    if (flash && format(start) !== format(target)) {
      setDir(target > start ? "up" : "down");
      tick.current++;
    }
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      const v = start + (target - start) * e;
      from.current = v;
      setShown(v);
      if (k < 1) raf.current = requestAnimationFrame(step);
      else from.current = target;
    };
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
    // format is a fresh function each render; the value alone drives the roll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, ms, flash]);

  return (
    <span key={tick.current} className={`num ${dir ? `flash-${dir}` : ""} ${className}`}>
      {render ? render(shown) : format(shown)}
    </span>
  );
}
