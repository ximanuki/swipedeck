// VAPID (RFC 8292): an ES256 JWT that identifies this server to a push service.
//   header  {"typ":"JWT","alg":"ES256"}
//   claims  { aud: <origin of the endpoint>, exp: now + 12 h (RFC 8292 §2: at most 24 h), sub: <operator contact> }
//   header  Authorization: vapid t=<jwt>, k=<65-byte public key, base64url>
// One token per push service origin is reused for an hour, and never once less than an hour of its
// lifetime is left (Apple rejects tokens refreshed too often; every service rejects expired ones).

import { createPublicKey, sign, type KeyObject } from "node:crypto";

/** Lifetime written into `exp`. RFC 8292 §2 caps it at 24 hours. */
export const VAPID_TOKEN_TTL_SECONDS = 12 * 3600;
/** A cached token is reused for at most this long, and only while this much lifetime remains. */
export const VAPID_REUSE_SECONDS = 3600;
/** Distinct audiences cached at once. Bounded by the device cap (one push service origin per device at most). */
const VAPID_CACHE_MAX = 64;

/** RFC 8292 §2.1: `sub` is a mailto: or https: contact for the operator. */
export function isValidVapidSubject(value: string): boolean {
  if (/^mailto:[^\s@?#]+@[^\s@?#]+$/.test(value)) return true;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !!u.hostname && !u.username && !u.password && !u.search && !u.hash;
  } catch {
    return false;
  }
}

/** The JWT audience: the push resource's origin (scheme + host [+ port]). */
export function vapidAudience(endpoint: string): string {
  return new URL(endpoint).origin;
}

/** Raw uncompressed P-256 public key (65 bytes, base64url) of a private key. */
export function rawPublicKey(key: KeyObject): string {
  const { x, y, crv } = createPublicKey(key).export({ format: "jwk" });
  if (!x || !y || crv !== "P-256") throw Error("Invalid Web Push key");
  return Buffer.concat([Buffer.from([4]), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]).toString("base64url");
}

const b64json = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");

interface CachedToken {
  value: string;
  issuedAt: number;
  exp: number;
}

export class VapidSigner {
  readonly publicKey: string;
  private cache = new Map<string, CachedToken>();

  constructor(
    private readonly key: KeyObject,
    private readonly subject: string,
    private readonly now: () => number = Date.now,
    private readonly ttlSeconds = VAPID_TOKEN_TTL_SECONDS,
  ) {
    if (!isValidVapidSubject(subject)) throw Error("Invalid Web Push contact");
    if (ttlSeconds <= 0 || ttlSeconds > 24 * 3600) throw Error("Invalid VAPID lifetime");
    this.publicKey = rawPublicKey(key);
  }

  /** `Authorization` header value for a request to `endpoint`. */
  authorization(endpoint: string): string {
    const aud = vapidAudience(endpoint);
    const now = Math.floor(this.now() / 1000);
    const cached = this.cache.get(aud);
    if (cached && now - cached.issuedAt < VAPID_REUSE_SECONDS && cached.exp - now > VAPID_REUSE_SECONDS) return cached.value;
    const exp = now + this.ttlSeconds;
    const input = b64json({ typ: "JWT", alg: "ES256" }) + "." + b64json({ aud, exp, sub: this.subject });
    const sig = sign("sha256", Buffer.from(input), { key: this.key, dsaEncoding: "ieee-p1363" });
    const value = "vapid t=" + input + "." + sig.toString("base64url") + ", k=" + this.publicKey;
    this.cache.delete(aud);
    this.cache.set(aud, { value, issuedAt: now, exp });
    while (this.cache.size > VAPID_CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
    return value;
  }
}
