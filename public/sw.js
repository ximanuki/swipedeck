// SWIPEDECK service worker (asset version 192114354e).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-192114354e";
const SHELL = [
  "/favicon.svg?v=192114354e",
  "/skin-init.js?v=192114354e",
  "/styles.css?v=192114354e",
  "/dist/app.js?v=192114354e",
  "/manifest.webmanifest?v=192114354e",
  "/icons/icon-192.png?v=192114354e",
  "/icons/icon-512.png?v=192114354e",
  "/icons/icon-maskable-192.png?v=192114354e",
  "/icons/icon-maskable-512.png?v=192114354e",
  "/sfx/tick.mp3?v=192114354e",
  "/sfx/slam.mp3?v=192114354e",
  "/sfx/reject.mp3?v=192114354e",
  "/sfx/thud.mp3?v=192114354e",
  "/sfx/undo.mp3?v=192114354e",
  "/sfx/clear.mp3?v=192114354e",
  "/sfx/hold-loop.mp3?v=192114354e",
  "/sfx/sheet.mp3?v=192114354e",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=192114354e",
  "/foley/chord-hold-loop.wav?v=192114354e",
  "/foley/chord-reject.wav?v=192114354e",
  "/foley/chord-sheet.wav?v=192114354e",
  "/foley/chord-slam.wav?v=192114354e",
  "/foley/chord-thud.wav?v=192114354e",
  "/foley/chord-tick.wav?v=192114354e",
  "/foley/chord-undo.wav?v=192114354e",
  "/foley/keys-clear.wav?v=192114354e",
  "/foley/keys-hold-loop.wav?v=192114354e",
  "/foley/keys-reject.wav?v=192114354e",
  "/foley/keys-sheet.wav?v=192114354e",
  "/foley/keys-slam.wav?v=192114354e",
  "/foley/keys-thud.wav?v=192114354e",
  "/foley/keys-tick.wav?v=192114354e",
  "/foley/keys-undo.wav?v=192114354e",
  "/foley/nocturne-clear.wav?v=192114354e",
  "/foley/nocturne-hold-loop.wav?v=192114354e",
  "/foley/nocturne-reject.wav?v=192114354e",
  "/foley/nocturne-sheet.wav?v=192114354e",
  "/foley/nocturne-slam.wav?v=192114354e",
  "/foley/nocturne-thud.wav?v=192114354e",
  "/foley/nocturne-tick.wav?v=192114354e",
  "/foley/nocturne-undo.wav?v=192114354e",
  "/foley/pearl-clear.wav?v=192114354e",
  "/foley/pearl-hold-loop.wav?v=192114354e",
  "/foley/pearl-reject.wav?v=192114354e",
  "/foley/pearl-sheet.wav?v=192114354e",
  "/foley/pearl-slam.wav?v=192114354e",
  "/foley/pearl-thud.wav?v=192114354e",
  "/foley/pearl-tick.wav?v=192114354e",
  "/foley/pearl-undo.wav?v=192114354e",
  "/foley/phase-clear.wav?v=192114354e",
  "/foley/phase-hold-loop.wav?v=192114354e",
  "/foley/phase-reject.wav?v=192114354e",
  "/foley/phase-sheet.wav?v=192114354e",
  "/foley/phase-slam.wav?v=192114354e",
  "/foley/phase-thud.wav?v=192114354e",
  "/foley/phase-tick.wav?v=192114354e",
  "/foley/phase-undo.wav?v=192114354e",
  "/foley/pixel-clear.wav?v=192114354e",
  "/foley/pixel-hold-loop.wav?v=192114354e",
  "/foley/pixel-reject.wav?v=192114354e",
  "/foley/pixel-sheet.wav?v=192114354e",
  "/foley/pixel-slam.wav?v=192114354e",
  "/foley/pixel-thud.wav?v=192114354e",
  "/foley/pixel-tick.wav?v=192114354e",
  "/foley/pixel-undo.wav?v=192114354e",
  "/foley/relay-clear.wav?v=192114354e",
  "/foley/relay-hold-loop.wav?v=192114354e",
  "/foley/relay-reject.wav?v=192114354e",
  "/foley/relay-sheet.wav?v=192114354e",
  "/foley/relay-slam.wav?v=192114354e",
  "/foley/relay-thud.wav?v=192114354e",
  "/foley/relay-tick.wav?v=192114354e",
  "/foley/relay-undo.wav?v=192114354e",
  "/foley/snap-clear.wav?v=192114354e",
  "/foley/snap-hold-loop.wav?v=192114354e",
  "/foley/snap-reject.wav?v=192114354e",
  "/foley/snap-sheet.wav?v=192114354e",
  "/foley/snap-slam.wav?v=192114354e",
  "/foley/snap-thud.wav?v=192114354e",
  "/foley/snap-tick.wav?v=192114354e",
  "/foley/snap-undo.wav?v=192114354e",
  "/foley/touch-clear.wav?v=192114354e",
  "/foley/touch-hold-loop.wav?v=192114354e",
  "/foley/touch-reject.wav?v=192114354e",
  "/foley/touch-sheet.wav?v=192114354e",
  "/foley/touch-slam.wav?v=192114354e",
  "/foley/touch-thud.wav?v=192114354e",
  "/foley/touch-tick.wav?v=192114354e",
  "/foley/touch-undo.wav?v=192114354e",
  "/foley/velvet-clear.wav?v=192114354e",
  "/foley/velvet-hold-loop.wav?v=192114354e",
  "/foley/velvet-reject.wav?v=192114354e",
  "/foley/velvet-sheet.wav?v=192114354e",
  "/foley/velvet-slam.wav?v=192114354e",
  "/foley/velvet-thud.wav?v=192114354e",
  "/foley/velvet-tick.wav?v=192114354e",
  "/foley/velvet-undo.wav?v=192114354e",
  "/voice/mc-approved-alt.wav?v=192114354e",
  "/voice/mc-approved-en.wav?v=192114354e",
  "/voice/mc-approved.wav?v=192114354e",
  "/voice/mc-ask.wav?v=192114354e",
  "/voice/mc-back.wav?v=192114354e",
  "/voice/mc-cancelled.wav?v=192114354e",
  "/voice/mc-card.wav?v=192114354e",
  "/voice/mc-check.wav?v=192114354e",
  "/voice/mc-checking.wav?v=192114354e",
  "/voice/mc-delivered.wav?v=192114354e",
  "/voice/mc-double.wav?v=192114354e",
  "/voice/mc-got-it.wav?v=192114354e",
  "/voice/mc-next.wav?v=192114354e",
  "/voice/mc-note.wav?v=192114354e",
  "/voice/mc-pyun.wav?v=192114354e",
  "/voice/mc-quick.wav?v=192114354e",
  "/voice/mc-received.wav?v=192114354e",
  "/voice/mc-restored.wav?v=192114354e",
  "/voice/mc-send-it.wav?v=192114354e",
  "/voice/mc-sending-alt.wav?v=192114354e",
  "/voice/mc-sending.wav?v=192114354e",
  "/voice/mc-sent-en.wav?v=192114354e",
  "/voice/mc-sent.wav?v=192114354e",
  "/voice/mc-shupa.wav?v=192114354e",
  "/voice/mc-shushu.wav?v=192114354e",
  "/voice/mc-tell.wav?v=192114354e",
  "/voice/mc-twirl.wav?v=192114354e",
  "/voice/mc-undo-en.wav?v=192114354e",
  "/voice/mc-undo.wav?v=192114354e",
  "/voice/se-brass.wav?v=192114354e",
  "/voice/se-coins.wav?v=192114354e",
  "/voice/se-doubletake.wav?v=192114354e",
  "/voice/se-drip.wav?v=192114354e",
  "/voice/se-fly.wav?v=192114354e",
  "/voice/se-launch.wav?v=192114354e",
  "/voice/se-mail.wav?v=192114354e",
  "/voice/se-pencil.wav?v=192114354e",
  "/voice/se-pips.wav?v=192114354e",
  "/voice/se-pizz.wav?v=192114354e",
  "/voice/se-receipt.wav?v=192114354e",
  "/voice/se-register.wav?v=192114354e",
  "/voice/se-rewind.wav?v=192114354e",
  "/voice/se-roll.wav?v=192114354e",
  "/voice/se-scratch.wav?v=192114354e",
  "/voice/se-sling.wav?v=192114354e",
  "/voice/se-spring.wav?v=192114354e",
  "/voice/se-stamp.wav?v=192114354e",
  "/voice/se-type.wav?v=192114354e"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=192114354e"')) throw Error("Version mismatch");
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
