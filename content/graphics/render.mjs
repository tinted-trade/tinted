/**
 * Renders the graphics in graphics.html to PNG with headless Chrome: 1600 x 900 (X's 16:9) at twice the pixels,
 * then the contact sheet.
 *   node content/graphics/render.mjs          all graphics and the sheet
 *   node content/graphics/render.mjs 3 7      only those (and the sheet)
 * Writes content/graphics/out/NN-slug.png and out/contact-sheet.png. Works offline.
 * Uses playwright-core from content/demo (npm install there once) and the installed Google Chrome.
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "../demo/package.json"));
const { chromium } = require("playwright-core");
const out = path.join(here, "out");
mkdirSync(out, { recursive: true });
const url = pathToFileURL(path.join(here, "graphics.html")).href;

const browser = await chromium.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--hide-scrollbars", "--allow-file-access-from-files", "--force-color-profile=srgb", "--font-render-hinting=none"],
});
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.error("page error:", e.message));
page.on("console", (m) => m.type() === "error" && console.error("console:", m.text()));

await page.goto(`${url}?n=1`);
const names = await page.evaluate(() => window.NAMES);
const which = process.argv.length > 2 ? process.argv.slice(2).map(Number) : names.map((_, i) => i + 1);

for (const n of which) {
  await page.goto(`${url}?n=${n}`, { waitUntil: "load" });
  await page.evaluate(() => window.ready);
  const file = path.join(out, `${String(n).padStart(2, "0")}-${names[n - 1]}.png`);
  await page.screenshot({ path: file });
  console.log(path.relative(process.cwd(), file));
}

await page.goto(`${url}?sheet`, { waitUntil: "load" });
await page.evaluate(() => window.ready);
const sheet = path.join(out, "contact-sheet.png");
await page.screenshot({ path: sheet, fullPage: true });
console.log(path.relative(process.cwd(), sheet));

await browser.close();
