// Apple Web Push for the owner's installed web app. A notification carries
// no payload (RFC 8030): no question, answer, sender, count or URL. The
// worker supplies a fixed local message and opens the owner's inbox.
// Only a server operator who configures a VAPID contact opts into this service.
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkStatePath, resolveDataDir } from "./security";

export interface WebPushOptions {
  subject: string;
  /** null selects an ephemeral store for isolated tests. */
  path?: string | null;
  send?: (request: Request) => Promise<Response>;
  now?: () => number;
}

/** Upper bound on enrolled devices. Not a protocol limit: one owner rarely has
 * more than a handful of Home Screen installs, and each one costs a delivery. */
export const MAX_PUSH_DEVICES = 20;
/** Apple endpoints are well under 300 characters; 1 KiB leaves ample headroom. */
export const MAX_PUSH_ENDPOINT_LENGTH = 1024;
/** Seconds Apple keeps an undelivered alert. Older alerts are discarded, never sent late. */
export const PUSH_TTL_SECONDS = 4 * 3600;

/** Raised when a new device would exceed MAX_PUSH_DEVICES. */
export class PushDeviceLimitError extends Error {
  constructor() { super("Too many Web Push devices"); }
}

// Do not turn a browser-supplied URL into a general server fetch. Accept
// only canonical HTTPS Web Push endpoints on Apple's dedicated service.
export function isAppleEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_PUSH_ENDPOINT_LENGTH) return false;
  if (!/^https:\/\/web\.push\.apple\.com\/[A-Za-z0-9_~.\/%=-]+$/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.href === value && url.origin === "https://web.push.apple.com" && !url.pathname.startsWith("//");
  } catch { return false; }
}

function validSubject(value: string): boolean {
  if (/^mailto:[^\s@?#]+@[^\s@?#]+$/.test(value)) return true;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !!u.hostname && !u.username && !u.password && !u.search && !u.hash;
  } catch { return false; }
}
const base64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");

export class WebPush {
  readonly publicKey: string;
  private key: KeyObject;
  private path: string | null;
  private devices = new Set<string>();
  private auth?: { value: string; refreshAt: number };
  private activeChanged?: (active: boolean) => void;
  private sending?: Promise<void>;
  private again = false;
  private previous?: Map<string, ReadonlySet<string> | null>;
  private closed = false;
  private abort = new AbortController();

  constructor(private opts: WebPushOptions, private log: (line: string) => void) {
    if (!validSubject(opts.subject)) throw Error("Invalid Web Push contact");
    this.path = opts.path === null ? null : checkStatePath(opts.path ?? join(resolveDataDir(), "web-push-state"), "Web Push");
    if (this.path && existsSync(this.path)) {
      const st = lstatSync(this.path);
      if (!st.isFile() || (process.platform !== "win32" && (st.mode & 0o077))) throw Error("Unsafe Web Push state");
      const data = JSON.parse(readFileSync(this.path, "utf8"));
      if (!Array.isArray(data.endpoints) || !data.endpoints.every(isAppleEndpoint)) throw Error("Invalid Web Push state");
      this.key = createPrivateKey(data.privateKey);
      this.devices = new Set(data.endpoints);
    } else {
      this.key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
      this.persist(this.devices);
    }
    const { x, y, crv } = createPublicKey(this.key).export({ format: "jwk" });
    if (!x || !y || crv !== "P-256") throw Error("Invalid Web Push key");
    this.publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]).toString("base64url");
  }

  private persist(devices: Set<string>) {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const file = this.path + "." + randomUUID() + ".tmp";
    const privateKey = this.key.export({ type: "pkcs8", format: "pem" });
    try {
      writeFileSync(file, JSON.stringify({ privateKey, endpoints: [...devices] }), { flag: "wx", mode: 0o600 });
      renameSync(file, this.path);
    } finally {
      if (existsSync(file)) unlinkSync(file);
    }
  }

  get active(): boolean { return !this.closed && this.devices.size > 0; }

  watch(listener: (active: boolean) => void): void {
    this.activeChanged = listener;
    listener(this.active);
  }

  setSubscription(endpoint: string, enabled: boolean): void {
    if (!isAppleEndpoint(endpoint) || this.closed) throw Error("Invalid Web Push subscription");
    if (this.devices.has(endpoint) === enabled) return;
    if (enabled && this.devices.size >= MAX_PUSH_DEVICES) throw new PushDeviceLimitError();
    const wasActive = this.active;
    const next = new Set(this.devices);
    if (enabled) next.add(endpoint); else next.delete(endpoint);
    this.persist(next);
    this.devices = next;
    if (!this.active) this.previous = undefined;
    if (wasActive !== this.active) this.activeChanged?.(this.active);
  }

  // Only new pending requests should notify. First poll establishes a baseline.
  // No activity notifications for a working/paused bot or a resolved card.
  observeOrca(snapshot: ReadonlyMap<string, ReadonlySet<string> | null>): void {
    if (!this.active) return;
    // A temporarily absent bot (including a transient empty bot list) has
    // not resolved its pending questions. Keep their IDs across the gap.
    const next = new Map(this.previous);
    for (const [bot, known] of next) {
      if (known?.size === 0 && !snapshot.has(bot)) next.delete(bot);
    }
    let added = false;
    for (const [bot, current] of snapshot) {
      const before = this.previous?.get(bot);
      // A failed bot retains its baseline without blocking other bots.
      if (!current) {
        next.set(bot, before ?? null);
        continue;
      }
      // A bot added after the baseline can already have a new question.
      // Null means the bot existed but we could not read its initial state.
      if (before === undefined && this.previous && current.size > 0) added = true;
      if (before && [...current].some(id => !before.has(id))) added = true;
      next.set(bot, current);
    }
    this.previous = next;
    if (added) void this.notify();
  }

  private authorization(): string {
    const now = Math.floor((this.opts.now?.() ?? Date.now()) / 1000);
    if (this.auth && now < this.auth.refreshAt) return this.auth.value;
    // VAPID (RFC 8292). Reuse the JWT for an hour; Apple limits token rotation.
    const input = base64({ typ: "JWT", alg: "ES256" }) + "." +
      base64({ aud: "https://web.push.apple.com", sub: this.opts.subject, exp: now + 12 * 3600 });
    const sig = sign("sha256", Buffer.from(input), { key: this.key, dsaEncoding: "ieee-p1363" });
    const value = "vapid t=" + input + "." + sig.toString("base64url") + ", k=" + this.publicKey;
    this.auth = { value, refreshAt: now + 3600 };
    return value;
  }

  // Coalesce a burst of asks. Never stall or fail the originating agent's request.
  notify(): Promise<void> {
    if (!this.active) return Promise.resolve();
    if (this.sending) { this.again = true; return this.sending; }
    this.sending = this.deliver().finally(() => { this.sending = undefined; });
    return this.sending;
  }

  private async deliver(): Promise<void> {
    do {
      this.again = false;
      for (const endpoint of [...this.devices]) {
        if (!this.active || !this.devices.has(endpoint)) continue;
        try {
          const req = new Request(endpoint, {
            method: "POST", redirect: "error", credentials: "omit",
            headers: { Authorization: this.authorization(), TTL: String(PUSH_TTL_SECONDS), Topic: "swipedeck-inbox" },
            signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(10000)]),
          });
          const response = await (this.opts.send ?? fetch)(req);
          await response.body?.cancel();
          if (this.closed) return;
          if (response.status === 404 || response.status === 410) this.setSubscription(endpoint, false);
          else if (!response.ok) this.log("[web-push] delivery failed (HTTP " + response.status + ")");
        } catch {
          // A fetch exception may contain the capability URL or the Authorization header.
          if (!this.closed) this.log("[web-push] delivery failed");
        }
      }
    } while (this.active && this.again);
  }

  dispose(): void {
    this.closed = true;
    this.abort.abort();
    this.activeChanged?.(false);
  }
}
