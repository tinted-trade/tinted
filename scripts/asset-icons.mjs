// Builds the market icons served from public/assets/markets.
//
//   node scripts/asset-icons.mjs
//
// Reads every market from the Phoenix API, downloads the mark Phoenix publishes for it once,
// and writes a 96 px circular WebP per symbol (crisp up to 48 px on a 2x screen). Square marks
// are cropped to a disc; transparent glyphs are set on a dark disc. FX pairs are drawn as two
// overlapping flags. Writes src/lib/asset-icons.ts (the list the UI checks, so a missing icon
// never requests a 404) and public/assets/markets/SOURCES.md.
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const API = "https://perp-api.phoenix.trade/exchange/markets";
const OUT = "public/assets/markets";
const SIZE = 96;
const DISC = "#1d1c19"; // under transparent glyphs, close to the panel tones

// Simplified US flag for FX pairs (drawn here; Phoenix has no single-currency USD mark).
const US_FLAG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 190 100" preserveAspectRatio="xMidYMid slice">
<rect width="190" height="100" fill="#b22234"/>
${[1, 3, 5, 7, 9, 11].map((i) => `<rect y="${(i * 100) / 13}" width="190" height="${100 / 13}" fill="#fff"/>`).join("")}
<rect width="76" height="${(7 * 100) / 13}" fill="#3c3b6e"/>
${Array.from({ length: 5 }, (_, r) => Array.from({ length: 6 }, (_, c) => `<circle cx="${7 + c * 12.4}" cy="${6 + r * 10.4}" r="2.1" fill="#fff"/>`).join("")).join("")}
</svg>`;

const FX = { GBPUSD: ["GB", "US"], EURUSD: ["EU", "US"], USDJPY: ["US", "JP"] };
const FLAG_FROM = { GB: "GBPUSD", EU: "EURUSD", JP: "USDJPY" }; // Phoenix's mark for that pair is the foreign flag

const circle = (s) => Buffer.from(`<svg width="${s}" height="${s}"><circle cx="${s / 2}" cy="${s / 2}" r="${s / 2}" fill="#fff"/></svg>`);

async function raster(buf, s) {
  return sharp(buf, { density: 600, limitInputPixels: false }).resize(s, s, { fit: "cover" }).png().toBuffer();
}

/** Transparent corners and a transparent top edge mean a free glyph, not a filled mark. */
async function kind(png) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const a = (x, y) => data[(y * info.width + x) * 4 + 3];
  const w = info.width - 1;
  const corners = [a(0, 0), a(w, 0), a(0, w), a(w, w)];
  const edges = [a(w >> 1, 1), a(1, w >> 1), a(w >> 1, w - 1), a(w - 1, w >> 1)];
  if (corners.every((v) => v > 200)) return "square";
  if (edges.filter((v) => v > 200).length >= 3) return "round";
  return "glyph";
}

async function disc(png, how) {
  if (how === "glyph") {
    // Trim the glyph's own padding so every mark sits at the same optical size.
    const trimmed = await sharp(png).trim({ threshold: 1 }).png().toBuffer();
    const inner = await sharp(trimmed).resize(Math.round(SIZE * 0.6), Math.round(SIZE * 0.6), { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    const base = await sharp({ create: { width: SIZE, height: SIZE, channels: 4, background: DISC } }).composite([{ input: inner, gravity: "center" }]).png().toBuffer();
    return sharp(base).composite([{ input: circle(SIZE), blend: "dest-in" }]).webp({ quality: 90 }).toBuffer();
  }
  // Square marks are cropped; round marks already fill the disc.
  const full = await sharp(png).resize(SIZE, SIZE, { fit: "cover" }).png().toBuffer();
  return sharp(full).composite([{ input: circle(SIZE), blend: "dest-in" }]).webp({ quality: 90 }).toBuffer();
}

async function flagDisc(svgOrBuf, s) {
  const png = await sharp(svgOrBuf, { density: 600, limitInputPixels: false }).resize(s, s, { fit: "cover" }).png().toBuffer();
  return sharp(png).composite([{ input: circle(s), blend: "dest-in" }]).png().toBuffer();
}

async function pair(a, b, raw) {
  const s = 64;
  const flag = async (code) => flagDisc(code === "US" ? Buffer.from(US_FLAG) : raw[FLAG_FROM[code]], s);
  const ring = Buffer.from(`<svg width="${s + 8}" height="${s + 8}"><circle cx="${(s + 8) / 2}" cy="${(s + 8) / 2}" r="${(s + 8) / 2}" fill="#0b0b0a"/></svg>`);
  const out = await sharp({ create: { width: SIZE, height: SIZE, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([
      { input: await flag(a), left: 0, top: 0 },
      { input: ring, left: SIZE - s - 4, top: SIZE - s - 4 },
      { input: await flag(b), left: SIZE - s, top: SIZE - s },
    ])
    .webp({ quality: 90 })
    .toBuffer();
  return out;
}

const res = await fetch(API);
const list = await res.json();
const markets = (Array.isArray(list) ? list : list.markets).map((m) => ({
  symbol: m.symbol,
  name: m.metadata?.name ?? m.symbol,
  assetClass: m.metadata?.assetClass ?? null,
  logo: m.metadata?.logoUri ?? null,
}));

await fs.mkdir(OUT, { recursive: true });
const raw = {};
for (const m of markets) {
  if (!m.logo) continue;
  const r = await fetch(m.logo);
  if (r.ok) raw[m.symbol] = Buffer.from(await r.arrayBuffer());
}

const done = [];
const rows = [];
for (const m of markets) {
  try {
    let buf;
    let how;
    if (FX[m.symbol]) {
      buf = await pair(...FX[m.symbol], raw);
      how = `two flags (${FX[m.symbol].join(" / ")}); ${FX[m.symbol].includes("US") ? "US flag drawn in scripts/asset-icons.mjs, " : ""}other flag from Phoenix's ${m.symbol} mark`;
    } else if (raw[m.symbol]) {
      const png = await raster(raw[m.symbol], 256);
      const k = await kind(png);
      buf = await disc(png, k);
      how = `${m.logo} (${k === "glyph" ? "glyph on a dark disc" : "cropped to a disc"})`;
    } else {
      continue;
    }
    await fs.writeFile(path.join(OUT, `${m.symbol}.webp`), buf);
    done.push(m.symbol);
    rows.push(`| ${m.symbol} | ${m.name} | ${m.assetClass ?? "fx"} | ${how} |`);
  } catch (e) {
    console.error(m.symbol, e.message);
  }
}

done.sort();
await fs.writeFile(
  "src/lib/asset-icons.ts",
  `// Generated by scripts/asset-icons.mjs. Symbols with a local icon in public/assets/markets.\nexport const ASSET_ICONS: ReadonlySet<string> = new Set(${JSON.stringify(done, null, 2)});\n`,
);
await fs.writeFile(
  path.join(OUT, "SOURCES.md"),
  `# Market icons

Built by \`node scripts/asset-icons.mjs\` on ${new Date().toISOString().slice(0, 10)}. Each file is a 96 px circular WebP.

Source: the mark Phoenix publishes for each market in its market metadata (\`metadata.logoUri\` on
${API}, served from phoenixcdn.trade). These are the same marks Phoenix shows for its own markets:
token marks for crypto, company logos for stocks and ETFs, glyphs for commodities. Each was checked
by eye on a contact sheet. FX pairs are two overlapping flags; the US flag is drawn in the script.

| Symbol | Name | Class | Source |
| --- | --- | --- | --- |
${rows.join("\n")}
`,
);
console.log(`wrote ${done.length} icons`);
