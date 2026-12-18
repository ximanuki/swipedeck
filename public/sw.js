// SWIPEDECK service worker (asset version 11cac0a89d).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-11cac0a89d";
const SHELL = [
  "/favicon.svg?v=11cac0a89d",
  "/skin-init.js?v=11cac0a89d",
  "/styles.css?v=11cac0a89d",
  "/dist/app.js?v=11cac0a89d",
  "/manifest.webmanifest?v=11cac0a89d",
  "/icons/icon-192.png?v=11cac0a89d",
  "/icons/icon-512.png?v=11cac0a89d",
  "/icons/icon-maskable-192.png?v=11cac0a89d",
  "/icons/icon-maskable-512.png?v=11cac0a89d",
  "/icons/badge-96.png?v=11cac0a89d",
  "/sfx/tick.mp3?v=11cac0a89d",
  "/sfx/slam.mp3?v=11cac0a89d",
  "/sfx/reject.mp3?v=11cac0a89d",
  "/sfx/thud.mp3?v=11cac0a89d",
  "/sfx/undo.mp3?v=11cac0a89d",
  "/sfx/clear.mp3?v=11cac0a89d",
  "/sfx/hold-loop.mp3?v=11cac0a89d",
  "/sfx/sheet.mp3?v=11cac0a89d",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=11cac0a89d",
  "/foley/chord-hold-loop.wav?v=11cac0a89d",
  "/foley/chord-reject.wav?v=11cac0a89d",
  "/foley/chord-sheet.wav?v=11cac0a89d",
  "/foley/chord-slam.wav?v=11cac0a89d",
  "/foley/chord-thud.wav?v=11cac0a89d",
  "/foley/chord-tick.wav?v=11cac0a89d",
  "/foley/chord-undo.wav?v=11cac0a89d",
  "/foley/keys-clear.wav?v=11cac0a89d",
  "/foley/keys-hold-loop.wav?v=11cac0a89d",
  "/foley/keys-reject.wav?v=11cac0a89d",
  "/foley/keys-sheet.wav?v=11cac0a89d",
  "/foley/keys-slam.wav?v=11cac0a89d",
  "/foley/keys-thud.wav?v=11cac0a89d",
  "/foley/keys-tick.wav?v=11cac0a89d",
  "/foley/keys-undo.wav?v=11cac0a89d",
  "/foley/nocturne-clear.wav?v=11cac0a89d",
  "/foley/nocturne-hold-loop.wav?v=11cac0a89d",
  "/foley/nocturne-reject.wav?v=11cac0a89d",
  "/foley/nocturne-sheet.wav?v=11cac0a89d",
  "/foley/nocturne-slam.wav?v=11cac0a89d",
  "/foley/nocturne-thud.wav?v=11cac0a89d",
  "/foley/nocturne-tick.wav?v=11cac0a89d",
  "/foley/nocturne-undo.wav?v=11cac0a89d",
  "/foley/pearl-clear.wav?v=11cac0a89d",
  "/foley/pearl-hold-loop.wav?v=11cac0a89d",
  "/foley/pearl-reject.wav?v=11cac0a89d",
  "/foley/pearl-sheet.wav?v=11cac0a89d",
  "/foley/pearl-slam.wav?v=11cac0a89d",
  "/foley/pearl-thud.wav?v=11cac0a89d",
  "/foley/pearl-tick.wav?v=11cac0a89d",
  "/foley/pearl-undo.wav?v=11cac0a89d",
  "/foley/phase-clear.wav?v=11cac0a89d",
  "/foley/phase-hold-loop.wav?v=11cac0a89d",
  "/foley/phase-reject.wav?v=11cac0a89d",
  "/foley/phase-sheet.wav?v=11cac0a89d",
  "/foley/phase-slam.wav?v=11cac0a89d",
  "/foley/phase-thud.wav?v=11cac0a89d",
  "/foley/phase-tick.wav?v=11cac0a89d",
  "/foley/phase-undo.wav?v=11cac0a89d",
  "/foley/pixel-clear.wav?v=11cac0a89d",
  "/foley/pixel-hold-loop.wav?v=11cac0a89d",
  "/foley/pixel-reject.wav?v=11cac0a89d",
  "/foley/pixel-sheet.wav?v=11cac0a89d",
  "/foley/pixel-slam.wav?v=11cac0a89d",
  "/foley/pixel-thud.wav?v=11cac0a89d",
  "/foley/pixel-tick.wav?v=11cac0a89d",
  "/foley/pixel-undo.wav?v=11cac0a89d",
  "/foley/relay-clear.wav?v=11cac0a89d",
  "/foley/relay-hold-loop.wav?v=11cac0a89d",
  "/foley/relay-reject.wav?v=11cac0a89d",
  "/foley/relay-sheet.wav?v=11cac0a89d",
  "/foley/relay-slam.wav?v=11cac0a89d",
  "/foley/relay-thud.wav?v=11cac0a89d",
  "/foley/relay-tick.wav?v=11cac0a89d",
  "/foley/relay-undo.wav?v=11cac0a89d",
  "/foley/snap-clear.wav?v=11cac0a89d",
  "/foley/snap-hold-loop.wav?v=11cac0a89d",
  "/foley/snap-reject.wav?v=11cac0a89d",
  "/foley/snap-sheet.wav?v=11cac0a89d",
  "/foley/snap-slam.wav?v=11cac0a89d",
  "/foley/snap-thud.wav?v=11cac0a89d",
  "/foley/snap-tick.wav?v=11cac0a89d",
  "/foley/snap-undo.wav?v=11cac0a89d",
  "/foley/touch-clear.wav?v=11cac0a89d",
  "/foley/touch-hold-loop.wav?v=11cac0a89d",
  "/foley/touch-reject.wav?v=11cac0a89d",
  "/foley/touch-sheet.wav?v=11cac0a89d",
  "/foley/touch-slam.wav?v=11cac0a89d",
  "/foley/touch-thud.wav?v=11cac0a89d",
  "/foley/touch-tick.wav?v=11cac0a89d",
  "/foley/touch-undo.wav?v=11cac0a89d",
  "/foley/velvet-clear.wav?v=11cac0a89d",
  "/foley/velvet-hold-loop.wav?v=11cac0a89d",
  "/foley/velvet-reject.wav?v=11cac0a89d",
  "/foley/velvet-sheet.wav?v=11cac0a89d",
  "/foley/velvet-slam.wav?v=11cac0a89d",
  "/foley/velvet-thud.wav?v=11cac0a89d",
  "/foley/velvet-tick.wav?v=11cac0a89d",
  "/foley/velvet-undo.wav?v=11cac0a89d",
  "/voice/mc-approved-alt.wav?v=11cac0a89d",
  "/voice/mc-approved-en.wav?v=11cac0a89d",
  "/voice/mc-approved.wav?v=11cac0a89d",
  "/voice/mc-ask.wav?v=11cac0a89d",
  "/voice/mc-back.wav?v=11cac0a89d",
  "/voice/mc-cancelled.wav?v=11cac0a89d",
  "/voice/mc-card.wav?v=11cac0a89d",
  "/voice/mc-check.wav?v=11cac0a89d",
  "/voice/mc-checking.wav?v=11cac0a89d",
  "/voice/mc-delivered.wav?v=11cac0a89d",
  "/voice/mc-double.wav?v=11cac0a89d",
  "/voice/mc-got-it.wav?v=11cac0a89d",
  "/voice/mc-next.wav?v=11cac0a89d",
  "/voice/mc-note.wav?v=11cac0a89d",
  "/voice/mc-pyun.wav?v=11cac0a89d",
  "/voice/mc-quick.wav?v=11cac0a89d",
  "/voice/mc-received.wav?v=11cac0a89d",
  "/voice/mc-restored.wav?v=11cac0a89d",
  "/voice/mc-send-it.wav?v=11cac0a89d",
  "/voice/mc-sending-alt.wav?v=11cac0a89d",
  "/voice/mc-sending.wav?v=11cac0a89d",
  "/voice/mc-sent-en.wav?v=11cac0a89d",
  "/voice/mc-sent.wav?v=11cac0a89d",
  "/voice/mc-shupa.wav?v=11cac0a89d",
  "/voice/mc-shushu.wav?v=11cac0a89d",
  "/voice/mc-tell.wav?v=11cac0a89d",
  "/voice/mc-twirl.wav?v=11cac0a89d",
  "/voice/mc-undo-en.wav?v=11cac0a89d",
  "/voice/mc-undo.wav?v=11cac0a89d",
  "/voice/se-brass.wav?v=11cac0a89d",
  "/voice/se-coins.wav?v=11cac0a89d",
  "/voice/se-doubletake.wav?v=11cac0a89d",
  "/voice/se-drip.wav?v=11cac0a89d",
  "/voice/se-fly.wav?v=11cac0a89d",
  "/voice/se-launch.wav?v=11cac0a89d",
  "/voice/se-mail.wav?v=11cac0a89d",
  "/voice/se-pencil.wav?v=11cac0a89d",
  "/voice/se-pips.wav?v=11cac0a89d",
  "/voice/se-pizz.wav?v=11cac0a89d",
  "/voice/se-receipt.wav?v=11cac0a89d",
  "/voice/se-register.wav?v=11cac0a89d",
  "/voice/se-rewind.wav?v=11cac0a89d",
  "/voice/se-roll.wav?v=11cac0a89d",
  "/voice/se-scratch.wav?v=11cac0a89d",
  "/voice/se-sling.wav?v=11cac0a89d",
  "/voice/se-spring.wav?v=11cac0a89d",
  "/voice/se-stamp.wav?v=11cac0a89d",
  "/voice/se-type.wav?v=11cac0a89d"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=11cac0a89d"')) throw Error("Version mismatch");
  // Offline launch has no authority to submit. After reconnect the normal
  // CSRF challenge fetches a fresh token with a no-store GET.
  const body = html.replace(/<meta name="swipedeck-token"[^>]*>/gi, "");
  if (body.includes("swipedeck-token")) throw Error("Unrecognized shell");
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

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const owned = (await caches.keys()).filter((k) => /^swipedeck-[a-f0-9]{10}$/.test(k) && k !== CACHE);
    await Promise.all(owned.map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function networkFirst(req, key) {
  try {
    return await fetch(new Request(req, { cache: "no-cache" }));
  } catch {
    const cache = await caches.open(CACHE);
    return await cache.match(key) || new Response("offline", { status: 503 });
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

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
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
  card: ["v", "kind", "count", "badge", "urgent", "cardId", "agent", "title"],
  chat: ["v", "kind", "count", "badge", "agent", "channel", "label", "text"],
  test: ["v", "kind"],
};
const PUSH_TEXT = {
  ja: {
    card: "{agent} から新しい質問",
    cards: "新しい質問 {n} 件",
    chat: "{agent} から返信",
    chats: "新しい返信 {n} 件",
    chatFallback: "返信が届きました",
    fixed: "新しい質問が届きました。",
    test: "通知のテストです。この端末に届いています。",
  },
  en: {
    card: "New question from {agent}",
    cards: "{n} new questions",
    chat: "Reply from {agent}",
    chats: "{n} new replies",
    chatFallback: "A new reply arrived",
    fixed: "New questions in your inbox.",
    test: "Test notification. Alerts reach this device.",
  },
};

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
  const text = PUSH_TEXT[typeof language === "string" && language.toLowerCase().startsWith("ja") ? "ja" : "en"];
  // Versioned like SHELL, so the cached copies are the ones the notification uses.
  const base = { icon: "/icons/icon-192.png?v=11cac0a89d", badge: "/icons/badge-96.png?v=11cac0a89d", renotify: false };
  if (!msg) return { title: "SwipeDeck", options: { ...base, body: text.fixed, tag: "swipedeck-inbox", data: {} } };
  if (msg.kind === "test") return { title: "SwipeDeck", options: { ...base, body: text.test, tag: "test", data: {} } };
  if (msg.kind === "card") {
    const options = { ...base, requireInteraction: msg.urgent === true };
    if (msg.cardId) {
      const path = safePath("/?open=card&id=" + encodeURIComponent(msg.cardId));
      return { title: fill(text.card, { agent: msg.agent }), options: { ...options, body: msg.title ?? "", tag: "card:" + msg.cardId, data: path ? { path } : {} } };
    }
    return { title: fill(text.cards, { n: msg.count }), options: { ...options, body: "", tag: "cards", data: {} } };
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
