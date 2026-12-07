/**
 * Product shots for the graphics, taken from the running dev server (http://localhost:3330 by default) at twice the pixels.
 *   node content/graphics/shots.mjs            all shots
 *   node content/graphics/shots.mjs perps      only these
 * Writes content/graphics/shots/<name>.png. Nothing here connects a wallet or signs anything.
 * Uses playwright-core from content/demo (npm install there once) and the installed Google Chrome.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "../demo/package.json"));
const { chromium } = require("playwright-core");
const BASE = process.env.TINTED_URL || "http://localhost:3330";
const OUT = path.join(here, "shots");
mkdirSync(OUT, { recursive: true });
const only = new Set(process.argv.slice(2));
const want = (n) => only.size === 0 || only.has(n);

// The Next.js dev badge is not part of the product.
const HIDE = "nextjs-portal, [data-nextjs-toast], [data-next-badge-root] { display: none !important; }";

const browser = await chromium.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--hide-scrollbars", "--force-color-profile=srgb"],
});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
let page = await ctx.newPage();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(url, waitFor) {
  await page.goto(BASE + url, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.addStyleTag({ content: HIDE });
  if (waitFor) await page.waitForFunction(waitFor, null, { timeout: 45000 }).catch(() => console.log("  (timed out waiting, shooting anyway)"));
  await sleep(3500);
}

if (want("perps")) {
  await open("/trade", () => /\d+\.\d{2}/.test(document.body.innerText) && document.querySelectorAll("canvas").length > 0);
  // An example size in the ticket, so the order panel shows margin and fee. Nothing is sent.
  const size = page.getByPlaceholder("0.00").first();
  if (await size.count()) {
    await size.fill("2500");
    await sleep(1500);
  }
  await page.screenshot({ path: path.join(OUT, "perps.png") });
  console.log("perps");
}

if (want("landing")) {
  // Cards are shown large on the graphics, so they are shot at four times the pixels.
  const big = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 4 });
  page = await big.newPage();
  await open("/", () => /\d+\.\d{2}/.test(document.querySelector(".l-hero-live")?.innerText || ""));
  const card = page.locator(".ui-market").first();
  await card.scrollIntoViewIfNeeded();
  await sleep(2500);
  await card.screenshot({ path: path.join(OUT, "prediction-card.png") });
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(800);
  await page.locator(".l-hero-live").first().screenshot({ path: path.join(OUT, "perps-card.png") });
  console.log("landing");
}

await browser.close();
