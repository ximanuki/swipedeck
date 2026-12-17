// SWIPEDECK service worker (asset version 512d93e31c).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-512d93e31c";
const SHELL = [
  "/favicon.svg?v=512d93e31c",
  "/skin-init.js?v=512d93e31c",
  "/styles.css?v=512d93e31c",
  "/dist/app.js?v=512d93e31c",
  "/manifest.webmanifest?v=512d93e31c",
  "/icons/icon-192.png?v=512d93e31c",
  "/icons/icon-512.png?v=512d93e31c",
  "/icons/icon-maskable-192.png?v=512d93e31c",
  "/icons/icon-maskable-512.png?v=512d93e31c",
  "/sfx/tick.mp3?v=512d93e31c",
  "/sfx/slam.mp3?v=512d93e31c",
  "/sfx/reject.mp3?v=512d93e31c",
  "/sfx/thud.mp3?v=512d93e31c",
  "/sfx/undo.mp3?v=512d93e31c",
  "/sfx/clear.mp3?v=512d93e31c",
  "/sfx/hold-loop.mp3?v=512d93e31c",
  "/sfx/sheet.mp3?v=512d93e31c",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=512d93e31c",
  "/foley/chord-hold-loop.wav?v=512d93e31c",
  "/foley/chord-reject.wav?v=512d93e31c",
  "/foley/chord-sheet.wav?v=512d93e31c",
  "/foley/chord-slam.wav?v=512d93e31c",
  "/foley/chord-thud.wav?v=512d93e31c",
  "/foley/chord-tick.wav?v=512d93e31c",
  "/foley/chord-undo.wav?v=512d93e31c",
  "/foley/keys-clear.wav?v=512d93e31c",
  "/foley/keys-hold-loop.wav?v=512d93e31c",
  "/foley/keys-reject.wav?v=512d93e31c",
  "/foley/keys-sheet.wav?v=512d93e31c",
  "/foley/keys-slam.wav?v=512d93e31c",
  "/foley/keys-thud.wav?v=512d93e31c",
  "/foley/keys-tick.wav?v=512d93e31c",
  "/foley/keys-undo.wav?v=512d93e31c",
  "/foley/nocturne-clear.wav?v=512d93e31c",
  "/foley/nocturne-hold-loop.wav?v=512d93e31c",
  "/foley/nocturne-reject.wav?v=512d93e31c",
  "/foley/nocturne-sheet.wav?v=512d93e31c",
  "/foley/nocturne-slam.wav?v=512d93e31c",
  "/foley/nocturne-thud.wav?v=512d93e31c",
  "/foley/nocturne-tick.wav?v=512d93e31c",
  "/foley/nocturne-undo.wav?v=512d93e31c",
  "/foley/pearl-clear.wav?v=512d93e31c",
  "/foley/pearl-hold-loop.wav?v=512d93e31c",
  "/foley/pearl-reject.wav?v=512d93e31c",
  "/foley/pearl-sheet.wav?v=512d93e31c",
  "/foley/pearl-slam.wav?v=512d93e31c",
  "/foley/pearl-thud.wav?v=512d93e31c",
  "/foley/pearl-tick.wav?v=512d93e31c",
  "/foley/pearl-undo.wav?v=512d93e31c",
  "/foley/phase-clear.wav?v=512d93e31c",
  "/foley/phase-hold-loop.wav?v=512d93e31c",
  "/foley/phase-reject.wav?v=512d93e31c",
  "/foley/phase-sheet.wav?v=512d93e31c",
  "/foley/phase-slam.wav?v=512d93e31c",
  "/foley/phase-thud.wav?v=512d93e31c",
  "/foley/phase-tick.wav?v=512d93e31c",
  "/foley/phase-undo.wav?v=512d93e31c",
  "/foley/pixel-clear.wav?v=512d93e31c",
  "/foley/pixel-hold-loop.wav?v=512d93e31c",
  "/foley/pixel-reject.wav?v=512d93e31c",
  "/foley/pixel-sheet.wav?v=512d93e31c",
  "/foley/pixel-slam.wav?v=512d93e31c",
  "/foley/pixel-thud.wav?v=512d93e31c",
  "/foley/pixel-tick.wav?v=512d93e31c",
  "/foley/pixel-undo.wav?v=512d93e31c",
  "/foley/relay-clear.wav?v=512d93e31c",
  "/foley/relay-hold-loop.wav?v=512d93e31c",
  "/foley/relay-reject.wav?v=512d93e31c",
  "/foley/relay-sheet.wav?v=512d93e31c",
  "/foley/relay-slam.wav?v=512d93e31c",
  "/foley/relay-thud.wav?v=512d93e31c",
  "/foley/relay-tick.wav?v=512d93e31c",
  "/foley/relay-undo.wav?v=512d93e31c",
  "/foley/snap-clear.wav?v=512d93e31c",
  "/foley/snap-hold-loop.wav?v=512d93e31c",
  "/foley/snap-reject.wav?v=512d93e31c",
  "/foley/snap-sheet.wav?v=512d93e31c",
  "/foley/snap-slam.wav?v=512d93e31c",
  "/foley/snap-thud.wav?v=512d93e31c",
  "/foley/snap-tick.wav?v=512d93e31c",
  "/foley/snap-undo.wav?v=512d93e31c",
  "/foley/touch-clear.wav?v=512d93e31c",
  "/foley/touch-hold-loop.wav?v=512d93e31c",
  "/foley/touch-reject.wav?v=512d93e31c",
  "/foley/touch-sheet.wav?v=512d93e31c",
  "/foley/touch-slam.wav?v=512d93e31c",
  "/foley/touch-thud.wav?v=512d93e31c",
  "/foley/touch-tick.wav?v=512d93e31c",
  "/foley/touch-undo.wav?v=512d93e31c",
  "/foley/velvet-clear.wav?v=512d93e31c",
  "/foley/velvet-hold-loop.wav?v=512d93e31c",
  "/foley/velvet-reject.wav?v=512d93e31c",
  "/foley/velvet-sheet.wav?v=512d93e31c",
  "/foley/velvet-slam.wav?v=512d93e31c",
  "/foley/velvet-thud.wav?v=512d93e31c",
  "/foley/velvet-tick.wav?v=512d93e31c",
  "/foley/velvet-undo.wav?v=512d93e31c",
  "/voice/mc-approved-alt.wav?v=512d93e31c",
  "/voice/mc-approved-en.wav?v=512d93e31c",
  "/voice/mc-approved.wav?v=512d93e31c",
  "/voice/mc-ask.wav?v=512d93e31c",
  "/voice/mc-back.wav?v=512d93e31c",
  "/voice/mc-cancelled.wav?v=512d93e31c",
  "/voice/mc-card.wav?v=512d93e31c",
  "/voice/mc-check.wav?v=512d93e31c",
  "/voice/mc-checking.wav?v=512d93e31c",
  "/voice/mc-delivered.wav?v=512d93e31c",
  "/voice/mc-double.wav?v=512d93e31c",
  "/voice/mc-got-it.wav?v=512d93e31c",
  "/voice/mc-next.wav?v=512d93e31c",
  "/voice/mc-note.wav?v=512d93e31c",
  "/voice/mc-pyun.wav?v=512d93e31c",
  "/voice/mc-quick.wav?v=512d93e31c",
  "/voice/mc-received.wav?v=512d93e31c",
  "/voice/mc-restored.wav?v=512d93e31c",
  "/voice/mc-send-it.wav?v=512d93e31c",
  "/voice/mc-sending-alt.wav?v=512d93e31c",
  "/voice/mc-sending.wav?v=512d93e31c",
  "/voice/mc-sent-en.wav?v=512d93e31c",
  "/voice/mc-sent.wav?v=512d93e31c",
  "/voice/mc-shupa.wav?v=512d93e31c",
  "/voice/mc-shushu.wav?v=512d93e31c",
  "/voice/mc-tell.wav?v=512d93e31c",
  "/voice/mc-twirl.wav?v=512d93e31c",
  "/voice/mc-undo-en.wav?v=512d93e31c",
  "/voice/mc-undo.wav?v=512d93e31c",
  "/voice/se-brass.wav?v=512d93e31c",
  "/voice/se-coins.wav?v=512d93e31c",
  "/voice/se-doubletake.wav?v=512d93e31c",
  "/voice/se-drip.wav?v=512d93e31c",
  "/voice/se-fly.wav?v=512d93e31c",
  "/voice/se-launch.wav?v=512d93e31c",
  "/voice/se-mail.wav?v=512d93e31c",
  "/voice/se-pencil.wav?v=512d93e31c",
  "/voice/se-pips.wav?v=512d93e31c",
  "/voice/se-pizz.wav?v=512d93e31c",
  "/voice/se-receipt.wav?v=512d93e31c",
  "/voice/se-register.wav?v=512d93e31c",
  "/voice/se-rewind.wav?v=512d93e31c",
  "/voice/se-roll.wav?v=512d93e31c",
  "/voice/se-scratch.wav?v=512d93e31c",
  "/voice/se-sling.wav?v=512d93e31c",
  "/voice/se-spring.wav?v=512d93e31c",
  "/voice/se-stamp.wav?v=512d93e31c",
  "/voice/se-type.wav?v=512d93e31c"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=512d93e31c"')) throw Error("Version mismatch");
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
