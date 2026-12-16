// #411 PR3 OSS hygiene: a VAPID private key or a device's push subscription must never be committed.
// Scans every tracked file (`git ls-files`) — tests generate their keys at run time and the only
// fixed crypto values are RFC 8291's public test vector, written as raw base64url (no PEM).
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
/**
 * The tracked-file scans need a git checkout. From a release archive (no `.git`) there is nothing
 * to commit, so they are skipped rather than failed (EVAL_411_PR3 P2-9).
 */
const inRepo = existsSync(join(root, ".git"));
const tracked = inRepo ? Bun.spawnSync(["git", "ls-files", "-z"], { cwd: root }).stdout.toString().split("\0").filter(Boolean) : [];

// Built from parts so this file does not match its own patterns. A PEM private key is the header
// followed by base64 key material; redaction tests elsewhere contain a bare header line on purpose
// (to prove it is scrubbed), which is not a key.
const PEM_MARKERS = ["BEGIN " + "PRIVATE KEY", "BEGIN " + "EC PRIVATE KEY", "BEGIN " + "ENCRYPTED PRIVATE KEY"];
const PEM_BLOCK = new RegExp("-----BEGIN (?:EC |ENCRYPTED |RSA )?" + "PRIVATE KEY-----(?:\\\\n|\\s)+[A-Za-z0-9+/=]{40,}");
/** Endpoint-shaped strings of the real push services with a token long enough to be a capability. */
const REAL_ENDPOINTS = [
  new RegExp("fcm\\.googleapis\\.com/fcm/send/[A-Za-z0-9_:-]{20,}"),
  new RegExp("web\\.push\\.apple\\.com/[A-Za-z0-9_-]{20,}"),
  new RegExp("updates\\.push\\.services\\.mozilla\\.com/wpush/v[12]/[A-Za-z0-9_-]{20,}"),
  new RegExp("notify\\.windows\\.com/w/\\?token=[A-Za-z0-9%_-]{20,}"),
];
const MAX_SCAN_BYTES = 8 * 1024 * 1024;

function textOf(file: string): string | null {
  const path = join(root, file);
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return null; // deleted in the work tree but still in the index
  }
  if (size > MAX_SCAN_BYTES) return null;
  const buf = readFileSync(path);
  if (buf.includes(0)) return null; // binary
  return buf.toString("utf8");
}

describe("Web Push secrets stay out of the repository (AC-O1..O3)", () => {
  test.skipIf(!inRepo)("the scan sees the repository", () => {
    expect(tracked.length).toBeGreaterThan(100);
    expect(tracked).toContain("src/server/notify/web-push/store.ts");
  });

  test.skipIf(!inRepo)("AC-O1: no tracked file holds a PEM private key", () => {
    const hits = tracked.filter((f) => {
      const text = textOf(f);
      return text !== null && PEM_BLOCK.test(text);
    });
    expect(hits).toEqual([]);
  });

  test.skipIf(!inRepo)("AC-O2: no web-push-state file is tracked and no real push endpoint appears", () => {
    expect(tracked.filter((f) => basename(f).startsWith("web-push-state"))).toEqual([]);
    const hits: string[] = [];
    for (const f of tracked) {
      const text = textOf(f);
      if (text === null) continue;
      for (const re of REAL_ENDPOINTS) if (re.test(text)) hits.push(`${f}: ${re.source}`);
    }
    expect(hits).toEqual([]);
  });

  test("AC-O3: .gitignore keeps the data directory out", () => {
    const ignore = readFileSync(join(root, ".gitignore"), "utf8").split("\n").map((l) => l.trim());
    expect(ignore).toContain(".swipedeck/");
  });

  test("the scanner catches what it is meant to catch", () => {
    const fake = ["-----" + PEM_MARKERS[0] + "-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg", "https://fcm.googleapis.com/fcm/send/" + "x".repeat(24)];
    expect(PEM_BLOCK.test(fake[0]!)).toBe(true);
    expect(PEM_BLOCK.test(JSON.stringify(fake[0]))).toBe(true); // a key inside a JSON state file
    expect(PEM_BLOCK.test("-----" + PEM_MARKERS[1] + "-----")).toBe(false); // a bare header line
    expect(PEM_MARKERS.length).toBe(3);
    expect(REAL_ENDPOINTS.some((re) => re.test(fake[1]!))).toBe(true);
    // Short dummies used by the tests stay below the threshold.
    expect(REAL_ENDPOINTS.some((re) => re.test("https://fcm.googleapis.com/fcm/send/dummy:token"))).toBe(false);
  });
});
