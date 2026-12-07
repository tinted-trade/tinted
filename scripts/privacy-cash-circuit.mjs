/**
 * Copies Privacy Cash's proving circuit (transaction2.wasm, about 3 MB, and transaction2.zkey, about 16 MB) from the
 * installed `privacycash` package into public/privacy-cash/, where the browser's prover fetches it. Runs after every
 * install; the copies are not committed.
 */
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const from = path.join(root, "node_modules/privacycash/circuit2");
const to = path.join(root, "public/privacy-cash");

if (!existsSync(from)) {
  console.warn("[privacy-cash] the privacycash package is not installed; no circuit copied");
  process.exit(0);
}
mkdirSync(to, { recursive: true });
for (const name of ["transaction2.wasm", "transaction2.zkey"]) {
  const source = path.join(from, name);
  const target = path.join(to, name);
  if (existsSync(target) && statSync(target).size === statSync(source).size && statSync(target).mtimeMs >= statSync(source).mtimeMs) continue;
  copyFileSync(source, target);
  console.log(`[privacy-cash] ${name} -> public/privacy-cash/`);
}
