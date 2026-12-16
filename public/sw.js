// SWIPEDECK service worker (asset version d01083e8fd).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-d01083e8fd";
const SHELL = [
  "/favicon.svg?v=d01083e8fd",
  "/skin-init.js?v=d01083e8fd",
  "/styles.css?v=d01083e8fd",
  "/dist/app.js?v=d01083e8fd",
  "/manifest.webmanifest?v=d01083e8fd",
  "/icons/icon-192.png?v=d01083e8fd",
  "/icons/icon-512.png?v=d01083e8fd",
  "/icons/icon-maskable-192.png?v=d01083e8fd",
  "/icons/icon-maskable-512.png?v=d01083e8fd",
  "/sfx/tick.mp3?v=d01083e8fd",
  "/sfx/slam.mp3?v=d01083e8fd",
  "/sfx/reject.mp3?v=d01083e8fd",
  "/sfx/thud.mp3?v=d01083e8fd",
  "/sfx/undo.mp3?v=d01083e8fd",
  "/sfx/clear.mp3?v=d01083e8fd",
  "/sfx/hold-loop.mp3?v=d01083e8fd",
  "/sfx/sheet.mp3?v=d01083e8fd",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=d01083e8fd",
  "/foley/chord-hold-loop.wav?v=d01083e8fd",
  "/foley/chord-reject.wav?v=d01083e8fd",
  "/foley/chord-sheet.wav?v=d01083e8fd",
  "/foley/chord-slam.wav?v=d01083e8fd",
  "/foley/chord-thud.wav?v=d01083e8fd",
  "/foley/chord-tick.wav?v=d01083e8fd",
  "/foley/chord-undo.wav?v=d01083e8fd",
  "/foley/keys-clear.wav?v=d01083e8fd",
  "/foley/keys-hold-loop.wav?v=d01083e8fd",
  "/foley/keys-reject.wav?v=d01083e8fd",
  "/foley/keys-sheet.wav?v=d01083e8fd",
  "/foley/keys-slam.wav?v=d01083e8fd",
  "/foley/keys-thud.wav?v=d01083e8fd",
  "/foley/keys-tick.wav?v=d01083e8fd",
  "/foley/keys-undo.wav?v=d01083e8fd",
  "/foley/nocturne-clear.wav?v=d01083e8fd",
  "/foley/nocturne-hold-loop.wav?v=d01083e8fd",
  "/foley/nocturne-reject.wav?v=d01083e8fd",
  "/foley/nocturne-sheet.wav?v=d01083e8fd",
  "/foley/nocturne-slam.wav?v=d01083e8fd",
  "/foley/nocturne-thud.wav?v=d01083e8fd",
  "/foley/nocturne-tick.wav?v=d01083e8fd",
  "/foley/nocturne-undo.wav?v=d01083e8fd",
  "/foley/pearl-clear.wav?v=d01083e8fd",
  "/foley/pearl-hold-loop.wav?v=d01083e8fd",
  "/foley/pearl-reject.wav?v=d01083e8fd",
  "/foley/pearl-sheet.wav?v=d01083e8fd",
  "/foley/pearl-slam.wav?v=d01083e8fd",
  "/foley/pearl-thud.wav?v=d01083e8fd",
  "/foley/pearl-tick.wav?v=d01083e8fd",
  "/foley/pearl-undo.wav?v=d01083e8fd",
  "/foley/phase-clear.wav?v=d01083e8fd",
  "/foley/phase-hold-loop.wav?v=d01083e8fd",
  "/foley/phase-reject.wav?v=d01083e8fd",
  "/foley/phase-sheet.wav?v=d01083e8fd",
  "/foley/phase-slam.wav?v=d01083e8fd",
  "/foley/phase-thud.wav?v=d01083e8fd",
  "/foley/phase-tick.wav?v=d01083e8fd",
  "/foley/phase-undo.wav?v=d01083e8fd",
  "/foley/pixel-clear.wav?v=d01083e8fd",
  "/foley/pixel-hold-loop.wav?v=d01083e8fd",
  "/foley/pixel-reject.wav?v=d01083e8fd",
  "/foley/pixel-sheet.wav?v=d01083e8fd",
  "/foley/pixel-slam.wav?v=d01083e8fd",
  "/foley/pixel-thud.wav?v=d01083e8fd",
  "/foley/pixel-tick.wav?v=d01083e8fd",
  "/foley/pixel-undo.wav?v=d01083e8fd",
  "/foley/relay-clear.wav?v=d01083e8fd",
  "/foley/relay-hold-loop.wav?v=d01083e8fd",
  "/foley/relay-reject.wav?v=d01083e8fd",
  "/foley/relay-sheet.wav?v=d01083e8fd",
  "/foley/relay-slam.wav?v=d01083e8fd",
  "/foley/relay-thud.wav?v=d01083e8fd",
  "/foley/relay-tick.wav?v=d01083e8fd",
  "/foley/relay-undo.wav?v=d01083e8fd",
  "/foley/snap-clear.wav?v=d01083e8fd",
  "/foley/snap-hold-loop.wav?v=d01083e8fd",
  "/foley/snap-reject.wav?v=d01083e8fd",
  "/foley/snap-sheet.wav?v=d01083e8fd",
  "/foley/snap-slam.wav?v=d01083e8fd",
  "/foley/snap-thud.wav?v=d01083e8fd",
  "/foley/snap-tick.wav?v=d01083e8fd",
  "/foley/snap-undo.wav?v=d01083e8fd",
  "/foley/touch-clear.wav?v=d01083e8fd",
  "/foley/touch-hold-loop.wav?v=d01083e8fd",
  "/foley/touch-reject.wav?v=d01083e8fd",
  "/foley/touch-sheet.wav?v=d01083e8fd",
  "/foley/touch-slam.wav?v=d01083e8fd",
  "/foley/touch-thud.wav?v=d01083e8fd",
  "/foley/touch-tick.wav?v=d01083e8fd",
  "/foley/touch-undo.wav?v=d01083e8fd",
  "/foley/velvet-clear.wav?v=d01083e8fd",
  "/foley/velvet-hold-loop.wav?v=d01083e8fd",
  "/foley/velvet-reject.wav?v=d01083e8fd",
  "/foley/velvet-sheet.wav?v=d01083e8fd",
  "/foley/velvet-slam.wav?v=d01083e8fd",
  "/foley/velvet-thud.wav?v=d01083e8fd",
  "/foley/velvet-tick.wav?v=d01083e8fd",
  "/foley/velvet-undo.wav?v=d01083e8fd",
  "/voice/mc-approved-alt.wav?v=d01083e8fd",
  "/voice/mc-approved-en.wav?v=d01083e8fd",
  "/voice/mc-approved.wav?v=d01083e8fd",
  "/voice/mc-ask.wav?v=d01083e8fd",
  "/voice/mc-back.wav?v=d01083e8fd",
  "/voice/mc-cancelled.wav?v=d01083e8fd",
  "/voice/mc-card.wav?v=d01083e8fd",
  "/voice/mc-check.wav?v=d01083e8fd",
  "/voice/mc-checking.wav?v=d01083e8fd",
  "/voice/mc-delivered.wav?v=d01083e8fd",
  "/voice/mc-double.wav?v=d01083e8fd",
  "/voice/mc-got-it.wav?v=d01083e8fd",
  "/voice/mc-next.wav?v=d01083e8fd",
  "/voice/mc-note.wav?v=d01083e8fd",
  "/voice/mc-pyun.wav?v=d01083e8fd",
  "/voice/mc-quick.wav?v=d01083e8fd",
  "/voice/mc-received.wav?v=d01083e8fd",
  "/voice/mc-restored.wav?v=d01083e8fd",
  "/voice/mc-send-it.wav?v=d01083e8fd",
  "/voice/mc-sending-alt.wav?v=d01083e8fd",
  "/voice/mc-sending.wav?v=d01083e8fd",
  "/voice/mc-sent-en.wav?v=d01083e8fd",
  "/voice/mc-sent.wav?v=d01083e8fd",
  "/voice/mc-shupa.wav?v=d01083e8fd",
  "/voice/mc-shushu.wav?v=d01083e8fd",
  "/voice/mc-tell.wav?v=d01083e8fd",
  "/voice/mc-twirl.wav?v=d01083e8fd",
  "/voice/mc-undo-en.wav?v=d01083e8fd",
  "/voice/mc-undo.wav?v=d01083e8fd",
  "/voice/se-brass.wav?v=d01083e8fd",
  "/voice/se-coins.wav?v=d01083e8fd",
  "/voice/se-doubletake.wav?v=d01083e8fd",
  "/voice/se-drip.wav?v=d01083e8fd",
  "/voice/se-fly.wav?v=d01083e8fd",
  "/voice/se-launch.wav?v=d01083e8fd",
  "/voice/se-mail.wav?v=d01083e8fd",
  "/voice/se-pencil.wav?v=d01083e8fd",
  "/voice/se-pips.wav?v=d01083e8fd",
  "/voice/se-pizz.wav?v=d01083e8fd",
  "/voice/se-receipt.wav?v=d01083e8fd",
  "/voice/se-register.wav?v=d01083e8fd",
  "/voice/se-rewind.wav?v=d01083e8fd",
  "/voice/se-roll.wav?v=d01083e8fd",
  "/voice/se-scratch.wav?v=d01083e8fd",
  "/voice/se-sling.wav?v=d01083e8fd",
  "/voice/se-spring.wav?v=d01083e8fd",
  "/voice/se-stamp.wav?v=d01083e8fd",
  "/voice/se-type.wav?v=d01083e8fd"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=d01083e8fd"')) throw Error("Version mismatch");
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
