import { allowedImage } from "@/lib/predictions/image";
import { answer, limit, Refusal } from "@/server/guard";

export const dynamic = "force-dynamic";

/**
 * Serves a prediction event picture from Polymarket's or Kalshi's storage, so the browser never contacts them.
 * Only the hosts in IMAGE_HOSTS, only raster image types, at most MAX_BYTES. A picture under a given URL does not
 * change, so browsers and the CDN keep it for a week.
 */

const MAX_BYTES = 4 * 1024 * 1024;
const TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);
const CACHE = "public, max-age=604800, s-maxage=604800, immutable";

export const GET = (req: Request) =>
  answer(async () => {
    limit(req, "predictions-image", 600);
    const url = allowedImage(new URL(req.url).searchParams.get("u") ?? "");
    if (!url) throw new Refusal("Not available here.", 404);

    // No redirects: a redirect could point outside the allowed hosts.
    const res = await fetch(url, { headers: { accept: "image/*" }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!res.ok || !res.body) throw new Refusal("Image not available.", res.status === 404 || res.status === 403 ? 404 : 502);
    const type = res.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ?? "";
    if (!TYPES.has(type)) throw new Refusal("Not an image.", 415);
    if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) throw new Refusal("Image too large.", 413);

    // Read with a cap as well, in case the length header is missing or wrong.
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        throw new Refusal("Image too large.", 413);
      }
      parts.push(value);
    }
    const body = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
      body.set(p, at);
      at += p.byteLength;
    }
    return new Response(body, { headers: { "content-type": type, "content-length": String(size), "cache-control": CACHE } });
  });
