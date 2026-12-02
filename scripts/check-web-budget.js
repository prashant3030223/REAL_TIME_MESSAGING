import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { resolve } from "node:path";

const distDir = resolve(process.env.WEB_DIST_DIR ?? "apps/web/dist");
const indexHtml = readFileSync(resolve(distDir, "index.html"), "utf8");
const initialScripts = [...indexHtml.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|mjs))"/g)]
  .map((match) => match[1]);
const uniqueScripts = [...new Set(initialScripts)];
const initialGzipBytes = uniqueScripts.reduce((total, asset) => {
  const file = readFileSync(resolve(distDir, asset.slice(1)));
  return total + gzipSync(file).length;
}, 0);
const budgetBytes = 200 * 1024;

console.log(`Initial JavaScript: ${(initialGzipBytes / 1024).toFixed(1)} KiB gzip (budget: 200 KiB)`);
if (initialGzipBytes > budgetBytes) {
  console.error("Initial JavaScript exceeds the configured mobile performance budget.");
  process.exitCode = 1;
}
