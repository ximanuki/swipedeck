// SWIPEDECK service worker (asset version ef6bba42cf).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-ef6bba42cf";
const SHELL = [
  "/favicon.svg?v=ef6bba42cf",
  "/skin-init.js?v=ef6bba42cf",
  "/styles.css?v=ef6bba42cf",
  "/dist/app.js?v=ef6bba42cf",
  "/manifest.webmanifest?v=ef6bba42cf",
  "/icons/icon-192.png?v=ef6bba42cf",
  "/icons/icon-512.png?v=ef6bba42cf",
  "/icons/icon-maskable-192.png?v=ef6bba42cf",
  "/icons/icon-maskable-512.png?v=ef6bba42cf",
  "/icons/badge-96.png?v=ef6bba42cf",
  "/sfx/tick.mp3?v=ef6bba42cf",
  "/sfx/slam.mp3?v=ef6bba42cf",
  "/sfx/reject.mp3?v=ef6bba42cf",
  "/sfx/thud.mp3?v=ef6bba42cf",
  "/sfx/undo.mp3?v=ef6bba42cf",
  "/sfx/clear.mp3?v=ef6bba42cf",
  "/sfx/hold-loop.mp3?v=ef6bba42cf",
  "/sfx/sheet.mp3?v=ef6bba42cf",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=ef6bba42cf",
  "/foley/chord-hold-loop.wav?v=ef6bba42cf",
  "/foley/chord-reject.wav?v=ef6bba42cf",
  "/foley/chord-sheet.wav?v=ef6bba42cf",
  "/foley/chord-slam.wav?v=ef6bba42cf",
  "/foley/chord-thud.wav?v=ef6bba42cf",
  "/foley/chord-tick.wav?v=ef6bba42cf",
  "/foley/chord-undo.wav?v=ef6bba42cf",
  "/foley/keys-clear.wav?v=ef6bba42cf",
  "/foley/keys-hold-loop.wav?v=ef6bba42cf",
  "/foley/keys-reject.wav?v=ef6bba42cf",
  "/foley/keys-sheet.wav?v=ef6bba42cf",
  "/foley/keys-slam.wav?v=ef6bba42cf",
  "/foley/keys-thud.wav?v=ef6bba42cf",
  "/foley/keys-tick.wav?v=ef6bba42cf",
  "/foley/keys-undo.wav?v=ef6bba42cf",
  "/foley/nocturne-clear.wav?v=ef6bba42cf",
  "/foley/nocturne-hold-loop.wav?v=ef6bba42cf",
  "/foley/nocturne-reject.wav?v=ef6bba42cf",
  "/foley/nocturne-sheet.wav?v=ef6bba42cf",
  "/foley/nocturne-slam.wav?v=ef6bba42cf",
  "/foley/nocturne-thud.wav?v=ef6bba42cf",
  "/foley/nocturne-tick.wav?v=ef6bba42cf",
  "/foley/nocturne-undo.wav?v=ef6bba42cf",
  "/foley/pearl-clear.wav?v=ef6bba42cf",
  "/foley/pearl-hold-loop.wav?v=ef6bba42cf",
  "/foley/pearl-reject.wav?v=ef6bba42cf",
  "/foley/pearl-sheet.wav?v=ef6bba42cf",
  "/foley/pearl-slam.wav?v=ef6bba42cf",
  "/foley/pearl-thud.wav?v=ef6bba42cf",
  "/foley/pearl-tick.wav?v=ef6bba42cf",
  "/foley/pearl-undo.wav?v=ef6bba42cf",
  "/foley/phase-clear.wav?v=ef6bba42cf",
  "/foley/phase-hold-loop.wav?v=ef6bba42cf",
  "/foley/phase-reject.wav?v=ef6bba42cf",
  "/foley/phase-sheet.wav?v=ef6bba42cf",
  "/foley/phase-slam.wav?v=ef6bba42cf",
  "/foley/phase-thud.wav?v=ef6bba42cf",
  "/foley/phase-tick.wav?v=ef6bba42cf",
  "/foley/phase-undo.wav?v=ef6bba42cf",
  "/foley/pixel-clear.wav?v=ef6bba42cf",
  "/foley/pixel-hold-loop.wav?v=ef6bba42cf",
  "/foley/pixel-reject.wav?v=ef6bba42cf",
  "/foley/pixel-sheet.wav?v=ef6bba42cf",
  "/foley/pixel-slam.wav?v=ef6bba42cf",
  "/foley/pixel-thud.wav?v=ef6bba42cf",
  "/foley/pixel-tick.wav?v=ef6bba42cf",
  "/foley/pixel-undo.wav?v=ef6bba42cf",
  "/foley/relay-clear.wav?v=ef6bba42cf",
  "/foley/relay-hold-loop.wav?v=ef6bba42cf",
  "/foley/relay-reject.wav?v=ef6bba42cf",
  "/foley/relay-sheet.wav?v=ef6bba42cf",
  "/foley/relay-slam.wav?v=ef6bba42cf",
  "/foley/relay-thud.wav?v=ef6bba42cf",
  "/foley/relay-tick.wav?v=ef6bba42cf",
  "/foley/relay-undo.wav?v=ef6bba42cf",
  "/foley/snap-clear.wav?v=ef6bba42cf",
  "/foley/snap-hold-loop.wav?v=ef6bba42cf",
  "/foley/snap-reject.wav?v=ef6bba42cf",
  "/foley/snap-sheet.wav?v=ef6bba42cf",
  "/foley/snap-slam.wav?v=ef6bba42cf",
  "/foley/snap-thud.wav?v=ef6bba42cf",
  "/foley/snap-tick.wav?v=ef6bba42cf",
  "/foley/snap-undo.wav?v=ef6bba42cf",
  "/foley/touch-clear.wav?v=ef6bba42cf",
  "/foley/touch-hold-loop.wav?v=ef6bba42cf",
  "/foley/touch-reject.wav?v=ef6bba42cf",
  "/foley/touch-sheet.wav?v=ef6bba42cf",
  "/foley/touch-slam.wav?v=ef6bba42cf",
  "/foley/touch-thud.wav?v=ef6bba42cf",
  "/foley/touch-tick.wav?v=ef6bba42cf",
  "/foley/touch-undo.wav?v=ef6bba42cf",
  "/foley/velvet-clear.wav?v=ef6bba42cf",
  "/foley/velvet-hold-loop.wav?v=ef6bba42cf",
  "/foley/velvet-reject.wav?v=ef6bba42cf",
  "/foley/velvet-sheet.wav?v=ef6bba42cf",
  "/foley/velvet-slam.wav?v=ef6bba42cf",
  "/foley/velvet-thud.wav?v=ef6bba42cf",
  "/foley/velvet-tick.wav?v=ef6bba42cf",
  "/foley/velvet-undo.wav?v=ef6bba42cf",
  "/voice/mc-approved-alt.wav?v=ef6bba42cf",
  "/voice/mc-approved-en.wav?v=ef6bba42cf",
  "/voice/mc-approved.wav?v=ef6bba42cf",
  "/voice/mc-ask.wav?v=ef6bba42cf",
  "/voice/mc-back.wav?v=ef6bba42cf",
  "/voice/mc-cancelled.wav?v=ef6bba42cf",
  "/voice/mc-card.wav?v=ef6bba42cf",
  "/voice/mc-check.wav?v=ef6bba42cf",
  "/voice/mc-checking.wav?v=ef6bba42cf",
  "/voice/mc-delivered.wav?v=ef6bba42cf",
  "/voice/mc-double.wav?v=ef6bba42cf",
  "/voice/mc-got-it.wav?v=ef6bba42cf",
  "/voice/mc-next.wav?v=ef6bba42cf",
  "/voice/mc-note.wav?v=ef6bba42cf",
  "/voice/mc-pyun.wav?v=ef6bba42cf",
  "/voice/mc-quick.wav?v=ef6bba42cf",
  "/voice/mc-received.wav?v=ef6bba42cf",
  "/voice/mc-restored.wav?v=ef6bba42cf",
  "/voice/mc-send-it.wav?v=ef6bba42cf",
  "/voice/mc-sending-alt.wav?v=ef6bba42cf",
  "/voice/mc-sending.wav?v=ef6bba42cf",
  "/voice/mc-sent-en.wav?v=ef6bba42cf",
  "/voice/mc-sent.wav?v=ef6bba42cf",
  "/voice/mc-shupa.wav?v=ef6bba42cf",
  "/voice/mc-shushu.wav?v=ef6bba42cf",
  "/voice/mc-tell.wav?v=ef6bba42cf",
  "/voice/mc-twirl.wav?v=ef6bba42cf",
  "/voice/mc-undo-en.wav?v=ef6bba42cf",
  "/voice/mc-undo.wav?v=ef6bba42cf",
  "/voice/se-brass.wav?v=ef6bba42cf",
  "/voice/se-coins.wav?v=ef6bba42cf",
  "/voice/se-doubletake.wav?v=ef6bba42cf",
  "/voice/se-drip.wav?v=ef6bba42cf",
  "/voice/se-fly.wav?v=ef6bba42cf",
  "/voice/se-launch.wav?v=ef6bba42cf",
  "/voice/se-mail.wav?v=ef6bba42cf",
  "/voice/se-pencil.wav?v=ef6bba42cf",
  "/voice/se-pips.wav?v=ef6bba42cf",
  "/voice/se-pizz.wav?v=ef6bba42cf",
  "/voice/se-receipt.wav?v=ef6bba42cf",
  "/voice/se-register.wav?v=ef6bba42cf",
  "/voice/se-rewind.wav?v=ef6bba42cf",
  "/voice/se-roll.wav?v=ef6bba42cf",
  "/voice/se-scratch.wav?v=ef6bba42cf",
  "/voice/se-sling.wav?v=ef6bba42cf",
  "/voice/se-spring.wav?v=ef6bba42cf",
  "/voice/se-stamp.wav?v=ef6bba42cf",
  "/voice/se-type.wav?v=ef6bba42cf"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=ef6bba42cf"')) throw Error("Version mismatch");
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
  const base = { icon: "/icons/icon-192.png?v=ef6bba42cf", badge: "/icons/badge-96.png?v=ef6bba42cf", renotify: false };
  if (!msg) return { title: "SwipeDeck", options: { ...base, body: text.fixed, tag: "swipedeck-inbox", data: {} } };
  if (msg.kind === "test") return { title: "SwipeDeck", options: { ...base, body: text.test, tag: "test", data: {} } };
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
