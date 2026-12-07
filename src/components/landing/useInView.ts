"use client";

import { useEffect, useRef, useState } from "react";

/**
 * True while the element is on screen. Animations on the landing only run while
 * they can be seen, and start from their first frame each time they come back.
 */
export function useInView<T extends Element>(threshold = 0.35) {
  const ref = useRef<T | null>(null);
  const [inView, setInView] = useState(false);
  /** True once the observer has reported at least once. */
  const [known, setKnown] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      setKnown(true);
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        setInView(entry.isIntersecting);
        setKnown(true);
      },
      { threshold },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [threshold]);

  return { ref, inView, known };
}
