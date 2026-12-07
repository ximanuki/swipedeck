// Source-level assertions follow behaviour across the modularized client: main.ts is a slim
// orchestrator and features live in src/client/**. clientSource() concatenates every client .ts file.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "../../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".ts")) out.push(full);
  }
  return out;
}

export function clientSourceFiles(): string[] {
  return walk(join(ROOT, "src/client"));
}

export function clientSource(): string {
  return clientSourceFiles()
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
}
