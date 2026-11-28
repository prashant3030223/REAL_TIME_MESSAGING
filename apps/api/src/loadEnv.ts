import { existsSync } from "node:fs";
import { config as loadDotenv } from "dotenv";

loadDotenv();

if (existsSync(".env.local")) {
  loadDotenv({ path: ".env.local", override: true });
}
