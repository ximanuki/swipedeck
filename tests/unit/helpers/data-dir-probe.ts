// Prints the data directory a script without tests/isolate-data-dir.ts would use (see data-dir-guard.test.ts).
import { resolveDataDir } from "../../../src/server/security";

console.log(resolveDataDir());
