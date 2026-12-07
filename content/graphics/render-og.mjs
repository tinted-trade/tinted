/**
 * Renders the share (OG) images in og.html to public/brand: og.png, og-token.png, og-trade.png, 1200 x 630 at 1x.
 *   node content/graphics/render-og.mjs [dir]   (dir defaults to public/brand)
 * og-trade uses shots/perps.png (shots.mjs); og uses og-sol-15m.js, the last 128 SOL 15m closes.
 */
import { createRequire } from "node:module";
import { mkdirSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "../demo/package.json"));
const { chromium } = require("playwright-core");
const out = path.resolve(process.argv[2] || path.join(here, "../../public/brand"));
mkdirSync(out, { recursive: true });
const url = pathToFileURL(path.join(here, "og.html")).href;

const browser = await chromium.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--hide-scrollbars", "--allow-file-access-from-files", "--force-color-profile=srgb", "--font-render-hinting=none"],
});
const ctx = await browser.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.error("page error:", e.message));
page.on("console", (m) => m.type() === "error" && console.error("console:", m.text()));

await page.goto(`${url}?n=1`);
const names = await page.evaluate(() => window.NAMES);
for (let n = 1; n <= names.length; n++) {
  await page.goto(`${url}?n=${n}`, { waitUntil: "load" });
  await page.evaluate(() => window.ready);
  const file = path.join(out, `${names[n - 1]}.png`);
  await page.screenshot({ path: file });
  console.log(file, statSync(file).size, "bytes");
}
await browser.close();
