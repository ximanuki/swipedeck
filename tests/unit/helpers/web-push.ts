// Test helpers for Web Push (#411 PR3): a browser-side subscription key pair and an RFC 8291
// decryptor written against the RFC (receiver side), used to read what the sender produced.
import { createDecipheriv, createECDH, hkdfSync, randomBytes, type ECDH } from "node:crypto";

export interface FakeBrowserKeys {
  ecdh: ECDH;
  p256dh: string;
  auth: string;
}

export function browserKeys(): FakeBrowserKeys {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { ecdh, p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
}

/** RFC 8291 §3.4 / RFC 8188 §2 receiver: returns the plaintext of a single-record aes128gcm body. */
export function decryptAes128gcm(body: Uint8Array, keys: FakeBrowserKeys): Buffer {
  const b = Buffer.from(body);
  const salt = b.subarray(0, 16);
  const idlen = b[20]!;
  const asPublic = b.subarray(21, 21 + idlen);
  const record = b.subarray(21 + idlen);
  const uaPublic = keys.ecdh.getPublicKey();
  const secret = keys.ecdh.computeSecret(asPublic);
  const auth = Buffer.from(keys.auth, "base64url");
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "latin1"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", secret, auth, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0", "latin1"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0", "latin1"), 12));
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(record.subarray(record.length - 16));
  const padded = Buffer.concat([d.update(record.subarray(0, record.length - 16)), d.final()]);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end--;
  if (padded[end] !== 2) throw Error("missing last-record delimiter");
  return padded.subarray(0, end);
}
