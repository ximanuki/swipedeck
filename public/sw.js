// SWIPEDECK service worker (asset version d202d29d34).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-d202d29d34";
const SHELL = [
  "/favicon.svg?v=d202d29d34",
  "/skin-init.js?v=d202d29d34",
  "/styles.css?v=d202d29d34",
  "/dist/app.js?v=d202d29d34",
  "/manifest.webmanifest?v=d202d29d34",
  "/icons/icon-192.png?v=d202d29d34",
  "/icons/icon-512.png?v=d202d29d34",
  "/icons/icon-maskable-192.png?v=d202d29d34",
  "/icons/icon-maskable-512.png?v=d202d29d34",
  "/sfx/tick.mp3?v=d202d29d34",
  "/sfx/slam.mp3?v=d202d29d34",
  "/sfx/reject.mp3?v=d202d29d34",
  "/sfx/thud.mp3?v=d202d29d34",
  "/sfx/undo.mp3?v=d202d29d34",
  "/sfx/clear.mp3?v=d202d29d34",
  "/sfx/hold-loop.mp3?v=d202d29d34",
  "/sfx/sheet.mp3?v=d202d29d34",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=d202d29d34",
  "/foley/chord-hold-loop.wav?v=d202d29d34",
  "/foley/chord-reject.wav?v=d202d29d34",
  "/foley/chord-sheet.wav?v=d202d29d34",
  "/foley/chord-slam.wav?v=d202d29d34",
  "/foley/chord-thud.wav?v=d202d29d34",
  "/foley/chord-tick.wav?v=d202d29d34",
  "/foley/chord-undo.wav?v=d202d29d34",
  "/foley/keys-clear.wav?v=d202d29d34",
  "/foley/keys-hold-loop.wav?v=d202d29d34",
  "/foley/keys-reject.wav?v=d202d29d34",
  "/foley/keys-sheet.wav?v=d202d29d34",
  "/foley/keys-slam.wav?v=d202d29d34",
  "/foley/keys-thud.wav?v=d202d29d34",
  "/foley/keys-tick.wav?v=d202d29d34",
  "/foley/keys-undo.wav?v=d202d29d34",
  "/foley/nocturne-clear.wav?v=d202d29d34",
  "/foley/nocturne-hold-loop.wav?v=d202d29d34",
  "/foley/nocturne-reject.wav?v=d202d29d34",
  "/foley/nocturne-sheet.wav?v=d202d29d34",
  "/foley/nocturne-slam.wav?v=d202d29d34",
  "/foley/nocturne-thud.wav?v=d202d29d34",
  "/foley/nocturne-tick.wav?v=d202d29d34",
  "/foley/nocturne-undo.wav?v=d202d29d34",
  "/foley/pearl-clear.wav?v=d202d29d34",
  "/foley/pearl-hold-loop.wav?v=d202d29d34",
  "/foley/pearl-reject.wav?v=d202d29d34",
  "/foley/pearl-sheet.wav?v=d202d29d34",
  "/foley/pearl-slam.wav?v=d202d29d34",
  "/foley/pearl-thud.wav?v=d202d29d34",
  "/foley/pearl-tick.wav?v=d202d29d34",
  "/foley/pearl-undo.wav?v=d202d29d34",
  "/foley/phase-clear.wav?v=d202d29d34",
  "/foley/phase-hold-loop.wav?v=d202d29d34",
  "/foley/phase-reject.wav?v=d202d29d34",
  "/foley/phase-sheet.wav?v=d202d29d34",
  "/foley/phase-slam.wav?v=d202d29d34",
  "/foley/phase-thud.wav?v=d202d29d34",
  "/foley/phase-tick.wav?v=d202d29d34",
  "/foley/phase-undo.wav?v=d202d29d34",
  "/foley/pixel-clear.wav?v=d202d29d34",
  "/foley/pixel-hold-loop.wav?v=d202d29d34",
  "/foley/pixel-reject.wav?v=d202d29d34",
  "/foley/pixel-sheet.wav?v=d202d29d34",
  "/foley/pixel-slam.wav?v=d202d29d34",
  "/foley/pixel-thud.wav?v=d202d29d34",
  "/foley/pixel-tick.wav?v=d202d29d34",
  "/foley/pixel-undo.wav?v=d202d29d34",
  "/foley/relay-clear.wav?v=d202d29d34",
  "/foley/relay-hold-loop.wav?v=d202d29d34",
  "/foley/relay-reject.wav?v=d202d29d34",
  "/foley/relay-sheet.wav?v=d202d29d34",
  "/foley/relay-slam.wav?v=d202d29d34",
  "/foley/relay-thud.wav?v=d202d29d34",
  "/foley/relay-tick.wav?v=d202d29d34",
  "/foley/relay-undo.wav?v=d202d29d34",
  "/foley/snap-clear.wav?v=d202d29d34",
  "/foley/snap-hold-loop.wav?v=d202d29d34",
  "/foley/snap-reject.wav?v=d202d29d34",
  "/foley/snap-sheet.wav?v=d202d29d34",
  "/foley/snap-slam.wav?v=d202d29d34",
  "/foley/snap-thud.wav?v=d202d29d34",
  "/foley/snap-tick.wav?v=d202d29d34",
  "/foley/snap-undo.wav?v=d202d29d34",
  "/foley/touch-clear.wav?v=d202d29d34",
  "/foley/touch-hold-loop.wav?v=d202d29d34",
  "/foley/touch-reject.wav?v=d202d29d34",
  "/foley/touch-sheet.wav?v=d202d29d34",
  "/foley/touch-slam.wav?v=d202d29d34",
  "/foley/touch-thud.wav?v=d202d29d34",
  "/foley/touch-tick.wav?v=d202d29d34",
  "/foley/touch-undo.wav?v=d202d29d34",
  "/foley/velvet-clear.wav?v=d202d29d34",
  "/foley/velvet-hold-loop.wav?v=d202d29d34",
  "/foley/velvet-reject.wav?v=d202d29d34",
  "/foley/velvet-sheet.wav?v=d202d29d34",
  "/foley/velvet-slam.wav?v=d202d29d34",
  "/foley/velvet-thud.wav?v=d202d29d34",
  "/foley/velvet-tick.wav?v=d202d29d34",
  "/foley/velvet-undo.wav?v=d202d29d34",
  "/voice/mc-approved-alt.wav?v=d202d29d34",
  "/voice/mc-approved-en.wav?v=d202d29d34",
  "/voice/mc-approved.wav?v=d202d29d34",
  "/voice/mc-ask.wav?v=d202d29d34",
  "/voice/mc-back.wav?v=d202d29d34",
  "/voice/mc-cancelled.wav?v=d202d29d34",
  "/voice/mc-card.wav?v=d202d29d34",
  "/voice/mc-check.wav?v=d202d29d34",
  "/voice/mc-checking.wav?v=d202d29d34",
  "/voice/mc-delivered.wav?v=d202d29d34",
  "/voice/mc-double.wav?v=d202d29d34",
  "/voice/mc-got-it.wav?v=d202d29d34",
  "/voice/mc-next.wav?v=d202d29d34",
  "/voice/mc-note.wav?v=d202d29d34",
  "/voice/mc-pyun.wav?v=d202d29d34",
  "/voice/mc-quick.wav?v=d202d29d34",
  "/voice/mc-received.wav?v=d202d29d34",
  "/voice/mc-restored.wav?v=d202d29d34",
  "/voice/mc-send-it.wav?v=d202d29d34",
  "/voice/mc-sending-alt.wav?v=d202d29d34",
  "/voice/mc-sending.wav?v=d202d29d34",
  "/voice/mc-sent-en.wav?v=d202d29d34",
  "/voice/mc-sent.wav?v=d202d29d34",
  "/voice/mc-shupa.wav?v=d202d29d34",
  "/voice/mc-shushu.wav?v=d202d29d34",
  "/voice/mc-tell.wav?v=d202d29d34",
  "/voice/mc-twirl.wav?v=d202d29d34",
  "/voice/mc-undo-en.wav?v=d202d29d34",
  "/voice/mc-undo.wav?v=d202d29d34",
  "/voice/se-brass.wav?v=d202d29d34",
  "/voice/se-coins.wav?v=d202d29d34",
  "/voice/se-doubletake.wav?v=d202d29d34",
  "/voice/se-drip.wav?v=d202d29d34",
  "/voice/se-fly.wav?v=d202d29d34",
  "/voice/se-launch.wav?v=d202d29d34",
  "/voice/se-mail.wav?v=d202d29d34",
  "/voice/se-pencil.wav?v=d202d29d34",
  "/voice/se-pips.wav?v=d202d29d34",
  "/voice/se-pizz.wav?v=d202d29d34",
  "/voice/se-receipt.wav?v=d202d29d34",
  "/voice/se-register.wav?v=d202d29d34",
  "/voice/se-rewind.wav?v=d202d29d34",
  "/voice/se-roll.wav?v=d202d29d34",
  "/voice/se-scratch.wav?v=d202d29d34",
  "/voice/se-sling.wav?v=d202d29d34",
  "/voice/se-spring.wav?v=d202d29d34",
  "/voice/se-stamp.wav?v=d202d29d34",
  "/voice/se-type.wav?v=d202d29d34"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=d202d29d34"')) throw Error("Version mismatch");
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

// Visible notification for every Apple Web Push, including while the app is
// closed. Never display supplied data, follow a payload URL or submit an answer.
self.addEventListener("push", (event) => {
  const ja = self.navigator.language?.startsWith("ja");
  event.waitUntil(self.registration.showNotification("SwipeDeck", {
    body: ja ? "新しい質問が届きました。" : "New questions in your inbox.",
    tag: "swipedeck-inbox", icon: "/icons/icon-192.png",
  }));
});

// The only paths a tap may follow: one card or one chat on this origin. Everything else, including
// a Web Push notification (which carries no data), opens the inbox. The page validates them again.
const OPEN_PATH = /^\/\?open=(?:card&id=[\w%.~!'()*-]+|chat&agent=[\w%.~!'()*-]+&channel=[0-9a-f]{32})$/;

function openPathOf(notification) {
  const path = notification.data?.path;
  return typeof path === "string" && path.length <= 2048 && OPEN_PATH.test(path) ? path : null;
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = openPathOf(event.notification);
  event.waitUntil((async () => {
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
    await self.clients.openWindow(origin + (path ?? "/"));
  })());
});
