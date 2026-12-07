"use client";

import { AssetIcon } from "../AssetIcon";

export { AssetIcon };

/** A prediction event's own picture: the shared icon, square-cornered, with the monogram when it fails. */
export function EventImage({ src, title, size = 22 }: { src: string | null | undefined; title: string; size?: number }) {
  return <AssetIcon symbol={title} src={src ?? null} square size={size} />;
}
