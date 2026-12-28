// SwipeDuck service worker (asset version 5f7862ef8c).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-5f7862ef8c";
const SHELL = [
  "/favicon.ico?v=5f7862ef8c",
  "/icons/01-yellow-duckie-favicon-16-light.png?v=5f7862ef8c",
  "/icons/01-yellow-duckie-favicon-16-dark.png?v=5f7862ef8c",
  "/icons/01-yellow-duckie-favicon-32-light.png?v=5f7862ef8c",
  "/icons/01-yellow-duckie-favicon-32-dark.png?v=5f7862ef8c",
  "/icons/01-yellow-duckie-header-18-light.png?v=5f7862ef8c",
  "/icons/01-yellow-duckie-header-18-dark.png?v=5f7862ef8c",
  "/icons/apple-touch-icon.png?v=5f7862ef8c",
  "/skin-init.js?v=5f7862ef8c",
  "/styles.css?v=5f7862ef8c",
  "/dist/app.js?v=5f7862ef8c",
  "/manifest.webmanifest?v=5f7862ef8c",
  "/icons/icon-192.png?v=5f7862ef8c",
  "/icons/icon-512.png?v=5f7862ef8c",
  "/icons/icon-maskable-192.png?v=5f7862ef8c",
  "/icons/icon-maskable-512.png?v=5f7862ef8c",
  "/icons/badge-96.png?v=5f7862ef8c",
  "/sfx/tick.mp3?v=5f7862ef8c",
  "/sfx/slam.mp3?v=5f7862ef8c",
  "/sfx/reject.mp3?v=5f7862ef8c",
  "/sfx/thud.mp3?v=5f7862ef8c",
  "/sfx/undo.mp3?v=5f7862ef8c",
  "/sfx/clear.mp3?v=5f7862ef8c",
  "/sfx/hold-loop.mp3?v=5f7862ef8c",
  "/sfx/sheet.mp3?v=5f7862ef8c",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=5f7862ef8c",
  "/foley/chord-hold-loop.wav?v=5f7862ef8c",
  "/foley/chord-reject.wav?v=5f7862ef8c",
  "/foley/chord-sheet.wav?v=5f7862ef8c",
  "/foley/chord-slam.wav?v=5f7862ef8c",
  "/foley/chord-thud.wav?v=5f7862ef8c",
  "/foley/chord-tick.wav?v=5f7862ef8c",
  "/foley/chord-undo.wav?v=5f7862ef8c",
  "/foley/keys-clear.wav?v=5f7862ef8c",
  "/foley/keys-hold-loop.wav?v=5f7862ef8c",
  "/foley/keys-reject.wav?v=5f7862ef8c",
  "/foley/keys-sheet.wav?v=5f7862ef8c",
  "/foley/keys-slam.wav?v=5f7862ef8c",
  "/foley/keys-thud.wav?v=5f7862ef8c",
  "/foley/keys-tick.wav?v=5f7862ef8c",
  "/foley/keys-undo.wav?v=5f7862ef8c",
  "/foley/nocturne-clear.wav?v=5f7862ef8c",
  "/foley/nocturne-hold-loop.wav?v=5f7862ef8c",
  "/foley/nocturne-reject.wav?v=5f7862ef8c",
  "/foley/nocturne-sheet.wav?v=5f7862ef8c",
  "/foley/nocturne-slam.wav?v=5f7862ef8c",
  "/foley/nocturne-thud.wav?v=5f7862ef8c",
  "/foley/nocturne-tick.wav?v=5f7862ef8c",
  "/foley/nocturne-undo.wav?v=5f7862ef8c",
  "/foley/pearl-clear.wav?v=5f7862ef8c",
  "/foley/pearl-hold-loop.wav?v=5f7862ef8c",
  "/foley/pearl-reject.wav?v=5f7862ef8c",
  "/foley/pearl-sheet.wav?v=5f7862ef8c",
  "/foley/pearl-slam.wav?v=5f7862ef8c",
  "/foley/pearl-thud.wav?v=5f7862ef8c",
  "/foley/pearl-tick.wav?v=5f7862ef8c",
  "/foley/pearl-undo.wav?v=5f7862ef8c",
  "/foley/phase-clear.wav?v=5f7862ef8c",
  "/foley/phase-hold-loop.wav?v=5f7862ef8c",
  "/foley/phase-reject.wav?v=5f7862ef8c",
  "/foley/phase-sheet.wav?v=5f7862ef8c",
  "/foley/phase-slam.wav?v=5f7862ef8c",
  "/foley/phase-thud.wav?v=5f7862ef8c",
  "/foley/phase-tick.wav?v=5f7862ef8c",
  "/foley/phase-undo.wav?v=5f7862ef8c",
  "/foley/pixel-clear.wav?v=5f7862ef8c",
  "/foley/pixel-hold-loop.wav?v=5f7862ef8c",
  "/foley/pixel-reject.wav?v=5f7862ef8c",
  "/foley/pixel-sheet.wav?v=5f7862ef8c",
  "/foley/pixel-slam.wav?v=5f7862ef8c",
  "/foley/pixel-thud.wav?v=5f7862ef8c",
  "/foley/pixel-tick.wav?v=5f7862ef8c",
  "/foley/pixel-undo.wav?v=5f7862ef8c",
  "/foley/relay-clear.wav?v=5f7862ef8c",
  "/foley/relay-hold-loop.wav?v=5f7862ef8c",
  "/foley/relay-reject.wav?v=5f7862ef8c",
  "/foley/relay-sheet.wav?v=5f7862ef8c",
  "/foley/relay-slam.wav?v=5f7862ef8c",
  "/foley/relay-thud.wav?v=5f7862ef8c",
  "/foley/relay-tick.wav?v=5f7862ef8c",
  "/foley/relay-undo.wav?v=5f7862ef8c",
  "/foley/snap-clear.wav?v=5f7862ef8c",
  "/foley/snap-hold-loop.wav?v=5f7862ef8c",
  "/foley/snap-reject.wav?v=5f7862ef8c",
  "/foley/snap-sheet.wav?v=5f7862ef8c",
  "/foley/snap-slam.wav?v=5f7862ef8c",
  "/foley/snap-thud.wav?v=5f7862ef8c",
  "/foley/snap-tick.wav?v=5f7862ef8c",
  "/foley/snap-undo.wav?v=5f7862ef8c",
  "/foley/touch-clear.wav?v=5f7862ef8c",
  "/foley/touch-hold-loop.wav?v=5f7862ef8c",
  "/foley/touch-reject.wav?v=5f7862ef8c",
  "/foley/touch-sheet.wav?v=5f7862ef8c",
  "/foley/touch-slam.wav?v=5f7862ef8c",
  "/foley/touch-thud.wav?v=5f7862ef8c",
  "/foley/touch-tick.wav?v=5f7862ef8c",
  "/foley/touch-undo.wav?v=5f7862ef8c",
  "/foley/velvet-clear.wav?v=5f7862ef8c",
  "/foley/velvet-hold-loop.wav?v=5f7862ef8c",
  "/foley/velvet-reject.wav?v=5f7862ef8c",
  "/foley/velvet-sheet.wav?v=5f7862ef8c",
  "/foley/velvet-slam.wav?v=5f7862ef8c",
  "/foley/velvet-thud.wav?v=5f7862ef8c",
  "/foley/velvet-tick.wav?v=5f7862ef8c",
  "/foley/velvet-undo.wav?v=5f7862ef8c",
  "/voice/mc-approved-alt.wav?v=5f7862ef8c",
  "/voice/mc-approved-en.wav?v=5f7862ef8c",
  "/voice/mc-approved.wav?v=5f7862ef8c",
  "/voice/mc-ask.wav?v=5f7862ef8c",
  "/voice/mc-back.wav?v=5f7862ef8c",
  "/voice/mc-cancelled.wav?v=5f7862ef8c",
  "/voice/mc-card.wav?v=5f7862ef8c",
  "/voice/mc-check.wav?v=5f7862ef8c",
  "/voice/mc-checking.wav?v=5f7862ef8c",
  "/voice/mc-delivered.wav?v=5f7862ef8c",
  "/voice/mc-double.wav?v=5f7862ef8c",
  "/voice/mc-got-it.wav?v=5f7862ef8c",
  "/voice/mc-next.wav?v=5f7862ef8c",
  "/voice/mc-note.wav?v=5f7862ef8c",
  "/voice/mc-pyun.wav?v=5f7862ef8c",
  "/voice/mc-quick.wav?v=5f7862ef8c",
  "/voice/mc-received.wav?v=5f7862ef8c",
  "/voice/mc-restored.wav?v=5f7862ef8c",
  "/voice/mc-send-it.wav?v=5f7862ef8c",
  "/voice/mc-sending-alt.wav?v=5f7862ef8c",
  "/voice/mc-sending.wav?v=5f7862ef8c",
  "/voice/mc-sent-en.wav?v=5f7862ef8c",
  "/voice/mc-sent.wav?v=5f7862ef8c",
  "/voice/mc-shupa.wav?v=5f7862ef8c",
  "/voice/mc-shushu.wav?v=5f7862ef8c",
  "/voice/mc-tell.wav?v=5f7862ef8c",
  "/voice/mc-twirl.wav?v=5f7862ef8c",
  "/voice/mc-undo-en.wav?v=5f7862ef8c",
  "/voice/mc-undo.wav?v=5f7862ef8c",
  "/voice/se-brass.wav?v=5f7862ef8c",
  "/voice/se-coins.wav?v=5f7862ef8c",
  "/voice/se-doubletake.wav?v=5f7862ef8c",
  "/voice/se-drip.wav?v=5f7862ef8c",
  "/voice/se-fly.wav?v=5f7862ef8c",
  "/voice/se-launch.wav?v=5f7862ef8c",
  "/voice/se-mail.wav?v=5f7862ef8c",
  "/voice/se-pencil.wav?v=5f7862ef8c",
  "/voice/se-pips.wav?v=5f7862ef8c",
  "/voice/se-pizz.wav?v=5f7862ef8c",
  "/voice/se-receipt.wav?v=5f7862ef8c",
  "/voice/se-register.wav?v=5f7862ef8c",
  "/voice/se-rewind.wav?v=5f7862ef8c",
  "/voice/se-roll.wav?v=5f7862ef8c",
  "/voice/se-scratch.wav?v=5f7862ef8c",
  "/voice/se-sling.wav?v=5f7862ef8c",
  "/voice/se-spring.wav?v=5f7862ef8c",
  "/voice/se-stamp.wav?v=5f7862ef8c",
  "/voice/se-type.wav?v=5f7862ef8c"
]]);
// Fonts outlive a release (#568): a new version of the app keeps every font file that did not change.
// The build writes a hash of each file here, and a stored font is kept under that hash, so a replaced
// file is fetched again by itself. Nobody has to rename it.
const FONT_CACHE = "swipedeck-fonts";
const FONT_HASHES = new Map("/brand/barlow-semibold.woff2=a51ecc930e273db0 /brand/barlow.woff2=b8db6538ecd7a926 /brand/bloom.woff2=8a26b69a69be248e /brand/bold.woff2=cf08f07a4e5c0b83 /brand/book.woff2=b35ed3c207cf17f6 /brand/carbon.woff2=6d2ea105e36a685c /brand/daily.woff2=a54f078b97c7a5c7 /brand/dawn.woff2=86576521164ecb0a /brand/departure.woff2=5b4fed1daa90708a /brand/dot.woff2=a042e37d1a36798f /brand/genryu.woff2=26a5ead8bd9ec01a /brand/higure-light.woff2=3ac845adfc9091bf /brand/higure.woff2=e9f4b5865683bf54 /brand/inconsolata.woff2=d909d721eb94626e /brand/instrument.woff2=e5fc0b32e51b025c /brand/inter.woff2=7607354f1c7c3aff /brand/marine.woff2=b08563b85dc298ec /brand/mist.woff2=f62e20646c869008 /brand/mono.woff2=984efb07f9571264 /brand/neo-sans-jp-strong.woff2=07671636e2f89de7 /brand/neo-sans-jp.woff2=f8a227b17c654cd2 /brand/night.woff2=e69b9c195d37c659 /brand/pixel.woff2=f9fa801289f4b213 /brand/plus.woff2=184ef5decc3c1ba3 /brand/porcelain.woff2=f99186f91990a0fc /brand/round.woff2=0763e58add95a51d /brand/shippori.woff2=4130381ac78ebec3 /brand/sky.woff2=f79ff59a30d95bee /brand/stack.woff2=416b1433a2b2c2d5 /brand/terminal.woff2=18be452724bfdc23 /brand/zen.woff2=53bbfdd720c10a34".split(" ").map((entry) => entry.split("=")));
const fontKey = (path) => path + "?h=" + FONT_HASHES.get(path);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=5f7862ef8c"')) throw Error("Version mismatch");
  // Offline launch has no authority to submit. After reconnect the normal
  // CSRF challenge fetches a fresh token with a no-store GET.
  // Only strip complete tags. A quoted '>' is data, not the end of the tag.
  const body = html.replace(/<meta\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi, tag =>
    /\sname\s*=\s*(?:"swipe(?:deck|duck)-token"|'swipe(?:deck|duck)-token'|swipe(?:deck|duck)-token(?=[\s/>]))/i.test(tag) ? "" : tag);
  if (/swipe(?:deck|duck)-token|__SWIPE(?:DECK|DUCK)_TOKEN__/i.test(body)) throw Error("Unrecognized shell");
  const headers = new Headers({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  for (const key of ["Content-Security-Policy", "X-Content-Type-Options", "Referrer-Policy", "X-Frame-Options"]) {
    if (res.headers.has(key)) headers.set(key, res.headers.get(key));
  }
  await cache.put("/", new Response(body, { headers }));
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const assets = SHELL.map(async (path) => {
      const res = await fetch(new Request(path, { cache: "reload" }));
      if (res.status !== 200 || res.headers.get("content-type")?.includes("text/html")) {
        if (NETWORK_FIRST_PATHS.has(new URL(path, self.location.origin).pathname)) throw Error("Incomplete shell");
        return;
      }
      await cache.put(path, res);
    });
    await Promise.all([cacheOfflinePage(cache), ...assets]);
    await self.skipWaiting();
  })());
});

/** Stores a font under its hash. False when the bytes are not the ones this version was built with. */
async function storeFont(fonts, path, res) {
  if (res.status !== 200 || res.redirected) return false;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await res.clone().arrayBuffer()));
  const hash = Array.from(digest.subarray(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
  if (hash !== FONT_HASHES.get(path)) return false;
  await fonts.put(fontKey(path), res);
  return true;
}

/** Drops fonts this version no longer uses, and takes over the ones an older version's cache holds. */
async function settleFonts(oldCaches) {
  const fonts = await caches.open(FONT_CACHE);
  const wanted = new Set([...FONT_HASHES.keys()].map(fontKey));
  const kept = new Set();
  for (const req of await fonts.keys()) {
    const url = new URL(req.url);
    if (wanted.has(url.pathname + url.search)) kept.add(url.pathname);
    else await fonts.delete(req);
  }
  for (const key of oldCaches) {
    const old = await caches.open(key);
    for (const req of await old.keys()) {
      const path = new URL(req.url).pathname;
      if (!FONT_HASHES.has(path) || kept.has(path)) continue;
      const res = await old.match(req);
      if (res && await storeFont(fonts, path, res)) kept.add(path);
    }
  }
}

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const owned = (await caches.keys()).filter((k) => /^swipedeck-[a-f0-9]{10}$/.test(k) && k !== CACHE);
    // A font that cannot be carried over (a full disk) is fetched again; the new version still starts.
    await settleFonts(owned).catch(() => {});
    await Promise.all(owned.map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

// Normally the cached shell renders the localized queue error. A browser may evict
// the shell while keeping the worker registration, leaving no script to render it.
function offlineDocument() {
  const ja = self.navigator.language?.toLowerCase().startsWith("ja");
  const heading = ja ? "SwipeDuck に接続できません" : "Can’t reach SwipeDuck";
  const hint = ja ? "通信環境と、SwipeDuck を起動した端末の状態を確認してください。"
    : "Check your network and the computer running SwipeDuck.";
  return new Response(`<!doctype html><html lang="${ja ? "ja" : "en"}"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light dark"><title>SwipeDuck</title>
    <main><h1>${heading}</h1><p>${hint}</p><a href="/">${ja ? "再試行" : "Retry"}</a></main></html>`, {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

async function networkFirst(req, key) {
  try {
    return await fetch(new Request(req, { cache: "no-cache" }));
  } catch {
    const cache = await caches.open(CACHE);
    return await cache.match(key) || (key === "/" ? offlineDocument() : new Response("offline", { status: 503 }));
  }
}

async function staticAsset(req) {
  // A versioned hit should not issue a second request on every tap.
  const cache = await caches.open(CACHE).catch(() => null);
  const hit = await cache?.match(req).catch(() => null);
  if (hit) return hit;
  const res = await fetch(req);
  if (cache && res.status === 200 && !res.redirected && !res.headers.get("content-type")?.includes("text/html")) {
    await cache.put(req, res.clone()).catch(() => {});
  }
  return res;
}

async function fontAsset(req, path) {
  const fonts = await caches.open(FONT_CACHE).catch(() => null);
  const hit = await fonts?.match(fontKey(path)).catch(() => null);
  if (hit) return hit;
  const res = await fetch(req);
  if (!fonts || res.status !== 200 || await storeFont(fonts, path, res.clone()).catch(() => true)) return res;
  // The browser's own cache still had the file from before it was replaced.
  const fresh = await fetch(new Request(req, { cache: "reload" })).catch(() => null);
  if (!fresh || fresh.status !== 200) return res;
  await storeFont(fonts, path, fresh.clone()).catch(() => {});
  return fresh;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.searchParams.get("download") === "1") return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/mcp") return;
  if (req.cache === "no-store" || req.headers.has("range") || req.headers.has("authorization")) return;
  const index = url.pathname === "/" || url.pathname === "/index.html";
  if (req.mode === "navigate") {
    if (index) event.respondWith(networkFirst(req, "/"));
    return;
  }
  if (index) return;
  if (NETWORK_FIRST_PATHS.has(url.pathname)) {
    event.respondWith(networkFirst(req, req));
    return;
  }
  if (!url.search && FONT_HASHES.has(url.pathname)) {
    event.respondWith(fontAsset(req, url.pathname));
    return;
  }
  if (STATIC_ASSETS.has(url.pathname + url.search) || (!url.search && /^\/brand\/[\w-]+\.(woff2|webp)$/.test(url.pathname))) {
    event.respondWith(staticAsset(req));
  }
});

// ---- Web Push (#411) ---------------------------------------------------------------------------
// The server encrypts a small JSON message (RFC 8291); the browser decrypts it before this worker
// sees it. Nothing in it is trusted: the schema is checked field by field, display text is plain text
// only, and a tap can only open one card or one chat on this origin. Anything unexpected (including
// a payload-free push from a device enrolled by the first iPhone release) shows fixed text and opens
// the inbox. A tap never answers or sends anything.

/** Largest message accepted (the server keeps payloads under 1 KB). */
const PUSH_MAX_BYTES = 1024;
const CARD_ID = /^(inbox:[A-Za-z0-9_-]{1,64}|orca:[^:/?#]{1,64}:\d{1,9})$/;
const CHANNEL = /^[0-9a-f]{32}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
// Same rule as clipNotifyText (src/shared/notify.ts): invisible format characters (Cf: bidi
// overrides, zero-width space, BOM…) are refused, except ZWJ / ZWNJ, which emoji sequences
// and scripts need, and tag characters inside a well-formed subdivision flag (U+1F3F4 + region + 1-4
// letters/digits as tags + U+E007F).
const FLAG_TAGS = /\u{1F3F4}(?:[\u{E0061}-\u{E007A}]{2}|[\u{E0030}-\u{E0039}]{3})[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{1,4}\u{E007F}/gu;
const FORMAT = /(?![\u200c\u200d])\p{Cf}/u;
const PUSH_FIELDS = {
  card: ["v", "kind", "count", "badge", "urgent", "oldestWaitingSec", "reminder", "cardId", "agent", "title"],
  chat: ["v", "kind", "count", "badge", "agent", "channel", "label", "text"],
  test: ["v", "kind"],
};
const PUSH_OLDEST_MAX_SEC = 365 * 24 * 3600;
const PUSH_TEXT = {
  ja: {
    card: "{agent} から新しい質問",
    cardReminder: "{agent} の質問が期限です",
    cards: "新しい質問 {n} 件",
    cardsReminder: "確認待ちの質問 {n} 件（期限）",
    chat: "{agent} から返信",
    chats: "新しい返信 {n} 件",
    chatFallback: "新しい返信が届きました",
    fixed: "新しい質問が届きました。",
    test: "通知のテストです。この端末に届いています。",
  },
  en: {
    card: "New question from {agent}",
    cardReminder: "Reminder: question from {agent}",
    cards: "{n} new questions",
    cardsReminder: "Reminder: {n} pending questions",
    chat: "Reply from {agent}",
    chats: "{n} new replies",
    chatFallback: "A new reply arrived",
    fixed: "New questions in your inbox.",
    test: "Test notification. Alerts reach this device.",
  },
};

function formatWaitingAge(sec, isJa) {
  if (!Number.isInteger(sec) || sec < 0) return null;
  if (sec < 60) return isJa ? "たった今" : "just now";
  const totalMin = Math.floor(sec / 60);
  if (totalMin < 60) return isJa ? totalMin + "分経過" : totalMin + "m";
  const totalHours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (totalHours < 24) {
    if (isJa) return remMin > 0 ? totalHours + "時間" + remMin + "分経過" : totalHours + "時間経過";
    return remMin > 0 ? totalHours + "h " + remMin + "m" : totalHours + "h";
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  if (isJa) return remHours > 0 ? days + "日" + remHours + "時間経過" : days + "日経過";
  return remHours > 0 ? days + "d " + remHours + "h" : days + "d";
}

function formatWaitingSummary(msg, isJa) {
  const pending = Math.max(1, msg.count, msg.badge || 0);
  const hasAge = Number.isInteger(msg.oldestWaitingSec) && msg.oldestWaitingSec >= 0;
  const age = hasAge ? formatWaitingAge(msg.oldestWaitingSec, isJa) : null;
  const isShort = hasAge && msg.oldestWaitingSec < 60;
  if (isJa) {
    if (!age) return "判断待ち " + pending + " 件";
    if (pending === 1) return "判断待ち 1 件・" + age;
    return isShort ? "判断待ち " + pending + " 件・" + age : "判断待ち " + pending + " 件・最古 " + age;
  }
  if (!age) return pending + " pending";
  if (pending === 1) return isShort ? "1 pending · " + age : "1 pending · waiting " + age;
  return isShort ? pending + " pending · " + age : pending + " pending · oldest " + age;
}

function plainText(value, max) {
  return typeof value === "string" && !CONTROL.test(value) && !FORMAT.test(value.replace(FLAG_TAGS, "\u{1F3F4}")) && Array.from(value).length <= max;
}
function count(value, max) {
  return Number.isInteger(value) && value >= 0 && value <= max;
}

/** Decrypted push data -> a checked message, or null (no data, too large, not JSON, any unexpected field). */
function parsePayload(data) {
  if (!data || typeof data.text !== "function") return null;
  let text;
  try {
    text = data.text();
  } catch {
    return null;
  }
  if (typeof text !== "string" || new TextEncoder().encode(text).byteLength > PUSH_MAX_BYTES) return null;
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.v !== 1) return null;
  const fields = Object.prototype.hasOwnProperty.call(PUSH_FIELDS, msg.kind) ? PUSH_FIELDS[msg.kind] : null;
  if (!fields || Object.keys(msg).some((k) => !fields.includes(k))) return null;
  if (msg.kind === "test") return { v: 1, kind: "test" };
  if (!count(msg.count, 9999) || msg.count < 1 || !count(msg.badge, 99999)) return null;
  if (msg.agent !== undefined && (!plainText(msg.agent, 64) || !msg.agent.trim())) return null;
  if (msg.kind === "card") {
    if (typeof msg.urgent !== "boolean") return null;
    if (msg.oldestWaitingSec !== undefined && !count(msg.oldestWaitingSec, PUSH_OLDEST_MAX_SEC)) return null;
    if (msg.reminder !== undefined && msg.reminder !== true) return null;
    if (msg.title !== undefined && !plainText(msg.title, 80)) return null;
    if (msg.cardId !== undefined && (typeof msg.cardId !== "string" || !CARD_ID.test(msg.cardId) || msg.count !== 1 || msg.agent === undefined)) return null;
  } else {
    if (msg.label !== undefined && !plainText(msg.label, 80)) return null;
    if (msg.text !== undefined && !plainText(msg.text, 80)) return null;
    if (msg.channel !== undefined && (typeof msg.channel !== "string" || !CHANNEL.test(msg.channel) || msg.count !== 1 || msg.agent === undefined)) return null;
  }
  return msg;
}

/** The only paths a tap may follow: one card or one chat on this origin. */
const OPEN_PATH = /^\/\?open=(?:card&id=[\w%.~!'()*-]+|chat&agent=[\w%.~!'()*-]+&channel=[0-9a-f]{32})$/;

function safePath(path) {
  return typeof path === "string" && path.length <= 2048 && OPEN_PATH.test(path) ? path : null;
}

function fill(template, vars) {
  return template.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
}

/** Title + options for showNotification. Same text and tag rules as the page (src/client/arrival.ts). */
function buildNotification(msg, language) {
  const isJa = typeof language === "string" && language.toLowerCase().startsWith("ja");
  const text = PUSH_TEXT[isJa ? "ja" : "en"];
  // Versioned like SHELL, so the cached copies are the ones the notification uses.
  const base = { icon: "/icons/icon-192.png?v=5f7862ef8c", badge: "/icons/badge-96.png?v=5f7862ef8c", renotify: false };
  if (!msg) return { title: "SwipeDuck", options: { ...base, body: text.fixed, tag: "swipedeck-inbox", data: {} } };
  if (msg.kind === "test") return { title: "SwipeDuck", options: { ...base, body: text.test, tag: "test", data: {} } };
  if (msg.kind === "card") {
    const isReminder = msg.reminder === true;
    const options = { ...base, renotify: isReminder, requireInteraction: msg.urgent === true || isReminder };
    const summary = formatWaitingSummary(msg, isJa);
    if (msg.cardId) {
      const path = safePath("/?open=card&id=" + encodeURIComponent(msg.cardId));
      const heading = fill(isReminder ? text.cardReminder : text.card, { agent: msg.agent });
      const pending = Math.max(1, msg.count, msg.badge || 0);
      const showSummaryWithTitle = pending > 1 || (Number.isInteger(msg.oldestWaitingSec) && msg.oldestWaitingSec >= 60);
      const body = msg.title ? (showSummaryWithTitle ? msg.title + " · " + summary : msg.title) : summary;
      return { title: heading, options: { ...options, body, tag: "card:" + msg.cardId, data: path ? { path } : {} } };
    }
    const heading = fill(isReminder ? text.cardsReminder : text.cards, { n: msg.count });
    return { title: heading, options: { ...options, body: summary, tag: "cards", data: {} } };
  }
  if (msg.channel) {
    const path = safePath("/?open=chat&agent=" + encodeURIComponent(msg.agent) + "&channel=" + msg.channel);
    return { title: fill(text.chat, { agent: msg.agent }), options: { ...base, body: msg.text || text.chatFallback, tag: "chat:" + msg.channel, data: path ? { path } : {} } };
  }
  return { title: fill(text.chats, { n: msg.count }), options: { ...base, body: "", tag: "chats", data: {} } };
}

/** Apple ends a subscription whose pushes are not shown, so an Apple push is always displayed. */
async function isApplePush() {
  try {
    const sub = await self.registration.pushManager?.getSubscription();
    return !sub || new URL(sub.endpoint).hostname === "web.push.apple.com";
  } catch {
    return true;
  }
}

async function focusedAppWindows() {
  const origin = self.location.origin;
  const tabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return tabs.filter((tab) => {
    try {
      return new URL(tab.url).origin === origin && tab.visibilityState === "visible" && tab.focused;
    } catch {
      return false;
    }
  });
}

async function handlePush(data) {
  const msg = parsePayload(data);
  const note = buildNotification(msg, self.navigator.language);
  // An app window on screen plays its own sound and blink (the server also skips devices that report
  // themselves visible). Outside Apple a focused window takes over; the test message always shows.
  const focused = msg && msg.kind !== "test" && !(await isApplePush()) ? await focusedAppWindows() : [];
  if (focused.length) {
    for (const tab of focused) tab.postMessage({ type: "swipedeck:arrival" });
  } else {
    // shownAt lets a page close it later only if it predates the page's view of what is resolved.
    await self.registration.showNotification(note.title, { ...note.options, data: { ...note.options.data, shownAt: Date.now() } });
  }
  if (msg && msg.kind !== "test" && typeof self.navigator.setAppBadge === "function") {
    await (msg.badge > 0 ? self.navigator.setAppBadge(msg.badge) : self.navigator.clearAppBadge?.())?.catch?.(() => {});
  }
}

self.addEventListener("push", (event) => {
  event.waitUntil(handlePush(event.data));
});

// pushsubscriptionchange: deliberately not handled. The worker has no CSRF token, so it cannot
// re-register; the page re-enrolls a replaced subscription on its next health check.

/**
 * Before opening a window on a tapped link, record the tap where only this origin can write
 * (src/client/deep-link.ts consumeTapMarker). The opened page then treats that one URL as a tap
 * (it may wake a snoozed card or mark the chat read); any other `?open=` URL only moves the view.
 */
async function rememberTap(path) {
  try {
    const cache = await caches.open("swipedeck-tap");
    await cache.put("/__swipedeck-tap", new Response(JSON.stringify({ path, at: Date.now() }), {
      headers: { "Content-Type": "application/json" },
    }));
  } catch { /* Without the record the page still opens the link, view only. */ }
}

async function handleNotificationClick(notification) {
  const path = safePath(notification.data?.path);
  const origin = self.location.origin;
  const tabs = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter((tab) => {
    const url = new URL(tab.url);
    return url.origin === origin && (url.pathname === "/" || url.pathname === "/index.html");
  });
  const inbox = tabs.find((tab) => tab.visibilityState === "visible") ?? tabs[0];
  if (inbox) {
    try {
      await inbox.focus();
      inbox.postMessage(path ? { type: "swipedeck:open", path } : { type: "swipedeck:open-inbox" });
      return;
    } catch { /* The tab may have closed while the notification was opening. */ }
  }
  if (path) await rememberTap(path);
  await self.clients.openWindow(origin + (path ?? "/"));
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(handleNotificationClick(event.notification));
});
