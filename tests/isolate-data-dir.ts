// Import first, before Playwright, the server or any code that captures environment defaults.
import { mock } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";

const home = realpathSync(mkdtempSync(join(os.tmpdir(), "swipedeck-test-home-")));
// Explicit exits run the same synchronous cleanup, even when interrupted.
process.once("exit", () => rmSync(home, { recursive: true, force: true }));
process.once("SIGINT", () => process.exit(130));
process.once("SIGTERM", () => process.exit(143));
for (const key of Object.keys(process.env)) {
  if (/^(SWIPE(?:DECK|DUCK)_|ORCA_|FAKE_ORCA_|CODEX_|PANEL_|ACTION_TEST_LOG$)/i.test(key)) delete process.env[key];
}
process.env.HOME = process.env.USERPROFILE = home;
// Bun caches the startup home. Cover both require("os") and named ESM imports.
os.homedir = () => home;
mock.module("node:os", () => ({ ...os, default: os }));

const dataDir = join(home, "data");
mkdirSync(dataDir);
process.env.SWIPEDECK_DATA_DIR = dataDir;
process.env.SWIPEDECK_ORCA_BIN = join(home, "no-orca");

// Only explicit test flags can select a browser, change captures or filter cases.
// Never forward application settings (URL, data paths, hooks, tokens, etc.).
const flags = new Set([
  "CHROME", "ELEMENTS_ADAPTER", "CAPTURE_DIR", "PUBLIC", "ONLY", "REPORT", "PROBE", "UPDATE_BEFORE",
  "BOLD_PHASE", "MD_POLISH_PHASE", "MD_SHOWCASE_PHASE",
]);
for (const arg of process.argv.slice(2)) {
  const option = /^--(SWIPE(?:DECK|DUCK)_([A-Z0-9_]+)|PANEL_(?:PARTS|ONLY))=(.*)$/.exec(arg);
  if (!option) continue;
  const [, key, name, value] = option;
  if (!name) process.env[key!] = value;
  else if (flags.has(name) || /^(?:[A-Z0-9_]+_)?SHOTS(?:_DIR)?$/.test(name)) {
    process.env["SWIPEDUCK_" + name] = process.env["SWIPEDECK_" + name] = value;
  }
}
