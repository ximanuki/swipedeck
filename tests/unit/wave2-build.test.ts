// Wave 2: one content-hash asset version shared by index.html, sw.js and build-meta.ts; no
// hand-maintained ?v=NN left anywhere; plus the small pure helpers that back the new modules.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ASSET_PLACEHOLDER, computeAssetVersion, concatStyles, renderTemplate } from "../../scripts/build";
import { ASSET_VERSION } from "../../src/client/build-meta";
import { decideAxis } from "../../src/client/pointer";
import { backoffDelay } from "../../src/client/sse";
import { ROOT } from "./helpers/client-source";

const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "dist" || name === "node_modules") continue;
      walk(p, out);
    } else if (/\.(ts|js|html|css|webmanifest|json)$/.test(name)) out.push(p);
  }
  return out;
}

describe("asset version parity", () => {
  test("ASSET_VERSION is a 10-hex content hash and equals a fresh computation", () => {
    expect(ASSET_VERSION).toMatch(/^[0-9a-f]{10}$/);
    expect(computeAssetVersion()).toBe(ASSET_VERSION);
    expect(computeAssetVersion()).toBe(computeAssetVersion());
  });
  test("index.html and sw.js carry exactly that version and no placeholder", () => {
    const html = read("public/index.html");
    const sw = read("public/sw.js");
    for (const text of [html, sw]) expect(text).not.toContain(ASSET_PLACEHOLDER);
    const htmlVers = new Set([...html.matchAll(/\?v=([0-9a-z]+)/g)].map((m) => m[1]));
    expect([...htmlVers]).toEqual([ASSET_VERSION]);
    expect(sw).toContain(`swipedeck-${ASSET_VERSION}`);
    const swVers = new Set([...sw.matchAll(/\?v=([0-9a-z]+)/g)].map((m) => m[1]));
    expect([...swVers]).toEqual([ASSET_VERSION]);
  });
  test("public/styles.css is the ordered concatenation of src/client/styles/*", () => {
    expect(read("public/styles.css")).toBe(concatStyles());
  });
  test("renderTemplate substitutes every placeholder", () => {
    expect(renderTemplate(`a${ASSET_PLACEHOLDER}b${ASSET_PLACEHOLDER}`, "0123456789")).toBe("a0123456789b0123456789");
  });
  test("no hand-maintained legacy cache-buster remains in src / public / scripts", () => {
    const hits: string[] = [];
    const legacyTag = "v" + "19";
    const legacyPattern = new RegExp(`[?&]${legacyTag}\\b|\\b${legacyTag}\\b`);
    for (const dir of ["src", "public", "scripts"]) {
      for (const f of walk(join(ROOT, dir))) {
        if (legacyPattern.test(readFileSync(f, "utf8"))) hits.push(f.slice(ROOT.length + 1));
      }
    }
    expect(hits).toEqual([]);
  });
});

describe("gesture axis arbitration and SSE backoff", () => {
  test("decideAxis waits inside the dead zone, then picks the dominant axis (1.15 ratio)", () => {
    expect(decideAxis(3, 2, 8)).toBe("pending");
    expect(decideAxis(30, 5, 8)).toBe("x");
    expect(decideAxis(5, 30, 8)).toBe("y");
    expect(decideAxis(11, 10, 8)).toBe("y"); // not 1.15x dominant -> scroll wins
    // A container that itself scrolls horizontally keeps every axis for native scrolling.
    expect(decideAxis(30, 5, 8, true)).toBe("y");
  });
  test("backoffDelay grows exponentially and is capped", () => {
    expect(backoffDelay(0)).toBe(1000);
    expect(backoffDelay(1)).toBe(2000);
    expect(backoffDelay(3)).toBe(8000);
    expect(backoffDelay(20)).toBe(30000);
  });
});
