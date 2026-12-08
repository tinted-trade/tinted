/**
 * Prediction event pictures come from Polymarket's and Kalshi's storage. Loading them there from the browser would
 * hand the user's IP to those hosts, so pages load them through this site's /api/predictions/image instead.
 * Only these hosts are fetched; any other remote picture is not shown.
 */
export const IMAGE_HOSTS: ReadonlySet<string> = new Set(["polymarket-upload.s3.us-east-2.amazonaws.com", "assets.kalshi.com"]);

/** The remote URL if it is an https picture on an allowed host, else null. */
export function allowedImage(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.port || url.username || url.password || !IMAGE_HOSTS.has(url.hostname)) return null;
    url.hash = "";
    return url;
  } catch {
    return null;
  }
}

/** Where a page should load an event picture from: the relay for allowed remote pictures, as-is for this site's own files. */
export function imageSrc(src: string): string | null {
  if (src.startsWith("/") && !src.startsWith("//")) return src;
  const url = allowedImage(src);
  return url ? `/api/predictions/image?u=${encodeURIComponent(url.href)}` : null;
}
