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
// The question gate holds back deliberately bare fixture questions; its own tests switch it on explicitly.
delete process.env.SWIPEDECK_QUESTION_GATE_STORE;
process.env.SWIPEDECK_QUESTION_GATE = "off";
delete process.env.SWIPEDECK_WEB_PUSH_SUBJECT;
delete process.env.SWIPEDECK_HISTORY_MEDIA_KEEP;
delete process.env.SWIPEDECK_HISTORY_MEDIA_KEEP_GLOBAL;
// An inherited hook could run a real sync program or append test events to a live file.
for (const key of Object.keys(process.env)) {
  if (/^SWIPEDECK_(LEXICON_SYNC_|CLARIFY_CAPTURE_|WIKI_WAKARAN_|WIKI_CLI_NAME$)/.test(key)) delete process.env[key];
}
process.on("exit", () => rmSync(dataDir, { recursive: true, force: true }));
