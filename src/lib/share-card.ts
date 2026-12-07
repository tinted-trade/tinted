"use client";

/**
 * Draws a share card (src/lib/share.ts) on a 1200 x 675 canvas, the size X shows in full. Everything is drawn
 * in the browser with the app's own font and colours, so it needs no server and no extra package.
 * Only same-origin pictures are drawn, so the canvas can always be exported.
 */
import { brand } from "@/brand";
import { fmtSignedUsd } from "@/lib/format";
import { fmtReturn } from "@/lib/pnl";
import { isUp, SIDE_LABEL, type ShareCard } from "@/lib/share";

export const CARD_W = 1200;
export const CARD_H = 675;

/** Colours from src/styles/tokens.css. */
const C = {
  bg: "#0b0b0a",
  panel2: "#191917",
  line: "#252421",
  lineStrong: "#383733",
  text: "#ebe8e2",
  muted: "#8f8b83",
  faint: "#5c5a54",
  accent: "#ee5b2b",
  up: "#3fcf8e",
  upSoft: "#10261b",
  down: "#f2506b",
  downSoft: "#2d1218",
};

const M = 72;
const RIGHT = CARD_W - M;
/** Text stays left of the mark. */
const TEXT_W = 760;

type Ctx = CanvasRenderingContext2D;

function family(): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue("--font-archivo").trim();
  return `${v || "Archivo"}, ui-sans-serif, system-ui, sans-serif`;
}

/** Sets font, width and tracking in one go. Width "semi-expanded" is the display width (wdth 112). */
function font(ctx: Ctx, weight: number, size: number, opts: { wide?: boolean; track?: number } = {}) {
  ctx.font = `${weight} ${size}px ${family()}`;
  if ("fontStretch" in ctx) ctx.fontStretch = opts.wide ? "semi-expanded" : "normal";
  if ("letterSpacing" in ctx) ctx.letterSpacing = `${((opts.track ?? 0) * size).toFixed(2)}px`;
}

async function fontsReady() {
  const f = family();
  await Promise.all(
    ["600 40px", "500 24px", "semi-expanded 600 132px", "semi-expanded 600 34px"].map((s) => document.fonts.load(`${s} ${f}`).catch(() => [])),
  );
  await document.fonts.ready;
}

function loadImage(src: string | null): Promise<HTMLImageElement | null> {
  if (!src || !src.startsWith("/")) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    const done = (v: HTMLImageElement | null) => {
      clearTimeout(timer);
      resolve(v);
    };
    const timer = setTimeout(() => done(null), 4000);
    img.decoding = "async";
    img.onload = () => done(img);
    img.onerror = () => done(null);
    img.src = src;
  });
}

/** Cuts text to `max` px with an ellipsis. */
function fit(ctx: Ctx, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

/** Up to `lines` lines within `max` px, the last one cut with an ellipsis. */
function wrap(ctx: Ctx, text: string, max: number, lines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < words.length; i++) {
    const next = cur ? `${cur} ${words[i]}` : words[i];
    if (ctx.measureText(next).width <= max || !cur) {
      cur = next;
      continue;
    }
    if (out.length === lines - 1) return [...out, fit(ctx, `${cur} ${words.slice(i).join(" ")}`, max)];
    out.push(cur);
    cur = words[i];
  }
  if (cur) out.push(out.length === lines - 1 ? fit(ctx, cur, max) : cur);
  return out;
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** The Film T of the wordmark, in Archivo's font units, then "inted" as live text. */
function wordmark(ctx: Ctx, x: number, baseline: number, size: number) {
  const u = size / 1000;
  ctx.fillStyle = C.text;
  ctx.fillRect(x + 26 * u, baseline - 687 * u, 708 * u, 128 * u);
  [
    [-516, 143, 0.6],
    [-330, 143, 0.36],
    [-144, 144, 0.2],
  ].forEach(([y, h, a]) => {
    ctx.globalAlpha = a;
    ctx.fillRect(x + 307 * u, baseline + y * u, 145 * u, h * u);
  });
  ctx.globalAlpha = 1;
  font(ctx, 600, size, { wide: true, track: -0.03 });
  ctx.textAlign = "left";
  ctx.fillText(brand.name.slice(1), x + (759 - 60) * u, baseline);
}

/** The mark on its 32 unit grid: a clear crossbar, the stem in three bands. */
function mark(ctx: Ctx, x: number, y: number, size: number) {
  const s = size / 32;
  ctx.fillStyle = C.accent;
  ctx.fillRect(x + 4 * s, y + 4 * s, 24 * s, 6 * s);
  [0.6, 0.36, 0.2].forEach((a, i) => {
    ctx.globalAlpha = a;
    ctx.fillRect(x + 12 * s, y + (12 + i * 6) * s, 8 * s, 4 * s);
  });
  ctx.globalAlpha = 1;
}

/** Film grain, the same quiet texture as the launch graphics. Seeded, so a card always looks the same. */
function grain(ctx: Ctx) {
  const tile = 256;
  const c = document.createElement("canvas");
  c.width = c.height = tile;
  const g = c.getContext("2d")!;
  const img = g.createImageData(tile, tile);
  let seed = 7;
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (seed * 16807) % 2147483647;
    const v = seed % 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 14;
  }
  g.putImageData(img, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = "overlay";
  ctx.fillStyle = ctx.createPattern(c, "repeat")!;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.restore();
}

/** Draws the card. `showUsd` false leaves the dollar figure off. */
export async function drawCard(card: ShareCard, showUsd: boolean, canvas = document.createElement("canvas")): Promise<HTMLCanvasElement> {
  const [, image] = await Promise.all([fontsReady(), loadImage(card.image)]);
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext("2d")!;
  const up = isUp(card);
  const tone = up ? C.up : C.down;
  ctx.textBaseline = "alphabetic";

  // Ground: ink, an ember glow behind the mark, a breath of the result's colour behind the figure.
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  const glow = ctx.createRadialGradient(1010, 300, 0, 1010, 300, 560);
  glow.addColorStop(0, "rgba(238, 91, 43, 0.2)");
  glow.addColorStop(1, "rgba(238, 91, 43, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  const lift = ctx.createRadialGradient(300, 440, 0, 300, 440, 520);
  lift.addColorStop(0, up ? "rgba(63, 207, 142, 0.07)" : "rgba(242, 80, 107, 0.07)");
  lift.addColorStop(1, "rgba(11, 11, 10, 0)");
  ctx.fillStyle = lift;
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  // Top: the wordmark and the site.
  wordmark(ctx, M, 100, 38);
  font(ctx, 500, 24);
  ctx.fillStyle = C.muted;
  ctx.textAlign = "right";
  ctx.fillText(brand.url.replace(/^https?:\/\//, ""), RIGHT, 100);
  ctx.textAlign = "left";

  // The mark, large, on the right.
  mark(ctx, 872, 168, 256);

  // Market: picture and name.
  let y = 178;
  const icon = 56;
  let tx = M;
  if (image) {
    ctx.save();
    if (card.kind === "perp") {
      ctx.beginPath();
      ctx.arc(M + icon / 2, y + icon / 2, icon / 2, 0, Math.PI * 2);
    } else roundRect(ctx, M, y, icon, icon, 4);
    ctx.clip();
    ctx.fillStyle = C.panel2;
    ctx.fillRect(M, y, icon, icon);
    const r = Math.max(icon / image.naturalWidth, icon / image.naturalHeight);
    const w = image.naturalWidth * r;
    const h = image.naturalHeight * r;
    ctx.drawImage(image, M + (icon - w) / 2, y + (icon - h) / 2, w, h);
    ctx.restore();
    tx = M + icon + 20;
  }
  ctx.fillStyle = C.text;
  if (card.kind === "perp") {
    font(ctx, 600, 46, { wide: true, track: -0.02 });
    ctx.fillText(fit(ctx, card.title, TEXT_W - (tx - M)), tx, y + 44);
    y += icon;
  } else {
    font(ctx, 600, 34, { track: -0.01 });
    const lines = wrap(ctx, card.title, TEXT_W - (tx - M), 2);
    lines.forEach((l, i) => ctx.fillText(l, tx, y + 34 + i * 42));
    y += Math.max(icon, 34 + (lines.length - 1) * 42 + 10);
  }

  // Side, leverage, kind.
  y += 26;
  font(ctx, 600, 21);
  const side = SIDE_LABEL[card.side];
  const sw = ctx.measureText(side).width + 26;
  const good = card.side === "long" || card.side === "yes";
  ctx.fillStyle = good ? C.upSoft : C.downSoft;
  roundRect(ctx, M, y, sw, 36, 3);
  ctx.fill();
  ctx.fillStyle = good ? C.up : C.down;
  ctx.fillText(side, M + 13, y + 25);
  let x = M + sw + 18;
  const rest = [card.leverage, card.kind === "perp" ? "Perp" : card.subtitle ?? "Prediction"].filter(Boolean) as string[];
  rest.forEach((t, i) => {
    font(ctx, 500, 22);
    ctx.fillStyle = i === 0 && card.leverage ? C.text : C.muted;
    const s = fit(ctx, t, TEXT_W - (x - M));
    ctx.fillText(s, x, y + 25);
    x += ctx.measureText(s).width + 16;
  });

  // The return, large, then the dollar figure.
  const base = 470;
  font(ctx, 600, 132, { wide: true, track: -0.035 });
  ctx.fillStyle = tone;
  const pct = fmtReturn(card.ret);
  ctx.fillText(pct, M - 4, base);
  const pw = ctx.measureText(pct).width;
  font(ctx, 500, 24);
  ctx.fillStyle = C.muted;
  ctx.fillText(card.retOn, M + pw + 14, base);
  if (showUsd && card.pnl != null) {
    font(ctx, 500, 34, { wide: true, track: -0.01 });
    ctx.fillStyle = C.text;
    ctx.fillText(fmtSignedUsd(card.pnl), M, base + 54);
  }

  // Bottom: entry, mark or exit, status.
  ctx.fillStyle = C.line;
  ctx.fillRect(M, 556, RIGHT - M, 1);
  const cols = [...card.figures, { k: "Status", v: card.status }];
  cols.forEach((c, i) => {
    const cx = M + i * 250;
    font(ctx, 500, 18);
    ctx.fillStyle = C.faint;
    ctx.fillText(c.k, cx, 596);
    font(ctx, 500, 27);
    ctx.fillStyle = C.text;
    ctx.fillText(fit(ctx, c.v, 230), cx, 632);
  });
  font(ctx, 500, 18);
  ctx.fillStyle = C.faint;
  ctx.textAlign = "right";
  ctx.fillText(brand.tagline, RIGHT, 632);
  ctx.textAlign = "left";

  grain(ctx);
  return canvas;
}

export function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not make the image."))), "image/png"));
}
