"use client";

import { useState } from "react";
import { ASSET_ICONS } from "@/lib/asset-icons";
import { imageSrc } from "@/lib/predictions/image";

/**
 * The round mark for a market, served from public/assets/markets (see SOURCES.md there and
 * scripts/asset-icons.mjs). The box is sized before the image loads, so nothing shifts, and a
 * hairline ring keeps dark marks readable on the dark surface. Anything without a local icon,
 * or an image that fails, falls back to a quiet monogram.
 *
 *   <AssetIcon symbol="SOL" size={16} />
 *   <AssetIcon symbol={ev.title} src={ev.imageUrl} square size={28} />   // remote image, e.g. a Jupiter event
 *
 * Remote images load through this site (see lib/predictions/image.ts), never straight from their host.
 */
export function AssetIcon({
  symbol,
  size = 18,
  src,
  square,
  className = "",
}: {
  symbol: string;
  size?: number;
  /** Use this image instead of the local market icon. */
  src?: string | null;
  /** Rounded square instead of a disc, for event pictures. */
  square?: boolean;
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const url = src ? imageSrc(src) : ASSET_ICONS.has(symbol) ? `/assets/markets/${encodeURIComponent(symbol)}.webp` : null;
  const show = url && failed !== url;
  const shape = square ? "rounded-xs" : "rounded-full";
  const letters = monogram(symbol);

  return (
    <span
      aria-hidden
      className={`relative inline-flex shrink-0 select-none items-center justify-center overflow-hidden bg-panel2 align-middle ${shape} ${className}`}
      style={{ width: size, height: size }}
    >
      {show ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={url}
          alt={src ? symbol : ""}
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailed(url)}
          className={`h-full w-full object-cover ${square ? "grayscale-[25%]" : ""}`}
        />
      ) : (
        <span className="font-medium leading-none text-muted" style={{ fontSize: Math.max(7, Math.round(size * (letters.length > 1 ? 0.38 : 0.46))) }}>
          {letters}
        </span>
      )}
      <span className={`pointer-events-none absolute inset-0 ${shape} shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--t-text)_12%,transparent)]`} />
    </span>
  );
}

/** "kBONK" gives "B", "GBPUSD" gives "GB", "Bitcoin above 100k" gives "B". */
function monogram(s: string): string {
  const t = s.replace(/^k(?=[A-Z])/, "").trim();
  if (/^[A-Z0-9]{2,}$/.test(t)) return t.slice(0, t.length > 3 ? 2 : 1);
  return (t[0] ?? "?").toUpperCase();
}
