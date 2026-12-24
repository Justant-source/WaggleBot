// Import first: src/config.ts reads the environment when it is loaded.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-"));

process.env.TELEGRAM_HUB_URL = "http://127.0.0.1:1";
process.env.TELEGRAM_HUB_KEY = "test-key";
process.env.TELEGRAM_EVENT_SECRET = "test-secret";
process.env.ALLOWED_USER_IDS = "42";
process.env.WAGGLEBOT_ROOT = root;
process.env.LOG_LEVEL = "error";
