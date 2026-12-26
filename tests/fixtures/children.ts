// Child processes started by a test. They end with the test file (killChildren in afterAll / finally) or
// with this process, whichever comes first, also when an assertion or a timeout skips the test's own close().
// A SIGKILLed test process cannot clean up: start long-lived children with EXIT_WITH_PARENT as well.

import { join } from "node:path";
import type { Subprocess } from "bun";

/** `bun ...EXIT_WITH_PARENT <script>`: the child ends itself once the process that started it is gone. */
export const EXIT_WITH_PARENT = ["--preload", join(import.meta.dir, "exit-with-parent.ts")];

const live = new Set<Subprocess<any, any, any>>();

export function track<T extends Subprocess<any, any, any>>(proc: T): T {
  live.add(proc);
  void proc.exited.finally(() => live.delete(proc));
  return proc;
}

export async function killChildren(): Promise<void> {
  const all = [...live];
  for (const p of all) p.kill("SIGKILL");
  await Promise.all(all.map((p) => p.exited));
}

process.on("exit", () => {
  for (const p of live) p.kill("SIGKILL");
});
