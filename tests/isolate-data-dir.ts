// Gives a test process its own SWIPEDECK data directory, removed when it ends. Import it first: without
// it the default is the owner's ~/.swipedeck (settings, inbox, history), which resolveDataDir refuses.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = mkdtempSync(join(tmpdir(), "swipedeck-test-data-"));
process.env.SWIPEDECK_DATA_DIR = dataDir;
process.on("exit", () => rmSync(dataDir, { recursive: true, force: true }));
