// SSRF boundary for Web Push (SPEC §3.4). A browser hands the server a URL that the server then
// POSTs to, so the URL is never treated as a general fetch target: only canonical HTTPS URLs on the
// known push services pass. The allowlist is this constant and nothing else (no env var, no config
// file); adding a service is a code change that goes through review.

export type PushService = "apple" | "fcm" | "mozilla" | "wns";

/** Exact host names of the push services browsers use today. */
const EXACT_HOSTS: ReadonlyMap<string, PushService> = new Map([
  ["web.push.apple.com", "apple"], // Safari on iOS / iPadOS / macOS
  ["fcm.googleapis.com", "fcm"], // Chrome and Chromium browsers (desktop and Android)
  ["updates.push.services.mozilla.com", "mozilla"], // Firefox
]);
/** Edge (WNS) uses one regional host per device: `<label>.notify.windows.com`, one label deep. */
const WNS_SUFFIX = ".notify.windows.com";
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const PUSH_SERVICE_HOSTS = Object.freeze({ exact: [...EXACT_HOSTS.keys()], suffix: [WNS_SUFFIX] });

/**
 * Longest endpoint accepted. Apple / FCM / Mozilla endpoints stay well under 600 characters; WNS
 * carries its channel token in the query and reaches several hundred. 2 KiB bounds what a client can
 * make the server store and send to without cutting off a real endpoint.
 */
export const MAX_PUSH_ENDPOINT_LENGTH = 2048;

/** Visible ASCII only: no control characters, spaces or non-ASCII anywhere in the URL. */
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;
/** Encoded separators and encoded percent in the path ("%2F", "%5C", "%25", encoded control chars). */
const ENCODED_TRICKS = /%(?:2f|5c|25|[01][0-9a-f]|7f)/i;
/** RFC 3986 path characters (pchar + "/"). */
const PATH_CHARS = /^\/[A-Za-z0-9\-._~!$&'()*+,;=:@%/]+$/;
const QUERY_CHARS = /^\?[A-Za-z0-9\-._~!$&'()*+,;=:@%/?]+$/;

/** The push service a canonical endpoint belongs to, or null when the URL is refused. */
export function pushServiceOf(value: unknown): PushService | null {
  if (typeof value !== "string" || value.length > MAX_PUSH_ENDPOINT_LENGTH || !PRINTABLE_ASCII.test(value)) return null;
  if (!value.startsWith("https://") || value.includes("#")) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  // Canonical form only: no default-port spelling, no case or dot-segment variants, no IDN tricks.
  if (url.href !== value) return null;
  if (url.protocol !== "https:" || url.username || url.password || url.port !== "" || url.hash) return null;
  const host = url.hostname;
  let service: PushService | null = EXACT_HOSTS.get(host) ?? null;
  if (!service && host.endsWith(WNS_SUFFIX) && DNS_LABEL.test(host.slice(0, -WNS_SUFFIX.length))) service = "wns";
  if (!service) return null;
  const path = url.pathname;
  if (path.length < 2 || path.startsWith("//") || !PATH_CHARS.test(path) || ENCODED_TRICKS.test(path)) return null;
  // Only WNS carries its channel token in the query.
  if (url.search) {
    if (service !== "wns" || !QUERY_CHARS.test(url.search)) return null;
  }
  return service;
}

export function isPushEndpoint(value: unknown): value is string {
  return pushServiceOf(value) !== null;
}
