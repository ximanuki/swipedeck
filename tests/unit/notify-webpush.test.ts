// #411 PR3: Web Push generalized — RFC 8291 encryption, VAPID audience per push service, endpoint
// allowlist (SSRF), state file v2 + v1 migration, sender (404/410 cleanup, 429 retry, stale,
// headers), test-notification API and origin rules. Nothing here reaches a real push service: every
// request goes to an injected `send`.
import { afterEach, describe, expect, test } from "bun:test";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp, type AppOptions } from "../../src/server/index";
import { ECE_MAX_PLAINTEXT_BYTES, ECE_RECORD_SIZE, encryptAes128gcm, EceInputError } from "../../src/server/notify/web-push/ece";
import { isPushEndpoint, PUSH_SERVICE_HOSTS, pushServiceOf } from "../../src/server/notify/web-push/endpoint-policy";
import { PUSH_FETCH_INIT, PUSH_RETRY_AFTER_MAX_MS, PUSH_STALE_AFTER, PUSH_TIMEOUT_MS, PUSH_TTL_SECONDS } from "../../src/server/notify/web-push/sender";
import { MAX_PUSH_SUBSCRIPTIONS, WebPushService } from "../../src/server/notify/web-push/service";
import { insideGitWorkTree, WebPushStore } from "../../src/server/notify/web-push/store";
import { VAPID_REUSE_SECONDS, VapidSigner } from "../../src/server/notify/web-push/vapid";
import type { NotifyDelivery } from "../../src/shared/notify";
import { browserKeys, decryptAes128gcm, type FakeBrowserKeys } from "./helpers/web-push";

const b64 = (s: string) => Buffer.from(s.replace(/\s+/g, ""), "base64url");
const subject = "mailto:operator@example.test";
const APPLE = "https://web.push.apple.com/QGuard-token_value";
const FCM = "https://fcm.googleapis.com/fcm/send/dummy:token";
const MOZ = "https://updates.push.services.mozilla.com/wpush/v2/gAAAAdummy";
const WNS = "https://wns2-par02p.notify.windows.com/w/?token=AwYAAAB%2bdummy%3d";

// ---------------------------------------------------------------------------------------------
// RFC 8291 (AC-U1..U3)
// ---------------------------------------------------------------------------------------------
describe("RFC 8291 aes128gcm (ece.ts)", () => {
  // Appendix A / Section 5 of RFC 8291, copied verbatim (public test values, raw bytes — no PEM).
  const plaintext = Buffer.from("When I grow up, I want to be a watermelon", "utf8");
  const asPrivate = b64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw");
  const asPublic = b64("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIg Dll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
  const uaPublic = b64("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcx aOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4");
  const salt = b64("DGv6ra1nlYgDCS1FRnbzlw");
  const authSecret = b64("BTBZMqHH6r4Tts7J_aSIgg");
  const expected = b64(`
    DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
    mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT
    pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN`);

  test("AC-U1: reproduces the RFC 8291 example byte for byte", () => {
    expect(Buffer.from(plaintext).toString("base64url")).toBe("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24");
    const out = encryptAes128gcm({ plaintext, uaPublic, authSecret }, { asPrivate, salt });
    // 86-octet header + 41 + delimiter + 16-octet tag. (The example's "Content-Length: 145" line is
    // one more than its own base64 body, which decodes to 144 octets.)
    expect(expected.length).toBe(144);
    expect(out.equals(expected)).toBe(true);
    // Appendix A ciphertext (after the 86-octet header).
    expect(out.subarray(86).equals(b64("8pfeW0KbunFT06SuDKoJH9Ql87S1QUrd irN6GcG7sFz1y1sqLgVi1VhjVkHsUoEs bI_0LpXMuGvnzQ"))).toBe(true);
  });

  test("AC-U2: header = salt(16) || rs(4) = 4096 || idlen(1) = 65 || keyid(65, 0x04…)", () => {
    const keys = browserKeys();
    const out = encryptAes128gcm({ plaintext: Buffer.from("{}"), uaPublic: b64(keys.p256dh), authSecret: b64(keys.auth) });
    expect(out.readUInt32BE(16)).toBe(0x00001000);
    expect(ECE_RECORD_SIZE).toBe(4096);
    expect(out[20]).toBe(65);
    expect(out[21]).toBe(0x04);
    // Fixed vector header: salt and the sender's public key in place.
    const fixed = encryptAes128gcm({ plaintext, uaPublic, authSecret }, { asPrivate, salt });
    expect(fixed.subarray(0, 16).equals(salt)).toBe(true);
    expect(fixed.subarray(21, 86).equals(asPublic)).toBe(true);
    // A fresh salt and sender key for every message.
    const again = encryptAes128gcm({ plaintext: Buffer.from("{}"), uaPublic: b64(keys.p256dh), authSecret: b64(keys.auth) });
    expect(again.subarray(0, 16).equals(out.subarray(0, 16))).toBe(false);
    expect(again.subarray(21, 86).equals(out.subarray(21, 86))).toBe(false);
  });

  test("AC-U3: payloads over 1 KB are refused before encryption; bad keys are refused", () => {
    const keys = browserKeys();
    const input = (n: number) => ({ plaintext: Buffer.alloc(n, 0x61), uaPublic: b64(keys.p256dh), authSecret: b64(keys.auth) });
    expect(ECE_MAX_PLAINTEXT_BYTES).toBe(1024);
    expect(decryptAes128gcm(encryptAes128gcm(input(1024)), keys).length).toBe(1024);
    expect(() => encryptAes128gcm(input(1025))).toThrow(EceInputError);
    expect(() => encryptAes128gcm({ ...input(1), uaPublic: Buffer.alloc(65, 4) })).toThrow(EceInputError);
    expect(() => encryptAes128gcm({ ...input(1), uaPublic: Buffer.alloc(64, 4) })).toThrow(EceInputError);
    expect(() => encryptAes128gcm({ ...input(1), authSecret: Buffer.alloc(15) })).toThrow(EceInputError);
  });

  test("round trip with random keys through an RFC receiver", () => {
    for (let i = 0; i < 20; i++) {
      const keys = browserKeys();
      const msg = Buffer.from(JSON.stringify({ v: 1, kind: "chat", text: "返信の書き出し ".repeat(i) }));
      const out = encryptAes128gcm({ plaintext: msg, uaPublic: b64(keys.p256dh), authSecret: b64(keys.auth) });
      expect(decryptAes128gcm(out, keys).equals(msg)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// VAPID (AC-U4, AC-U5)
// ---------------------------------------------------------------------------------------------
describe("VAPID (vapid.ts)", () => {
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
  const parse = (header: string) => {
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header)!;
    return { m, head: JSON.parse(b64(m[1]!).toString()), claims: JSON.parse(b64(m[2]!).toString()), pub: b64(m[4]!) };
  };

  test("AC-U4: ES256 JWT, aud = the endpoint's origin for Apple / FCM / Mozilla / WNS, exp ≤ 24 h, P1363 signature", () => {
    const now = 1_900_000_000_000;
    const signer = new VapidSigner(key, subject, () => now);
    for (const [endpoint, aud] of [
      [APPLE, "https://web.push.apple.com"],
      [FCM, "https://fcm.googleapis.com"],
      [MOZ, "https://updates.push.services.mozilla.com"],
      [WNS, "https://wns2-par02p.notify.windows.com"],
    ] as const) {
      const { m, head, claims, pub } = parse(signer.authorization(endpoint));
      expect(head).toEqual({ typ: "JWT", alg: "ES256" });
      expect(claims.aud).toBe(aud);
      expect(claims.sub).toBe(subject);
      expect(claims.exp - now / 1000).toBeGreaterThan(0);
      expect(claims.exp - now / 1000).toBeLessThanOrEqual(24 * 3600);
      const sig = b64(m[3]!);
      expect(sig.length).toBe(64);
      expect(pub.length).toBe(65);
      expect(pub[0]).toBe(4);
      const pk = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") } });
      expect(verify("sha256", Buffer.from(m[1] + "." + m[2]), { key: pk, dsaEncoding: "ieee-p1363" }, sig)).toBe(true);
    }
  });

  test("AC-U5: reused per audience, re-issued after an hour or once less than an hour of lifetime is left", () => {
    let now = 1_900_000_000_000;
    const signer = new VapidSigner(key, subject, () => now);
    const a = signer.authorization(APPLE);
    const f = signer.authorization(FCM);
    expect(f).not.toBe(a);
    now += (VAPID_REUSE_SECONDS - 1) * 1000;
    expect(signer.authorization(APPLE)).toBe(a);
    now += 1000;
    expect(signer.authorization(APPLE)).not.toBe(a);
    // A short-lived token (1.5 h) is replaced once less than an hour remains (after 31 min).
    let t = 1_900_000_000_000;
    const short = new VapidSigner(key, subject, () => t, 5400);
    const first = short.authorization(APPLE);
    t += 29 * 60_000;
    expect(short.authorization(APPLE)).toBe(first);
    t += 2 * 60_000;
    const second = short.authorization(APPLE);
    expect(second).not.toBe(first);
    expect(parse(second).claims.exp).toBe(t / 1000 + 5400);
    expect(() => new VapidSigner(key, subject, () => t, 25 * 3600)).toThrow();
    for (const bad of ["", "operator@example.test", "http://example.test", "mailto:", "https://u:p@example.test"]) {
      expect(() => new VapidSigner(key, bad)).toThrow();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Endpoint policy (AC-U6, AC-U7, AC-S1)
// ---------------------------------------------------------------------------------------------
describe("Push endpoint allowlist (SSRF)", () => {
  test("AC-U6: the four push services are accepted", () => {
    expect(pushServiceOf(APPLE)).toBe("apple");
    expect(pushServiceOf(FCM)).toBe("fcm");
    expect(pushServiceOf(MOZ)).toBe("mozilla");
    expect(pushServiceOf(WNS)).toBe("wns");
    expect(pushServiceOf("https://db5p.notify.windows.com/w/?token=abc")).toBe("wns");
  });

  test("AC-U7: refusal table", () => {
    const refused: Array<[string, unknown]> = [
      ["http", "http://fcm.googleapis.com/fcm/send/x"],
      ["suffix host", "https://web.push.apple.com.evil.example/token"],
      ["host in path", "https://evil.example/web.push.apple.com/token"],
      ["userinfo", "https://user:pw@fcm.googleapis.com/fcm/send/x"],
      ["port", "https://fcm.googleapis.com:8443/fcm/send/x"],
      ["default port spelled", "https://fcm.googleapis.com:443/fcm/send/x"],
      ["IPv4", "https://127.0.0.1/fcm/send/x"],
      ["IPv6", "https://[::1]/fcm/send/x"],
      ["localhost", "https://localhost/fcm/send/x"],
      ["double slash", "https://fcm.googleapis.com//double"],
      ["control char", "https://fcm.googleapis.com/fcm/send/a\u0001b"],
      ["newline", "https://fcm.googleapis.com/fcm/send/a\nb"],
      ["space", "https://fcm.googleapis.com/fcm/send/a b"],
      ["non-ASCII", "https://fcm.googleapis.com/fcm/send/ä"],
      ["bare WNS", "https://notify.windows.com/w/?token=x"],
      ["two-label WNS", "https://a.b.notify.windows.com/w/?token=x"],
      ["not canonical (case)", "https://FCM.googleapis.com/fcm/send/x"],
      ["not canonical (dot segment)", "https://fcm.googleapis.com/fcm/../send/x"],
      ["encoded slash", "https://fcm.googleapis.com/fcm/send/a%2Fb"],
      ["encoded backslash", "https://fcm.googleapis.com/fcm/send/a%5cb"],
      ["double encoding", "https://fcm.googleapis.com/fcm/send/a%252Fb"],
      ["query outside WNS", "https://fcm.googleapis.com/fcm/send/x?y=1"],
      ["fragment", "https://fcm.googleapis.com/fcm/send/x#y"],
      ["empty path", "https://web.push.apple.com/"],
      ["no path", "https://web.push.apple.com"],
      ["other service", "https://push.example.net/push/x"],
      ["too long", "https://fcm.googleapis.com/fcm/send/" + "a".repeat(2048)],
      ["not a string", 42],
      ["null", null],
    ];
    for (const [why, value] of refused) expect([why, isPushEndpoint(value)]).toEqual([why, false]);
  });

  test("AC-S1: the allowlist is one constant, not read from the environment or a file", () => {
    expect(PUSH_SERVICE_HOSTS.exact).toEqual(["web.push.apple.com", "fcm.googleapis.com", "updates.push.services.mozilla.com"]);
    expect(PUSH_SERVICE_HOSTS.suffix).toEqual([".notify.windows.com"]);
    const src = readFileSync(resolve(import.meta.dir, "../../src/server/notify/web-push/endpoint-policy.ts"), "utf8");
    expect(src).not.toMatch(/process\.env|readFileSync|Bun\.env/);
  });
});

// ---------------------------------------------------------------------------------------------
// Store (AC-U9..U14)
// ---------------------------------------------------------------------------------------------
describe("web-push-state (store v2, v1 migration)", () => {
  const dirs: string[] = [];
  const tmp = () => {
    const d = mkdtempSync(join(tmpdir(), "sd-push-store-"));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const posix = process.platform !== "win32";

  test("AC-U9: first start creates the file 0600 in a 0700 directory", () => {
    const dir = join(tmp(), "data");
    const path = join(dir, "web-push-state");
    const svc = new WebPushService({ subject, path }, () => {});
    expect(existsSync(path)).toBe(true);
    if (posix) {
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    }
    const data = JSON.parse(readFileSync(path, "utf8"));
    expect(data.v).toBe(2);
    expect(data.subscriptions).toEqual([]);
    svc.dispose();
  });

  test("AC-U10: a 0644 file or a symlink disables Web Push at start, with a log free of secrets", () => {
    const dir = tmp();
    const path = join(dir, "web-push-state");
    new WebPushService({ subject, path }, () => {}).register({ endpoint: APPLE });
    const keyPem = JSON.parse(readFileSync(path, "utf8")).privateKey as string;
    const logs: string[] = [];
    const app = (p: string) =>
      createApp({ providers: "inbox", token: "t", inboxStorePath: null, lexiconPath: null, historyStorePath: null, mediaPolicy: { roots: [], denied: [] }, webPush: { subject, path: p }, log: (s) => logs.push(s) });
    if (posix) {
      chmodSync(path, 0o644);
      expect(app(path).webPush).toBeNull();
      expect(logs.join("\n")).toContain("[web-push] unavailable");
      chmodSync(path, 0o600);
    }
    const link = join(dir, "linked-state");
    symlinkSync(path, link);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(app(link).webPush).toBeNull();
    const all = logs.join("\n");
    expect(all).not.toContain(APPLE);
    expect(all).not.toContain("PRIVATE KEY");
    expect(all).not.toContain(keyPem.split("\n")[1]!);
    expect(app(path).webPush).not.toBeNull();
  });

  test("AC-U11: a v1 file migrates to v2 with the same key; v1 devices stay payload-free", async () => {
    const dir = tmp();
    const path = join(dir, "web-push-state");
    const pem = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
    const other = "https://web.push.apple.com/second-device";
    writeFileSync(path, JSON.stringify({ privateKey: pem, endpoints: [APPLE, other] }), { mode: 0o600 });
    const expectedPub = (() => {
      const { x, y } = createPublicKey(pem).export({ format: "jwk" });
      return Buffer.concat([Buffer.from([4]), b64(x!), b64(y!)]).toString("base64url");
    })();
    const requests: Request[] = [];
    const svc = new WebPushService({ subject, path, send: async (r) => (requests.push(r), new Response(null, { status: 201 })) }, () => {});
    expect(svc.publicKey).toBe(expectedPub);
    const data = JSON.parse(readFileSync(path, "utf8"));
    expect(data.v).toBe(2);
    expect(data.privateKey).toBe(pem);
    expect(data.subscriptions.map((s: any) => s.endpoint)).toEqual([APPLE, other]);
    for (const s of data.subscriptions) {
      expect(s.keys).toBeUndefined();
      expect(s.kinds).toEqual(["card"]);
      expect(s.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    }
    if (posix) expect(statSync(path).mode & 0o777).toBe(0o600);
    // v1 devices get cards only, without a body.
    expect(svc.targets().every((t) => t.kinds.join() === "card")).toBe(true);
    const id = svc.targets()[0]!.id;
    await svc.deliver(id, card("inbox:abc"));
    expect(requests.length).toBe(1);
    expect(await requests[0]!.text()).toBe("");
    expect(requests[0]!.headers.get("Content-Encoding")).toBeNull();
    // Restart: still the same key and ids (the migration happened once).
    const again = new WebPushService({ subject, path }, () => {});
    expect(again.publicKey).toBe(expectedPub);
    expect(again.targets().map((t) => t.id)).toEqual(svc.targets().map((t) => t.id));
  });

  test("AC-U12: re-registering with keys upgrades the same entry; the count does not grow", () => {
    const svc = new WebPushService({ subject, path: null }, () => {});
    const v1 = svc.register({ endpoint: APPLE });
    const k = browserKeys();
    const v2 = svc.register({ endpoint: APPLE, keys: { p256dh: k.p256dh, auth: k.auth }, platform: "ios-pwa" });
    expect(v2.id).toBe(v1.id);
    expect(svc.size).toBe(1);
    expect(svc.targets()[0]!.kinds).toEqual(["card", "chat"]);
    // An old cached page (v1 body) does not drop the keys again.
    svc.register({ endpoint: APPLE });
    expect(svc.targets()[0]!.kinds).toEqual(["card", "chat"]);
    const k2 = browserKeys();
    expect(svc.register({ endpoint: APPLE, keys: { p256dh: k2.p256dh, auth: k2.auth } }).id).toBe(v1.id);
    expect(svc.size).toBe(1);
  });

  test("AC-U13: the 33rd device gets 409 too_many_devices and the 32 stay", async () => {
    const dir = tmp();
    const path = join(dir, "web-push-state");
    const app = fixture({ webPush: { subject, path } });
    const key = app.webPush!.publicKey;
    expect(MAX_PUSH_SUBSCRIPTIONS).toBe(32);
    for (let i = 0; i < 32; i++) expect((await app.fetch(enroll({ enabled: true, key, endpoint: `${APPLE}-${i}` }))).status).toBe(200);
    const before = readFileSync(path, "utf8");
    const res = await app.fetch(enroll({ enabled: true, key, endpoint: `${APPLE}-extra` }));
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).code).toBe("too_many_devices");
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(app.webPush!.size).toBe(32);
  });

  test("AC-U14: a data directory inside a git work tree disables Web Push with a warning", () => {
    // A throwaway work tree (a `.git` folder is all the check looks for), so this also passes from a
    // release archive without `.git` (EVAL_411_PR3 P2-9).
    const repo = tmp();
    mkdirSync(join(repo, ".git"));
    expect(insideGitWorkTree(repo)).toBe(true);
    const inside = join(repo, "tmp", "push-hygiene-" + process.pid);
    const saved = process.env.SWIPEDECK_DATA_DIR;
    const logs: string[] = [];
    try {
      process.env.SWIPEDECK_DATA_DIR = inside;
      const app = createApp({ providers: "inbox", token: "t", inboxStorePath: null, lexiconPath: null, historyStorePath: null, mediaPolicy: { roots: [], denied: [] }, webPush: { subject }, log: (s) => logs.push(s) });
      expect(app.webPush).toBeNull();
      expect(logs.join("\n")).toContain("[web-push] disabled: the data directory is inside a git work tree");
      expect(existsSync(join(inside, "web-push-state"))).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.SWIPEDECK_DATA_DIR;
      else process.env.SWIPEDECK_DATA_DIR = saved;
      rmSync(inside, { recursive: true, force: true });
    }
    expect(insideGitWorkTree(tmp())).toBe(false);
  });

  test("P2-5: a data directory that is a symbolic link into a work tree is refused too", () => {
    const repo = tmp();
    mkdirSync(join(repo, ".git"));
    mkdirSync(join(repo, "data"));
    const outside = tmp();
    const link = join(outside, "swipedeck-data");
    symlinkSync(join(repo, "data"), link);
    expect(insideGitWorkTree(link)).toBe(true);
    // A not-yet-created folder under the link resolves through it as well.
    expect(insideGitWorkTree(join(link, "later", "deeper"))).toBe(true);
    const saved = process.env.SWIPEDECK_DATA_DIR;
    const logs: string[] = [];
    try {
      process.env.SWIPEDECK_DATA_DIR = link;
      const app = createApp({ providers: "inbox", token: "t", inboxStorePath: null, lexiconPath: null, historyStorePath: null, mediaPolicy: { roots: [], denied: [] }, webPush: { subject }, log: (s) => logs.push(s) });
      expect(app.webPush).toBeNull();
      expect(logs.join("\n")).toContain("[web-push] disabled: the data directory is inside a git work tree");
      expect(existsSync(join(repo, "data", "web-push-state"))).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.SWIPEDECK_DATA_DIR;
      else process.env.SWIPEDECK_DATA_DIR = saved;
    }
    expect(insideGitWorkTree(outside)).toBe(false);
  });

  test("P2-7: a tampered entry (unknown field, foreign endpoint, duplicate) is left out; the others keep working", () => {
    const dir = tmp();
    const path = join(dir, "web-push-state");
    const first = new WebPushService({ subject, path }, () => {});
    first.register({ endpoint: APPLE });
    first.register({ endpoint: APPLE + "-2" });
    const good = JSON.parse(readFileSync(path, "utf8"));
    const [a, b] = good.subscriptions;
    const write = (data: unknown) => writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
    for (const bad of [
      { ...b, endpoint: "https://evil.example/x" },
      { ...b, extra: 1 },
      { ...b, endpoint: APPLE + "%2Fx" },
      a, // duplicate id and endpoint
      "not an object",
    ]) {
      write({ ...good, subscriptions: [a, bad] });
      const written = readFileSync(path, "utf8");
      const logs: string[] = [];
      const svc = new WebPushService({ subject, path }, (l) => logs.push(l));
      expect(svc.size).toBe(1);
      expect(logs.join("\n")).toContain("[web-push] ignored 1 unusable saved device(s)");
      expect(logs.join("\n")).not.toContain("evil.example");
      // Reading does not rewrite the file; the next change does, without the bad entry.
      expect(readFileSync(path, "utf8")).toBe(written);
      svc.register({ endpoint: APPLE + "-3" });
      const saved = JSON.parse(readFileSync(path, "utf8")).subscriptions as Array<{ endpoint: string }>;
      expect(saved.map((x) => x.endpoint)).toEqual([APPLE, APPLE + "-3"]);
      write(good);
    }
    // Over the device limit: the first MAX_PUSH_SUBSCRIPTIONS are kept.
    const many = Array.from({ length: MAX_PUSH_SUBSCRIPTIONS + 2 }, (_, i) => ({ ...a, id: a.id.slice(0, -2) + String(i).padStart(2, "0"), endpoint: `${APPLE}-m${i}` }));
    write({ ...good, subscriptions: many });
    expect(new WebPushStore(path).list().length).toBe(MAX_PUSH_SUBSCRIPTIONS);
    expect(new WebPushStore(path).dropped).toBe(2);
    // The file as a whole is still refused when it cannot be read as a state file.
    for (const broken of [{ ...good, v: 3 }, { ...good, subscriptions: "x" }, { ...good, privateKey: "x" }]) {
      write(broken);
      expect(() => new WebPushStore(path)).toThrow();
    }
  });

  test("P2-7: a v1 file with one endpoint today's policy refuses still migrates the others", () => {
    const dir = tmp();
    const path = join(dir, "web-push-state");
    new WebPushService({ subject, path }, () => {});
    const { privateKey } = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ privateKey, endpoints: [APPLE, APPLE + "%2Fx", APPLE, "https://evil.example/x"] }), { mode: 0o600 });
    const logs: string[] = [];
    const svc = new WebPushService({ subject, path }, (l) => logs.push(l));
    expect(svc.size).toBe(1);
    expect(logs.join("\n")).toContain("[web-push] ignored 3 unusable saved device(s)");
    const saved = JSON.parse(readFileSync(path, "utf8"));
    expect(saved.v).toBe(2);
    expect(saved.subscriptions.map((s: { endpoint: string }) => s.endpoint)).toEqual([APPLE]);
  });
});

// ---------------------------------------------------------------------------------------------
// Sender (AC-U8, AC-U15..U20)
// ---------------------------------------------------------------------------------------------
const card = (cardId: string, urgent = false): NotifyDelivery => ({
  payload: { v: 1, kind: "card", count: 1, badge: 2, urgent, cardId, agent: "Forge", title: "本番に反映してよいですか" },
  topic: "card",
  urgency: urgent ? "high" : "normal",
  tag: `card:${cardId}`,
  path: "/",
});
const chat = (): NotifyDelivery => ({
  payload: { v: 1, kind: "chat", count: 1, badge: 2, agent: "Forge", channel: "a".repeat(32), text: "返信の書き出し" },
  topic: "chat",
  urgency: "normal",
  tag: "chat:" + "a".repeat(32),
  path: "/",
});

function harness(respond: (r: Request, n: number) => Response | Promise<Response>, extra: { now?: () => number } = {}) {
  const requests: Request[] = [];
  const logs: string[] = [];
  const sleeps: number[] = [];
  // A clock of its own that a sleep moves on: with the real clock, a millisecond passing between
  // setting a hold and reading it made the expected 1000 ms sleep come out as 999 (flaky on CI).
  let clock = Date.now();
  const svc = new WebPushService(
    {
      subject,
      path: null,
      now: extra.now ?? (() => clock),
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      send: async (r) => {
        requests.push(r);
        return respond(r, requests.length);
      },
    },
    (s) => logs.push(s),
  );
  const add = (endpoint: string, keys: FakeBrowserKeys | null = browserKeys()) => ({
    keys,
    id: svc.register({ endpoint, ...(keys ? { keys: { p256dh: keys.p256dh, auth: keys.auth } } : {}) }).id,
  });
  return { svc, requests, logs, sleeps, add };
}

describe("Sender", () => {
  test("AC-U8: POST with redirect error, credentials omit and a 10 s timeout", async () => {
    const h = harness(() => new Response(null, { status: 201 }));
    const { id } = h.add(FCM);
    await h.svc.deliver(id, card("inbox:a"));
    const r = h.requests[0]!;
    expect(r.method).toBe("POST");
    expect(r.redirect).toBe("error");
    // Bun's Request does not keep `credentials`; the init every request is built from is checked.
    expect(PUSH_FETCH_INIT).toEqual({ method: "POST", redirect: "error", credentials: "omit" });
    expect(PUSH_TIMEOUT_MS).toBe(10_000);
    expect(r.signal).toBeDefined();
    expect(r.signal.aborted).toBe(false);
    const src = readFileSync(resolve(import.meta.dir, "../../src/server/notify/web-push/sender.ts"), "utf8");
    expect(src).toContain("AbortSignal.timeout(PUSH_TIMEOUT_MS)");
  });

  test("AC-U15: 404 / 410 remove only that subscription, also from the file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-push-410-"));
    try {
      const path = join(dir, "web-push-state");
      const gone = new Set([FCM, MOZ]);
      const svc = new WebPushService({ subject, path, send: async (r) => new Response(null, { status: gone.has(r.url) ? (r.url === FCM ? 404 : 410) : 201 }) }, () => {});
      const ids = [APPLE, FCM, MOZ].map((endpoint) => svc.register({ endpoint }).id);
      for (const id of ids) await svc.deliver(id, card("inbox:a"));
      expect(svc.targets().map((t) => t.id)).toEqual([ids[0]!]);
      const file = readFileSync(path, "utf8");
      expect(file).toContain(APPLE);
      expect(file).not.toContain(FCM);
      expect(file).not.toContain(MOZ);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("AC-U16: 429 with Retry-After: 1 retries once, then drops (no third call)", async () => {
    const h = harness(() => new Response(null, { status: 429, headers: { "Retry-After": "1" } }));
    const { id } = h.add(APPLE);
    await h.svc.deliver(id, card("inbox:a"));
    expect(h.requests.length).toBe(2);
    expect(h.sleeps).toEqual([1000]);
    expect(h.svc.size).toBe(1);
    // 503 then 201: delivered on the retry. A Retry-After beyond the message's TTL is not waited for.
    const h2 = harness((_, n) => new Response(null, { status: n === 1 ? 503 : 201 }));
    const b = h2.add(APPLE);
    await h2.svc.deliver(b.id, card("inbox:a"));
    expect(h2.requests.length).toBe(2);
    const h3 = harness(() => new Response(null, { status: 429, headers: { "Retry-After": String(PUSH_RETRY_AFTER_MAX_MS / 1000 + 1) } }));
    const c = h3.add(APPLE);
    await h3.svc.deliver(c.id, card("inbox:a"));
    expect(h3.requests.length).toBe(1);
    expect(h3.sleeps).toEqual([]);
  });

  test("P2-1: a long Retry-After holds the device; the message and later ones go out when it ends", async () => {
    let n = 0;
    const h = harness(() => new Response(null, { status: ++n === 1 ? 429 : 201, headers: n === 1 ? { "Retry-After": "3600" } : {} }));
    const { id, keys } = h.add(APPLE);
    const first = h.svc.deliver(id, card("inbox:1"));
    // A chat arriving during the hold waits for it instead of going out at once.
    void h.svc.deliver(id, chat());
    await first;
    expect(h.sleeps).toEqual([3_600_000]);
    expect(h.requests.length).toBe(3);
    const bodies = await Promise.all(h.requests.map(async (r) => JSON.parse(decryptAes128gcm(new Uint8Array(await r.arrayBuffer()), keys!).toString())));
    expect(bodies.map((p) => p.cardId ?? p.kind)).toEqual(["inbox:1", "chat", "inbox:1"]);
  });

  test("R2 R-1: a second 429 still holds the device for its Retry-After", async () => {
    let cards = 0;
    const h = harness((r) => {
      const busy = r.headers.get("Topic") === "card" && ++cards <= 2;
      return new Response(null, { status: busy ? 429 : 201, headers: busy ? { "Retry-After": "3600" } : {} });
    });
    const { id } = h.add(APPLE);
    const first = h.svc.deliver(id, card("inbox:1"));
    void h.svc.deliver(id, chat());
    await first;
    // card 429 → hold → chat 201 → card retry 429: the message is dropped, the hold stays.
    expect(h.requests.map((r) => r.headers.get("Topic"))).toEqual(["card", "chat", "card"]);
    expect(h.sleeps.length).toBe(1);
    await h.svc.deliver(id, card("inbox:2"));
    expect(h.sleeps.length).toBe(2);
    expect(h.sleeps[1]).toBeGreaterThan(3_590_000);
    expect(h.requests.length).toBe(4);
  });

  test("R2 R-1: a Retry-After beyond a message's lifetime drops it but holds the device for at most the TTL", async () => {
    let n = 0;
    const h = harness(() => new Response(null, { status: ++n === 1 ? 503 : 201, headers: n === 1 ? { "Retry-After": "90000" } : {} }));
    const { id } = h.add(APPLE);
    await h.svc.deliver(id, card("inbox:1"));
    expect(h.requests.length).toBe(1);
    await h.svc.deliver(id, chat());
    expect(h.requests.length).toBe(2);
    expect(h.sleeps.length).toBe(1);
    expect(h.sleeps[0]).toBeLessThanOrEqual(PUSH_RETRY_AFTER_MAX_MS);
    expect(h.sleeps[0]).toBeGreaterThan(PUSH_RETRY_AFTER_MAX_MS - 10_000);
  });

  test("P2-1: a thrown send (network error, timeout) is tried once more, never a third time", async () => {
    const h = harness(() => {
      throw new Error("ECONNRESET https://web.push.apple.com/secret-capability");
    });
    const { id } = h.add(APPLE);
    await h.svc.deliver(id, card("inbox:1"));
    expect(h.requests.length).toBe(2);
    expect(h.sleeps).toEqual([1000]);
    expect(h.logs.join("\n")).not.toContain("secret-capability");
  });

  test("P2-2: replacing an unsent urgent question keeps Urgency: high", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const h = harness(async (_r, n) => {
      if (n === 1) await gate;
      return new Response(null, { status: 201 });
    });
    const { id, keys } = h.add(APPLE);
    void h.svc.deliver(id, chat());
    await Bun.sleep(1);
    void h.svc.deliver(id, card("inbox:urgent", true));
    void h.svc.deliver(id, card("inbox:normal"));
    release();
    await h.svc.idle();
    expect(h.requests.length).toBe(2);
    const last = h.requests[1]!;
    expect(last.headers.get("Urgency")).toBe("high");
    expect(JSON.parse(decryptAes128gcm(new Uint8Array(await last.arrayBuffer()), keys!).toString()).cardId).toBe("inbox:normal");
  });

  test("P2-3: a message queued as a device queue finishes is still sent", async () => {
    const h = harness(() => new Response(null, { status: 201 }));
    const { id } = h.add(APPLE);
    for (let gap = 0; gap < 12; gap++) {
      const before = h.requests.length;
      const running = h.svc.deliver(id, card(`inbox:a${gap}`));
      // Enqueue again after `gap` microtask turns: some land while the drain loop is ending.
      for (let i = 0; i < gap; i++) await Promise.resolve();
      const late = h.svc.deliver(id, chat());
      await Promise.all([running, late]);
      await h.svc.idle();
      expect(h.requests.length - before).toBe(2);
    }
  });

  test("AC-U17: three 400/401/403 in a row mark the device stale; the API reports it; new keys clear it", async () => {
    let status = 403;
    const app = fixture({ webPush: { subject, path: null, send: async () => new Response(null, { status }) } });
    const keys = browserKeys();
    const body = { enabled: true, key: app.webPush!.publicKey, subscription: { endpoint: FCM, keys: { p256dh: keys.p256dh, auth: keys.auth } } };
    const first = (await (await app.fetch(enroll(body))).json()) as any;
    expect(first).toEqual({ ok: true, id: first.id, stale: false });
    for (const s of [403, 401]) {
      status = s;
      await app.webPush!.deliver(first.id, card("inbox:a"));
    }
    expect(app.webPush!.isStale(first.id)).toBe(false);
    status = 400;
    await app.webPush!.deliver(first.id, card("inbox:a"));
    expect(PUSH_STALE_AFTER).toBe(3);
    expect(app.webPush!.isStale(first.id)).toBe(true);
    // The page's reconcile (on every /api/health) re-sends the same subscription and learns it.
    expect(((await (await app.fetch(enroll(body))).json()) as any).stale).toBe(true);
    // A new browser subscription (new keys) is a fresh start.
    const fresh = browserKeys();
    const renewed = (await (await app.fetch(enroll({ ...body, subscription: { endpoint: FCM, keys: { p256dh: fresh.p256dh, auth: fresh.auth } } }))).json()) as any;
    expect(renewed).toEqual({ ok: true, id: first.id, stale: false });
    // A success also clears the streak.
    status = 403;
    await app.webPush!.deliver(first.id, card("inbox:a"));
    await app.webPush!.deliver(first.id, card("inbox:a"));
    status = 201;
    await app.webPush!.deliver(first.id, card("inbox:a"));
    status = 403;
    await app.webPush!.deliver(first.id, card("inbox:a"));
    expect(app.webPush!.isStale(first.id)).toBe(false);
  });

  test("AC-U18: no failure log contains the endpoint, Authorization, p256dh or auth", async () => {
    const outcomes: Array<() => Response> = [
      () => { throw Error(`fetch failed for ${FCM}`); },
      () => new Response("detail " + FCM, { status: 403 }),
      () => new Response(null, { status: 413 }),
      () => new Response(null, { status: 500 }),
      () => new Response(null, { status: 418 }),
      () => new Response(null, { status: 410 }),
    ];
    let auth = "";
    const h = harness((r, n) => {
      auth = r.headers.get("Authorization")!;
      return outcomes[Math.min(n - 1, outcomes.length - 1)]!();
    });
    const { id, keys } = h.add(FCM);
    for (let i = 0; i < outcomes.length; i++) await h.svc.deliver(id, card("inbox:a"));
    expect(h.logs.length).toBeGreaterThan(3);
    const all = h.logs.join("\n");
    for (const secret of [FCM, "dummy:token", auth, auth.split("t=")[1]!.split(",")[0]!, keys!.p256dh, keys!.auth]) {
      expect(all.includes(secret)).toBe(false);
    }
    expect(all).toContain("[web-push] rejected (HTTP 403)");
    expect(all).toContain("[web-push] payload rejected (HTTP 413)");
  });

  test("AC-U19: Topic / TTL / Urgency / encoding headers; the body decrypts to the delivery payload", async () => {
    const h = harness(() => new Response(null, { status: 201 }));
    const { id, keys } = h.add(MOZ);
    await h.svc.deliver(id, card("orca:Forge:12", true));
    await h.svc.deliver(id, card("inbox:b"));
    await h.svc.deliver(id, chat());
    const [urgent, normal, reply] = h.requests;
    expect(PUSH_TTL_SECONDS).toBe(86400);
    for (const r of h.requests) {
      expect(r.headers.get("TTL")).toBe("86400");
      expect(r.headers.get("Content-Encoding")).toBe("aes128gcm");
      expect(r.headers.get("Content-Type")).toBe("application/octet-stream");
      expect(r.headers.get("Authorization")).toMatch(/^vapid t=[^ ]+, k=[A-Za-z0-9_-]{87}$/);
    }
    expect(urgent!.headers.get("Topic")).toBe("card");
    expect(urgent!.headers.get("Urgency")).toBe("high");
    expect(normal!.headers.get("Urgency")).toBe("normal");
    expect(reply!.headers.get("Topic")).toBe("chat");
    expect(reply!.headers.get("Urgency")).toBe("normal");
    const decoded = JSON.parse(decryptAes128gcm(new Uint8Array(await urgent!.arrayBuffer()), keys!).toString());
    expect(decoded).toEqual(card("orca:Forge:12", true).payload);
  });

  test("a newer message of the same topic replaces one not yet sent; devices are independent", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const h = harness(async (r, n) => {
      if (n === 1) await gate;
      return new Response(null, { status: 201 });
    });
    const a = h.add(APPLE);
    const b = h.add(FCM);
    void h.svc.deliver(a.id, card("inbox:1"));
    await Bun.sleep(1);
    void h.svc.deliver(a.id, card("inbox:2"));
    void h.svc.deliver(a.id, card("inbox:3"));
    void h.svc.deliver(a.id, chat());
    await h.svc.deliver(b.id, card("inbox:9"));
    expect(h.requests.map((r) => r.url)).toEqual([APPLE, FCM]);
    release();
    await h.svc.idle();
    const bodies = await Promise.all(h.requests.slice(2).map(async (r) => JSON.parse(decryptAes128gcm(new Uint8Array(await r.arrayBuffer()), a.keys!).toString())));
    expect(bodies.map((p) => p.cardId ?? p.kind)).toEqual(["inbox:3", "chat"]);
  });

  test("AC-U20: a hanging push service never delays POST /api/inbox/asks", async () => {
    const app = fixture({ webPush: { subject, path: null, send: () => new Promise<Response>(() => {}) } });
    app.webPush!.register({ endpoint: APPLE });
    const started = performance.now();
    const res = await app.fetch(
      new Request(ORIGIN + "/api/inbox/asks", {
        method: "POST",
        headers: { host: HOST, authorization: "Bearer " + INBOX_TOKEN, "content-type": "application/json" },
        body: JSON.stringify({ agent: "Forge", title: "t", question: "q?", options: [{ label: "A" }, { label: "B" }] }),
      }),
    );
    expect(res.ok).toBe(true);
    await Bun.sleep(20); // the hub window closes and the hanging send starts
    const res2 = await app.fetch(
      new Request(ORIGIN + "/api/inbox/asks", {
        method: "POST",
        headers: { host: HOST, authorization: "Bearer " + INBOX_TOKEN, "content-type": "application/json" },
        body: JSON.stringify({ agent: "Forge", title: "t2", question: "q?", options: [{ label: "A" }, { label: "B" }] }),
      }),
    );
    expect(res2.ok).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
    app.webPush!.dispose();
  });
});

// ---------------------------------------------------------------------------------------------
// HTTP API (AC-U31..U33, AC-S2, AC-S3)
// ---------------------------------------------------------------------------------------------
const HOST = "phone.example.test";
const ORIGIN = "https://" + HOST;
const INBOX_TOKEN = "inbox-credential-for-the-isolated-tests-0001";
function fixture(over: AppOptions = {}) {
  return createApp({
    providers: "inbox",
    token: "csrf-token",
    inboxToken: INBOX_TOKEN,
    inboxStorePath: null,
    lexiconPath: null,
    historyStorePath: null,
    chatReadStatePath: null,
    publicUrl: ORIGIN,
    allowedHosts: [HOST, "127.0.0.1", "localhost", "192.168.1.20"],
    mediaPolicy: { roots: [], denied: [] },
    notifyCoalesceMs: 0,
    log: () => {},
    ...over,
  });
}
function enroll(body: unknown, headers: Record<string, string> = {}, path = "/api/web-push") {
  return new Request(ORIGIN + path, {
    method: "POST",
    headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", "X-SwipeDeck-Token": "csrf-token", ...headers },
    body: JSON.stringify(body),
  });
}

describe("API", () => {
  test("AC-U31: origin, CSRF, key and body versions for POST /api/web-push", async () => {
    expect((await fixture().fetch(enroll({ enabled: true, endpoint: APPLE }))).status).toBe(404);
    const app = fixture({ webPush: { subject, path: null } });
    const key = app.webPush!.publicKey;
    const k = browserKeys();
    const v2 = { enabled: true, key, subscription: { endpoint: FCM, keys: { p256dh: k.p256dh, auth: k.auth } } };
    const status = async (body: unknown, headers: Record<string, string> = {}) => (await app.fetch(enroll(body, headers))).status;
    expect(await status(v2, { "X-SwipeDeck-Token": "" })).toBe(403);
    expect(await status(v2, { origin: "https://evil.example.test" })).toBe(403);
    expect(await status(v2, { origin: "http://192.168.1.20:4177", host: "192.168.1.20:4177" })).toBe(403);
    expect(await status(v2, { origin: "http://phone.example.test" })).toBe(403);
    expect(await status(v2)).toBe(200);
    expect(await status(v2, { origin: "http://localhost:4177", host: "localhost:4177" })).toBe(200);
    expect(await status(v2, { origin: "http://127.0.0.1:4177", host: "127.0.0.1:4177" })).toBe(200);
    expect(await status({ ...v2, key: "stale-key" })).toBe(409);
    expect(((await (await app.fetch(enroll({ ...v2, key: "x" }))).json()) as any).code).toBe("push_key_changed");
    // v1 body (first iPhone release) still accepted.
    expect(await status({ enabled: true, key, endpoint: APPLE })).toBe(200);
    // Bad keys / kinds / endpoints.
    expect(await status({ ...v2, subscription: { endpoint: FCM, keys: { p256dh: "AAAA", auth: k.auth } } })).toBe(400);
    expect(await status({ ...v2, subscription: { endpoint: FCM, keys: { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: k.auth } } })).toBe(400);
    expect(await status({ ...v2, subscription: { endpoint: FCM, keys: { p256dh: k.p256dh, auth: "short" } } })).toBe(400);
    expect(await status({ ...v2, subscription: { endpoint: FCM } })).toBe(400);
    expect(await status({ ...v2, kinds: ["card", "spam"] })).toBe(400);
    expect(await status({ ...v2, subscription: { ...v2.subscription, endpoint: "https://evil.example/x" } })).toBe(400);
    expect(app.webPush!.size).toBe(2);
    // Disable by endpoint (v1 and v2 bodies).
    expect(await status({ enabled: false, endpoint: APPLE })).toBe(200);
    expect(await status({ enabled: false, subscription: { endpoint: FCM } })).toBe(200);
    expect(app.webPush!.size).toBe(0);
  });

  test("AC-U32 / AC-S2: /api/health carries only the 65-byte public key; responses never echo secrets", async () => {
    const off = (await (await fixture().fetch(new Request(ORIGIN + "/api/health", { headers: { host: HOST } }))).json()) as any;
    expect("webPushKey" in off).toBe(false);
    const app = fixture({ webPush: { subject, path: null } });
    const k = browserKeys();
    const body = { enabled: true, key: app.webPush!.publicKey, subscription: { endpoint: FCM, keys: { p256dh: k.p256dh, auth: k.auth } } };
    const texts = [
      await (await app.fetch(enroll(body))).text(),
      await (await app.fetch(enroll({ ...body, key: "old" }))).text(),
      await (await app.fetch(enroll({ ...body, kinds: ["x"] }))).text(),
      await (await app.fetch(enroll({ ...body, subscription: { endpoint: FCM, keys: { p256dh: k.p256dh, auth: "bad" } } }))).text(),
    ];
    const healthText = await (await app.fetch(new Request(ORIGIN + "/api/health", { headers: { host: HOST } }))).text();
    const health = JSON.parse(healthText);
    const pub = b64(health.webPushKey);
    expect(pub.length).toBe(65);
    expect(pub[0]).toBe(4);
    for (const t of [...texts, healthText]) {
      for (const secret of [FCM, k.p256dh, k.auth, "PRIVATE KEY", subject]) expect(t.includes(secret)).toBe(false);
    }
  });

  test("AC-U33 / AC-S3: /api/notify/test sends to the caller's device only; CSRF and Origin apply", async () => {
    const sent: string[] = [];
    const app = fixture({ webPush: { subject, path: null, send: async (r) => (sent.push(r.url), new Response(null, { status: 201 })) } });
    const ka = browserKeys();
    const kb = browserKeys();
    const a = app.webPush!.register({ endpoint: APPLE, keys: { p256dh: ka.p256dh, auth: ka.auth } }).id;
    app.webPush!.register({ endpoint: FCM, keys: { p256dh: kb.p256dh, auth: kb.auth } });
    const call = (body: unknown, headers: Record<string, string> = {}) => app.fetch(enroll(body, headers, "/api/notify/test"));
    expect((await call({ id: a }, { "X-SwipeDeck-Token": "nope" })).status).toBe(403);
    expect((await call({ id: a }, { origin: "https://evil.example.test" })).status).toBe(403);
    expect((await call({ id: "x" })).status).toBe(400);
    expect((await call({ id: "A".repeat(22) })).status).toBe(404);
    expect((await call({ id: a })).status).toBe(200);
    await app.webPush!.idle();
    expect(sent).toEqual([APPLE]);
    // Presence: same CSRF + Origin guard.
    const presence = (headers: Record<string, string>) => app.fetch(enroll({ id: a, visible: true }, headers, "/api/notify/presence"));
    expect((await presence({ "X-SwipeDeck-Token": "nope" })).status).toBe(403);
    expect((await presence({ origin: "https://evil.example.test" })).status).toBe(403);
    expect((await presence({})).status).toBe(200);
    expect((await fixture().fetch(enroll({ id: a }, {}, "/api/notify/test"))).status).toBe(404);
  });

  test("presence: a visible device is skipped, others still get the arrival", async () => {
    const sent: string[] = [];
    const app = fixture({ webPush: { subject, path: null, send: async (r) => (sent.push(r.url), new Response(null, { status: 201 })) } });
    const a = app.webPush!.register({ endpoint: APPLE }).id;
    app.webPush!.register({ endpoint: FCM });
    expect((await app.fetch(enroll({ id: a, visible: true }, {}, "/api/notify/presence"))).status).toBe(200);
    app.inbox!.create({ agent: "Forge", title: "t", question: "q", options: [{ label: "A" }, { label: "B" }] });
    await Bun.sleep(5);
    await app.webPush!.idle();
    expect(sent).toEqual([FCM]);
  });
});
