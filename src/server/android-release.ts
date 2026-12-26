import { constants } from "node:fs";
import fs, { lstat, realpath, type FileHandle } from "node:fs/promises";
import { join, sep } from "node:path";
import { isAllowedHost, parseCookie, SECURITY_HEADERS, SESSION_COOKIE_NAME, tokensEqual } from "./security";

const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_APK_BYTES = 128 * 1024 * 1024;

const headers = { ...SECURITY_HEADERS, "Cache-Control": "private, no-store" };
const deny = (status: number) => new Response(null, {
  status, headers: status === 405 ? { ...headers, Allow: "GET" } : headers,
});

export function isHttps(req: Request, publicOrigin: string | null): boolean {
  return new URL(req.url).protocol === "https:" ||
    req.headers.get("x-forwarded-proto")?.toLowerCase() === "https" ||
    (!!publicOrigin?.startsWith("https://") && new URL(publicOrigin).host === req.headers.get("host"));
}

function metadata(raw: string) {
  const { applicationId, versionCode, versionName, sha256, sizeBytes, releaseNotes } = JSON.parse(raw);
  if (applicationId !== "com.ximanuki.swipedeck" ||
      !Number.isSafeInteger(versionCode) || versionCode <= 0 ||
      typeof versionName !== "string" || !versionName.trim() || /[\x00-\x1f\x7f]/.test(versionName) ||
      typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) ||
      !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_APK_BYTES ||
      typeof releaseNotes !== "string" || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(releaseNotes)) return null;
  return { applicationId, versionCode, versionName, sha256, sizeBytes, releaseNotes,
    apkUrl: `/api/android/apk/${versionCode}` };
}

interface Distribution {
  directory: string | null;
  publicDir: string;
  publicOrigin: string | null;
  allowed: Set<string>;
  sessionCookieToken: string;
}

// readFile can grow its allocation if a file is appended to after stat.
// Keep reads within the size that passed validation on this descriptor.
async function snapshot(file: FileHandle, size: number) {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
    if (!bytesRead) throw new Error("Short read");
    offset += bytesRead;
  }
  if ((await file.stat()).size !== size) throw new Error("Size changed");
  return bytes;
}

// Open only fixed, single-component names under the canonical private directory.
// Serve from the same descriptor we checked, even across an atomic publish.
export async function androidRelease(req: Request, config: Distribution): Promise<Response> {
  const { directory, publicDir, publicOrigin, allowed, sessionCookieToken } = config;
  if (!directory) return deny(404);
  let apk: FileHandle | undefined;
  try {
    if (!(await lstat(directory)).isDirectory()) return deny(404);
    const root = await realpath(directory);
    if (root === publicDir || root.startsWith(publicDir + sep)) return deny(404);
    const host = req.headers.get("host");
    if (!host || !isAllowedHost(host, allowed)) return deny(403);
    const origin = req.headers.get("origin");
    const expected = publicOrigin ?? new URL(`${new URL(req.url).protocol}//${host}`).origin;
    if (origin !== null && origin !== expected) return deny(403);
    if (req.method !== "GET") return deny(405);
    const session = parseCookie(req.headers.get("cookie"), SESSION_COOKIE_NAME);
    if (req.headers.has("authorization") || !session || !tokensEqual(session, sessionCookieToken)) return deny(401);

    const url = new URL(req.url);
    if (url.search || url.hash) return deny(404);
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const manifest = await fs.open(join(root, "release.json"), flags);
    let release;
    try {
      const info = await manifest.stat();
      if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) return deny(404);
      release = metadata((await snapshot(manifest, info.size)).toString("utf8"));
    } finally {
      await manifest.close();
    }
    if (!release) return deny(404);
    apk = await fs.open(join(root, `${release.versionCode}.apk`), flags);
    const stat = await apk.stat();
    if (!stat.isFile() || stat.size !== release.sizeBytes) return deny(404);

    if (url.pathname === "/api/android/release") return Response.json(release, { headers });
    if (url.pathname !== release.apkUrl) return deny(404);
    // Bun.serve rewrites ReadableStream responses to chunked transfer. A byte
    // snapshot preserves Content-Length and cannot follow a swapped pathname.
    const bytes = await snapshot(apk, stat.size);
    if (new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== release.sha256) return deny(404);
    return new Response(bytes, {
      headers: { ...headers, "Content-Type": "application/vnd.android.package-archive", "Content-Length": String(stat.size) },
    });
  } catch {
    return deny(404);
  } finally {
    await apk?.close().catch(() => {});
  }
}
