"use client";

/**
 * Development only: look at another wallet's positions, read only, to build and check the portfolio against
 * real accounts. `/trade/portfolio?viewAs=<address>` reads Phoenix and Jupiter for that address;
 * `&viewPredictions=<address>` reads Jupiter for a second one. `?viewAs=off` ends it. Nothing can sign while it
 * is on. In a production build `readDevView` is `() => null` and the rest is dropped.
 */
import { useState } from "react";

export interface DevView {
  perps: string;
  predictions: string;
}

const KEY = "tinted.dev.viewAs";
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function devRead(): DevView | null {
  if (typeof window === "undefined") return null;
  const q = new URLSearchParams(window.location.search);
  const a = q.get("viewAs");
  if (a === "off") sessionStorage.removeItem(KEY);
  else if (a && ADDRESS.test(a)) {
    const p = q.get("viewPredictions");
    sessionStorage.setItem(KEY, JSON.stringify({ perps: a, predictions: p && ADDRESS.test(p) ? p : a }));
  }
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as DevView | null;
    return v && ADDRESS.test(v.perps) && ADDRESS.test(v.predictions) ? v : null;
  } catch {
    return null;
  }
}

export const readDevView: () => DevView | null = process.env.NODE_ENV === "development" ? devRead : () => null;

/** The dev view for this page load, or null (always null in production). */
export function useDevView(): DevView | null {
  const [v] = useState(readDevView);
  return v;
}

/** Whose prediction positions to read for `address`. */
export function predictionsOwner(address: string | null): string | null {
  const v = readDevView();
  return v && address === v.perps ? v.predictions : address;
}
