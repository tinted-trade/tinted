"use client";

import { useEffect, useState } from "react";
import { useInView } from "@/components/landing/useInView";

/**
 * Class names for a diagram that draws itself in once: "is-wait" until it first
 * comes on screen, then "is-on" for good. "is-paused" while it is off screen again,
 * so looping motion (the dots on the fee bands) only runs while it can be seen.
 */
export function useReveal<T extends Element>(threshold = 0.2) {
  const { ref, inView, known } = useInView<T>(threshold);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (inView) setSeen(true);
  }, [inView]);
  const cls = !known ? "" : !seen && !inView ? " is-wait" : ` is-on${inView ? "" : " is-paused"}`;
  return { ref, cls };
}
