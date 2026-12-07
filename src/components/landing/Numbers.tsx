"use client";

import { useEffect, useRef, useState } from "react";

const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A price whose digits roll to the next value, like a split-flap without the
 * flap. Each digit is a strip of 0 to 9 that slides on the spring curve; other
 * characters (comma, dot) stay put. Tabular figures keep every column the same
 * width, so nothing beside it moves.
 */
export function Roll({ text, className = "" }: { text: string; className?: string }) {
  return (
    <span className={`roll ${className}`}>
      <span className="sr-only">{text}</span>
      {text.split("").map((ch, i) =>
        /\d/.test(ch) ? (
          <span key={`${text.length}-${i}`} className="roll-col" aria-hidden="true">
            <span className="roll-strip" style={{ transform: `translateY(${-Number(ch) * 10}%)` }}>
              {"0123456789".split("").map((d) => (
                <span key={d}>{d}</span>
              ))}
            </span>
          </span>
        ) : (
          <span key={`${text.length}-${i}`} aria-hidden="true">
            {ch}
          </span>
        ),
      )}
    </span>
  );
}

/**
 * A number that counts to its new value like a ledger settling: quick at the
 * start, slow at the end. Interruptible: a new target starts from wherever the
 * count is now.
 */
export function Tick({ value, decimals = 2, duration = 700, className = "" }: { value: number; decimals?: number; duration?: number; className?: string }) {
  const [shown, setShown] = useState(value);
  const shownRef = useRef(value);
  const raf = useRef(0);

  useEffect(() => {
    cancelAnimationFrame(raf.current);
    const from = shownRef.current;
    if (from === value || reduced()) {
      shownRef.current = value;
      setShown(value);
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const e = 1 - Math.pow(1 - t, 4);
      const v = from + (value - from) * e;
      shownRef.current = v;
      setShown(v);
      if (t < 1) raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [value, duration]);

  return (
    <span className={`tnum ${className}`}>
      {shown.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}
    </span>
  );
}
