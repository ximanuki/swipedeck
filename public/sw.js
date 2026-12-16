// SWIPEDECK service worker (asset version b79db09ddf).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-b79db09ddf";
const SHELL = [
  "/favicon.svg?v=b79db09ddf",
  "/skin-init.js?v=b79db09ddf",
  "/styles.css?v=b79db09ddf",
  "/dist/app.js?v=b79db09ddf",
  "/manifest.webmanifest?v=b79db09ddf",
  "/icons/icon-192.png?v=b79db09ddf",
  "/icons/icon-512.png?v=b79db09ddf",
  "/icons/icon-maskable-192.png?v=b79db09ddf",
  "/icons/icon-maskable-512.png?v=b79db09ddf",
  "/sfx/tick.mp3?v=b79db09ddf",
  "/sfx/slam.mp3?v=b79db09ddf",
  "/sfx/reject.mp3?v=b79db09ddf",
  "/sfx/thud.mp3?v=b79db09ddf",
  "/sfx/undo.mp3?v=b79db09ddf",
  "/sfx/clear.mp3?v=b79db09ddf",
  "/sfx/hold-loop.mp3?v=b79db09ddf",
  "/sfx/sheet.mp3?v=b79db09ddf",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=b79db09ddf",
  "/foley/chord-hold-loop.wav?v=b79db09ddf",
  "/foley/chord-reject.wav?v=b79db09ddf",
  "/foley/chord-sheet.wav?v=b79db09ddf",
  "/foley/chord-slam.wav?v=b79db09ddf",
  "/foley/chord-thud.wav?v=b79db09ddf",
  "/foley/chord-tick.wav?v=b79db09ddf",
  "/foley/chord-undo.wav?v=b79db09ddf",
  "/foley/keys-clear.wav?v=b79db09ddf",
  "/foley/keys-hold-loop.wav?v=b79db09ddf",
  "/foley/keys-reject.wav?v=b79db09ddf",
  "/foley/keys-sheet.wav?v=b79db09ddf",
  "/foley/keys-slam.wav?v=b79db09ddf",
  "/foley/keys-thud.wav?v=b79db09ddf",
  "/foley/keys-tick.wav?v=b79db09ddf",
  "/foley/keys-undo.wav?v=b79db09ddf",
  "/foley/nocturne-clear.wav?v=b79db09ddf",
  "/foley/nocturne-hold-loop.wav?v=b79db09ddf",
  "/foley/nocturne-reject.wav?v=b79db09ddf",
  "/foley/nocturne-sheet.wav?v=b79db09ddf",
  "/foley/nocturne-slam.wav?v=b79db09ddf",
  "/foley/nocturne-thud.wav?v=b79db09ddf",
  "/foley/nocturne-tick.wav?v=b79db09ddf",
  "/foley/nocturne-undo.wav?v=b79db09ddf",
  "/foley/pearl-clear.wav?v=b79db09ddf",
  "/foley/pearl-hold-loop.wav?v=b79db09ddf",
  "/foley/pearl-reject.wav?v=b79db09ddf",
  "/foley/pearl-sheet.wav?v=b79db09ddf",
  "/foley/pearl-slam.wav?v=b79db09ddf",
  "/foley/pearl-thud.wav?v=b79db09ddf",
  "/foley/pearl-tick.wav?v=b79db09ddf",
  "/foley/pearl-undo.wav?v=b79db09ddf",
  "/foley/phase-clear.wav?v=b79db09ddf",
  "/foley/phase-hold-loop.wav?v=b79db09ddf",
  "/foley/phase-reject.wav?v=b79db09ddf",
  "/foley/phase-sheet.wav?v=b79db09ddf",
  "/foley/phase-slam.wav?v=b79db09ddf",
  "/foley/phase-thud.wav?v=b79db09ddf",
  "/foley/phase-tick.wav?v=b79db09ddf",
  "/foley/phase-undo.wav?v=b79db09ddf",
  "/foley/pixel-clear.wav?v=b79db09ddf",
  "/foley/pixel-hold-loop.wav?v=b79db09ddf",
  "/foley/pixel-reject.wav?v=b79db09ddf",
  "/foley/pixel-sheet.wav?v=b79db09ddf",
  "/foley/pixel-slam.wav?v=b79db09ddf",
  "/foley/pixel-thud.wav?v=b79db09ddf",
  "/foley/pixel-tick.wav?v=b79db09ddf",
  "/foley/pixel-undo.wav?v=b79db09ddf",
  "/foley/relay-clear.wav?v=b79db09ddf",
  "/foley/relay-hold-loop.wav?v=b79db09ddf",
  "/foley/relay-reject.wav?v=b79db09ddf",
  "/foley/relay-sheet.wav?v=b79db09ddf",
  "/foley/relay-slam.wav?v=b79db09ddf",
  "/foley/relay-thud.wav?v=b79db09ddf",
  "/foley/relay-tick.wav?v=b79db09ddf",
  "/foley/relay-undo.wav?v=b79db09ddf",
  "/foley/snap-clear.wav?v=b79db09ddf",
  "/foley/snap-hold-loop.wav?v=b79db09ddf",
  "/foley/snap-reject.wav?v=b79db09ddf",
  "/foley/snap-sheet.wav?v=b79db09ddf",
  "/foley/snap-slam.wav?v=b79db09ddf",
  "/foley/snap-thud.wav?v=b79db09ddf",
  "/foley/snap-tick.wav?v=b79db09ddf",
  "/foley/snap-undo.wav?v=b79db09ddf",
  "/foley/touch-clear.wav?v=b79db09ddf",
  "/foley/touch-hold-loop.wav?v=b79db09ddf",
  "/foley/touch-reject.wav?v=b79db09ddf",
  "/foley/touch-sheet.wav?v=b79db09ddf",
  "/foley/touch-slam.wav?v=b79db09ddf",
  "/foley/touch-thud.wav?v=b79db09ddf",
  "/foley/touch-tick.wav?v=b79db09ddf",
  "/foley/touch-undo.wav?v=b79db09ddf",
  "/foley/velvet-clear.wav?v=b79db09ddf",
  "/foley/velvet-hold-loop.wav?v=b79db09ddf",
  "/foley/velvet-reject.wav?v=b79db09ddf",
  "/foley/velvet-sheet.wav?v=b79db09ddf",
  "/foley/velvet-slam.wav?v=b79db09ddf",
  "/foley/velvet-thud.wav?v=b79db09ddf",
  "/foley/velvet-tick.wav?v=b79db09ddf",
  "/foley/velvet-undo.wav?v=b79db09ddf",
  "/voice/mc-approved-alt.wav?v=b79db09ddf",
  "/voice/mc-approved-en.wav?v=b79db09ddf",
  "/voice/mc-approved.wav?v=b79db09ddf",
  "/voice/mc-ask.wav?v=b79db09ddf",
  "/voice/mc-back.wav?v=b79db09ddf",
  "/voice/mc-cancelled.wav?v=b79db09ddf",
  "/voice/mc-card.wav?v=b79db09ddf",
  "/voice/mc-check.wav?v=b79db09ddf",
  "/voice/mc-checking.wav?v=b79db09ddf",
  "/voice/mc-delivered.wav?v=b79db09ddf",
  "/voice/mc-double.wav?v=b79db09ddf",
  "/voice/mc-got-it.wav?v=b79db09ddf",
  "/voice/mc-next.wav?v=b79db09ddf",
  "/voice/mc-note.wav?v=b79db09ddf",
  "/voice/mc-pyun.wav?v=b79db09ddf",
  "/voice/mc-quick.wav?v=b79db09ddf",
  "/voice/mc-received.wav?v=b79db09ddf",
  "/voice/mc-restored.wav?v=b79db09ddf",
  "/voice/mc-send-it.wav?v=b79db09ddf",
  "/voice/mc-sending-alt.wav?v=b79db09ddf",
  "/voice/mc-sending.wav?v=b79db09ddf",
  "/voice/mc-sent-en.wav?v=b79db09ddf",
  "/voice/mc-sent.wav?v=b79db09ddf",
  "/voice/mc-shupa.wav?v=b79db09ddf",
  "/voice/mc-shushu.wav?v=b79db09ddf",
  "/voice/mc-tell.wav?v=b79db09ddf",
  "/voice/mc-twirl.wav?v=b79db09ddf",
  "/voice/mc-undo-en.wav?v=b79db09ddf",
  "/voice/mc-undo.wav?v=b79db09ddf",
  "/voice/se-brass.wav?v=b79db09ddf",
  "/voice/se-coins.wav?v=b79db09ddf",
  "/voice/se-doubletake.wav?v=b79db09ddf",
  "/voice/se-drip.wav?v=b79db09ddf",
  "/voice/se-fly.wav?v=b79db09ddf",
  "/voice/se-launch.wav?v=b79db09ddf",
  "/voice/se-mail.wav?v=b79db09ddf",
  "/voice/se-pencil.wav?v=b79db09ddf",
  "/voice/se-pips.wav?v=b79db09ddf",
  "/voice/se-pizz.wav?v=b79db09ddf",
  "/voice/se-receipt.wav?v=b79db09ddf",
  "/voice/se-register.wav?v=b79db09ddf",
  "/voice/se-rewind.wav?v=b79db09ddf",
  "/voice/se-roll.wav?v=b79db09ddf",
  "/voice/se-scratch.wav?v=b79db09ddf",
  "/voice/se-sling.wav?v=b79db09ddf",
  "/voice/se-spring.wav?v=b79db09ddf",
  "/voice/se-stamp.wav?v=b79db09ddf",
  "/voice/se-type.wav?v=b79db09ddf"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=b79db09ddf"')) throw Error("Version mismatch");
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
