// The Web Push state file: the VAPID private key and the device subscriptions (SPEC §3.3).
//
// File: <dataDir>/web-push-state (same name and place as the first iPhone release). Directory 0700,
// file 0600, written to `<path>.<uuid>.tmp` with O_EXCL and renamed into place. A symlink, a non-file
// or a file readable by group / others is refused (the caller turns Web Push off and logs why).
//
// Format v2:
//   { v: 2, privateKey: <PKCS#8 PEM>, subscriptions: [{ id, endpoint, keys?, kinds, platform, createdAt, lastOkAt, stale? }] }
// v1 (iPhone release): { privateKey, endpoints: string[] } is migrated on load: the key is kept (same
// public key, so enrolled iPhones keep working), each endpoint becomes a subscription without `keys`
// (payload-free delivery, card notifications only) until the device re-registers with its keys.
//
// Secrets (private key, endpoints, p256dh / auth) live only in this file: never in logs, errors or
// API responses.

import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, type KeyObject } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, parse, resolve } from "node:path";
import { isNotifyTargetId, NOTIFY_KINDS, type NotifyKind } from "../../../shared/notify";
import { AUTH_SECRET_BYTES, P256_PUBLIC_KEY_BYTES } from "./ece";
import { isPushEndpoint } from "./endpoint-policy";

export const WEB_PUSH_STATE_FILE = "web-push-state";
/**
 * Subscriptions kept at once. One owner's private server has a handful of devices; like the other
 * state files (chat read state: 500 entries / 256 KiB) the file stays bounded. A 33rd device is
 * refused (409 too_many_devices), an existing one is never silently dropped.
 */
export const MAX_PUSH_SUBSCRIPTIONS = 32;
/** The state file is a few KiB even at the cap; anything far larger is not ours. */
const STATE_MAX_BYTES = 256 * 1024;

export type PushPlatform = "ios-pwa" | "android-chrome" | "desktop" | "unknown";
export const PUSH_PLATFORMS: readonly PushPlatform[] = ["ios-pwa", "android-chrome", "desktop", "unknown"];

export interface PushKeys {
  /** base64url, 65-byte uncompressed P-256 point. */
  p256dh: string;
  /** base64url, 16 bytes. */
  auth: string;
}

export interface StoredSubscription {
  id: string;
  endpoint: string;
  /** Absent for a device enrolled by the v1 iPhone release: it gets payload-free pushes. */
  keys?: PushKeys;
  kinds: NotifyKind[];
  platform: PushPlatform;
  createdAt: number;
  lastOkAt: number;
  /** The push service refused our VAPID credentials repeatedly: the device must subscribe again. */
  stale?: boolean;
}

export class PushStoreError extends Error {}
export class PushDeviceLimitError extends Error {
  constructor() {
    super("Too many Web Push devices");
  }
}

/** Decodes base64url strictly (no padding, no foreign characters). */
export function decodeBase64Url(value: unknown): Buffer | null {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > 256) return null;
  const buf = Buffer.from(value, "base64url");
  return buf.toString("base64url") === value ? buf : null;
}

/** Validates subscription keys: p256dh is a 65-byte point on P-256, auth is 16 bytes. */
export function parsePushKeys(raw: unknown): PushKeys | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { p256dh, auth } = raw as Record<string, unknown>;
  const point = decodeBase64Url(p256dh);
  const secret = decodeBase64Url(auth);
  if (!point || point.length !== P256_PUBLIC_KEY_BYTES || point[0] !== 0x04) return null;
  if (!secret || secret.length !== AUTH_SECRET_BYTES) return null;
  try {
    // Rejects coordinates that are not on the curve.
    createPublicKey({
      format: "jwk",
      key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") },
    });
  } catch {
    return null;
  }
  return { p256dh: p256dh as string, auth: auth as string };
}

export function parseKinds(raw: unknown): NotifyKind[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > NOTIFY_KINDS.length) return null;
  const out = NOTIFY_KINDS.filter((k) => raw.includes(k));
  return out.length === raw.length && new Set(raw).size === raw.length ? out : null;
}

export function newSubscriptionId(): string {
  return randomBytes(16).toString("base64url");
}

function validStored(s: unknown): s is StoredSubscription {
  if (!s || typeof s !== "object" || Array.isArray(s)) return false;
  const o = s as Record<string, unknown>;
  const allowed = new Set(["id", "endpoint", "keys", "kinds", "platform", "createdAt", "lastOkAt", "stale"]);
  if (Object.keys(o).some((k) => !allowed.has(k))) return false;
  if (!isNotifyTargetId(o.id) || !isPushEndpoint(o.endpoint)) return false;
  if (o.keys !== undefined && !parsePushKeys(o.keys)) return false;
  if (!parseKinds(o.kinds)) return false;
  if (!PUSH_PLATFORMS.includes(o.platform as PushPlatform)) return false;
  if (!Number.isFinite(o.createdAt) || !Number.isFinite(o.lastOkAt)) return false;
  if (o.stale !== undefined && typeof o.stale !== "boolean") return false;
  return true;
}

function hasGitAncestor(dir: string): boolean {
  let cur = dir;
  const root = parse(cur).root;
  for (;;) {
    if (existsSync(join(cur, ".git"))) return true;
    if (cur === root) return false;
    const up = dirname(cur);
    if (up === cur) return false;
    cur = up;
  }
}

/** `dir` with symbolic links resolved; the part that does not exist yet is appended unchanged. */
function realPathOf(dir: string): string {
  const rest: string[] = [];
  let cur = resolve(dir);
  for (;;) {
    try {
      return join(realpathSync(cur), ...rest);
    } catch {
      const up = dirname(cur);
      if (up === cur) return resolve(dir);
      rest.unshift(basename(cur));
      cur = up;
    }
  }
}

/**
 * True when `dir` or one of its ancestors holds `.git` (the data would sit inside a work tree).
 * Checked on the path as written and with symbolic links resolved, so a link that points into a
 * repository is caught too (EVAL_411_PR3 P2-5).
 */
export function insideGitWorkTree(dir: string): boolean {
  return hasGitAncestor(resolve(dir)) || hasGitAncestor(realPathOf(dir));
}

export class WebPushStore {
  readonly key: KeyObject;
  /** Saved entries left out when the file was read (invalid, duplicate, or over the device limit). */
  readonly dropped: number = 0;
  private subs: StoredSubscription[] = [];

  /**
   * `path` null keeps everything in memory (isolated tests). Throws PushStoreError when an existing
   * file is unsafe or unreadable; the message never contains secret values.
   */
  constructor(
    private readonly path: string | null,
    private readonly now: () => number = Date.now,
  ) {
    if (path && existsSync(path)) {
      const st = lstatSync(path);
      if (!st.isFile()) throw new PushStoreError("Unsafe Web Push state (not a regular file)");
      if (process.platform !== "win32" && st.mode & 0o077) throw new PushStoreError("Unsafe Web Push state (readable by other users; chmod 600)");
      if (st.size > STATE_MAX_BYTES) throw new PushStoreError("Invalid Web Push state (too large)");
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(readFileSync(path, "utf8"));
      } catch {
        throw new PushStoreError("Invalid Web Push state (not JSON)");
      }
      if (!data || typeof data !== "object" || typeof data.privateKey !== "string") throw new PushStoreError("Invalid Web Push state");
      try {
        this.key = createPrivateKey(data.privateKey);
      } catch {
        throw new PushStoreError("Invalid Web Push state (key)");
      }
      if (this.key.asymmetricKeyType !== "ec" || this.key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
        throw new PushStoreError("Invalid Web Push state (key)");
      }
      // One bad entry must not silence every device (EVAL_411_PR3 P2-7): entries that fail the checks,
      // repeat an id or endpoint, or exceed the device limit are left out and counted in `dropped`
      // (the service logs the count, never the values). Such a device re-registers on its next visit.
      if (data.v === 2) {
        const list = data.subscriptions;
        if (!Array.isArray(list)) throw new PushStoreError("Invalid Web Push state");
        const ids = new Set<string>();
        const endpoints = new Set<string>();
        for (const s of list) {
          if (!validStored(s) || ids.has(s.id) || endpoints.has(s.endpoint) || this.subs.length >= MAX_PUSH_SUBSCRIPTIONS) continue;
          ids.add(s.id);
          endpoints.add(s.endpoint);
          this.subs.push({ ...s, kinds: parseKinds(s.kinds)! });
        }
        this.dropped = list.length - this.subs.length;
      } else if (data.v === undefined && Array.isArray(data.endpoints)) {
        // v1 -> v2. The first release accepted Apple endpoints only; one it took that today's policy
        // refuses (an encoded slash, say) is left out rather than failing the migration.
        const all = data.endpoints as unknown[];
        const endpoints = [...new Set(all.filter((e): e is string => isPushEndpoint(e)))].slice(0, MAX_PUSH_SUBSCRIPTIONS);
        this.dropped = all.length - endpoints.length;
        const at = this.now();
        this.subs = endpoints.map((endpoint) => ({
          id: newSubscriptionId(),
          endpoint,
          kinds: ["card"],
          platform: "ios-pwa",
          createdAt: at,
          lastOkAt: 0,
        }));
        this.persist(this.subs);
      } else {
        throw new PushStoreError("Invalid Web Push state (unknown version)");
      }
    } else {
      this.key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
      this.persist(this.subs);
    }
  }

  list(): readonly StoredSubscription[] {
    return this.subs;
  }

  byId(id: string): StoredSubscription | undefined {
    return this.subs.find((s) => s.id === id);
  }

  byEndpoint(endpoint: string): StoredSubscription | undefined {
    return this.subs.find((s) => s.endpoint === endpoint);
  }

  /** Writes `next` and adopts it only once the file is on disk (a failed write changes nothing). */
  replace(next: StoredSubscription[]): void {
    if (next.length > MAX_PUSH_SUBSCRIPTIONS) throw new PushDeviceLimitError();
    this.persist(next);
    this.subs = next;
  }

  private persist(subs: StoredSubscription[]): void {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const file = this.path + "." + randomUUID() + ".tmp";
    const privateKey = this.key.export({ type: "pkcs8", format: "pem" });
    try {
      writeFileSync(file, JSON.stringify({ v: 2, privateKey, subscriptions: subs }), { flag: "wx", mode: 0o600 });
      renameSync(file, this.path);
    } finally {
      if (existsSync(file)) unlinkSync(file);
    }
  }
}
