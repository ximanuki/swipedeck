// RFC 8291 message encryption for Web Push ("aes128gcm" content coding, RFC 8188), on node:crypto only.
//
//   ecdh_secret = ECDH(as_private, ua_public)                         (P-256)
//   IKM   = HKDF(salt = auth_secret, ikm = ecdh_secret,
//                info = "WebPush: info\0" || ua_public || as_public, 32)
//   CEK   = HKDF(salt, IKM, "Content-Encoding: aes128gcm\0", 16)
//   NONCE = HKDF(salt, IKM, "Content-Encoding: nonce\0", 12)
//   body  = salt(16) || rs(4, BE) || idlen(1) = 65 || as_public(65) || AES-128-GCM(plaintext || 0x02) || tag(16)
//
// One record only: a notification payload is capped far below the record size (SPEC §3.2), so the
// record sequence number is always 0 and the nonce is used as derived. A new sender key pair and a
// new salt are generated for every message; tests pin both to reproduce RFC 8291 Appendix A.

import { createCipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";

/** Record size advertised in the header (RFC 8291 §4 recommends 4096; push services require ≤ 4096). */
export const ECE_RECORD_SIZE = 4096;
/** Largest plaintext accepted (SPEC §3.6: notification payloads stay below 1 KB). */
export const ECE_MAX_PLAINTEXT_BYTES = 1024;
/** Uncompressed P-256 point: 0x04 || X(32) || Y(32). */
export const P256_PUBLIC_KEY_BYTES = 65;
/** RFC 8291 §3.2: the user agent's authentication secret is 16 octets. */
export const AUTH_SECRET_BYTES = 16;
const SALT_BYTES = 16;
const TAG_BYTES = 16;
const PADDING_DELIMITER_LAST_RECORD = 0x02;

export interface EceInput {
  plaintext: Uint8Array;
  /** Subscription `keys.p256dh` (65-byte uncompressed point). */
  uaPublic: Uint8Array;
  /** Subscription `keys.auth` (16 bytes). */
  authSecret: Uint8Array;
}

/** Test-only inputs that make the output deterministic (RFC 8291 Appendix A). Never set in production. */
export interface EceFixedInputs {
  asPrivate?: Uint8Array;
  salt?: Uint8Array;
}

export class EceInputError extends Error {}

function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Buffer {
  return Buffer.from(hkdfSync("sha256", ikm, salt, info, length));
}

/** Returns the aes128gcm message body (header + single encrypted record). Throws EceInputError on bad input. */
export function encryptAes128gcm(input: EceInput, fixed: EceFixedInputs = {}): Buffer {
  const { plaintext, uaPublic, authSecret } = input;
  if (plaintext.byteLength > ECE_MAX_PLAINTEXT_BYTES) throw new EceInputError("payload too large");
  if (uaPublic.byteLength !== P256_PUBLIC_KEY_BYTES || uaPublic[0] !== 0x04) throw new EceInputError("invalid p256dh");
  if (authSecret.byteLength !== AUTH_SECRET_BYTES) throw new EceInputError("invalid auth secret");
  const salt = fixed.salt ?? randomBytes(SALT_BYTES);
  if (salt.byteLength !== SALT_BYTES) throw new EceInputError("invalid salt");

  const ecdh = createECDH("prime256v1");
  if (fixed.asPrivate) ecdh.setPrivateKey(Buffer.from(fixed.asPrivate));
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  let ecdhSecret: Buffer;
  try {
    ecdhSecret = ecdh.computeSecret(Buffer.from(uaPublic));
  } catch {
    // Not a point on P-256: the subscription key is unusable.
    throw new EceInputError("invalid p256dh");
  }

  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "latin1"), uaPublic, asPublic]);
  const ikm = hkdf(ecdhSecret, authSecret, keyInfo, 32);
  const cek = hkdf(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0", "latin1"), 16);
  const nonce = hkdf(ikm, salt, Buffer.from("Content-Encoding: nonce\0", "latin1"), 12);

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const record = Buffer.concat([
    cipher.update(Buffer.concat([plaintext, Buffer.from([PADDING_DELIMITER_LAST_RECORD])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  if (record.byteLength > ECE_RECORD_SIZE) throw new EceInputError("record too large");

  const header = Buffer.alloc(SALT_BYTES + 4 + 1);
  Buffer.from(salt).copy(header, 0);
  header.writeUInt32BE(ECE_RECORD_SIZE, SALT_BYTES);
  header.writeUInt8(asPublic.byteLength, SALT_BYTES + 4);
  return Buffer.concat([header, asPublic, record]);
}

/** Bytes added around the plaintext by encryptAes128gcm (header + delimiter + GCM tag). */
export const ECE_OVERHEAD_BYTES = SALT_BYTES + 4 + 1 + P256_PUBLIC_KEY_BYTES + 1 + TAG_BYTES;
