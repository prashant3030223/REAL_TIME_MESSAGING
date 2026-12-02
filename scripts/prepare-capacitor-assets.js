import { copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const assetsDir = resolve("assets");
mkdirSync(assetsDir, { recursive: true });
copyFileSync(
  resolve("apps/web/public/icon.svg"),
  resolve(assetsDir, "logo.svg"),
);
