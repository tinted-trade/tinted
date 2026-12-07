"use client";

import { useEffect, useRef, useState } from "react";
import { usePalette } from "@/lib/ui-store";
import { Kbd } from "./Palette";

/**
 * The slim row under the top bar: a search button that opens the palette, then a quiet
 * horizontal list. When the list is wider than the window it scrolls, and the edges fade
 * out with a mask so a cut item never looks broken.
 */
export function StripShell({ label, children }: { label: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const [mac, setMac] = useState(true);

  useEffect(() => {
    setMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent));
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () =>
      setEdges({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const c of Array.from(el.children)) ro.observe(c);
    el.addEventListener("scroll", measure, { passive: true });
    // A mouse wheel moves the strip sideways.
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", measure);
      el.removeEventListener("wheel", wheel);
    };
  }, []);

  const fade = 40;
  const mask = `linear-gradient(to right, ${edges.left ? "transparent" : "#000"} 0, #000 ${edges.left ? fade : 0}px, #000 calc(100% - ${
    edges.right ? fade : 0
  }px), ${edges.right ? "transparent" : "#000"} 100%)`;

  return (
    <div className="flex h-[45px] shrink-0 items-stretch border-b border-line bg-bg md:h-10">
      <button
        onClick={() => usePalette.getState().setOpen(true)}
        className="group flex min-w-11 shrink-0 items-center gap-2.5 border-r border-line pl-4 pr-3.5 transition-colors hover:bg-panel"
        title={`Search ${label.toLowerCase()} (${mac ? "Cmd" : "Ctrl"}+K or /)`}
      >
        <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden className="text-muted group-hover:text-text">
          <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        <span className="text-[12.5px] font-medium">{label}</span>
        <span className="hidden items-center gap-0.5 md:flex">
          <Kbd>{mac ? "⌘" : "Ctrl"}</Kbd>
          <Kbd>K</Kbd>
        </span>
      </button>
      <div
        ref={ref}
        className="no-scrollbar flex min-w-0 flex-1 items-stretch overflow-x-auto"
        style={{ maskImage: mask, WebkitMaskImage: mask }}
      >
        {children}
      </div>
    </div>
  );
}
