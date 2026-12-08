// Preloaded by `bun test` (bunfig.toml): unit tests never read or write the owner's ~/.swipedeck.
// Every createApp() without explicit inbox options gets a throwaway data dir (inbox store + token).

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = mkdtempSync(join(tmpdir(), "swipedeck-test-data-"));
process.env.SWIPEDECK_DATA_DIR = dataDir;
delete process.env.SWIPEDECK_INBOX_STORE;
delete process.env.SWIPEDECK_INBOX_TOKEN;
delete process.env.SWIPEDECK_INBOX_TOKEN_FILE;
delete process.env.SWIPEDECK_PROVIDERS;
delete process.env.SWIPEDECK_PUBLIC_URL;
process.on("exit", () => rmSync(dataDir, { recursive: true, force: true }));
