// SWIPEDECK service worker (asset version cb722ddfba).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-cb722ddfba";
const SHELL = [
  "/favicon.svg?v=cb722ddfba",
  "/skin-init.js?v=cb722ddfba",
  "/styles.css?v=cb722ddfba",
  "/dist/app.js?v=cb722ddfba",
  "/manifest.webmanifest?v=cb722ddfba",
  "/icons/icon-192.png?v=cb722ddfba",
  "/icons/icon-512.png?v=cb722ddfba",
  "/icons/icon-maskable-192.png?v=cb722ddfba",
  "/icons/icon-maskable-512.png?v=cb722ddfba",
  "/sfx/tick.mp3?v=cb722ddfba",
  "/sfx/slam.mp3?v=cb722ddfba",
  "/sfx/reject.mp3?v=cb722ddfba",
  "/sfx/thud.mp3?v=cb722ddfba",
  "/sfx/undo.mp3?v=cb722ddfba",
  "/sfx/clear.mp3?v=cb722ddfba",
  "/sfx/hold-loop.mp3?v=cb722ddfba",
  "/sfx/sheet.mp3?v=cb722ddfba",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=cb722ddfba",
  "/foley/chord-hold-loop.wav?v=cb722ddfba",
  "/foley/chord-reject.wav?v=cb722ddfba",
  "/foley/chord-sheet.wav?v=cb722ddfba",
  "/foley/chord-slam.wav?v=cb722ddfba",
  "/foley/chord-thud.wav?v=cb722ddfba",
  "/foley/chord-tick.wav?v=cb722ddfba",
  "/foley/chord-undo.wav?v=cb722ddfba",
  "/foley/keys-clear.wav?v=cb722ddfba",
  "/foley/keys-hold-loop.wav?v=cb722ddfba",
  "/foley/keys-reject.wav?v=cb722ddfba",
  "/foley/keys-sheet.wav?v=cb722ddfba",
  "/foley/keys-slam.wav?v=cb722ddfba",
  "/foley/keys-thud.wav?v=cb722ddfba",
  "/foley/keys-tick.wav?v=cb722ddfba",
  "/foley/keys-undo.wav?v=cb722ddfba",
  "/foley/nocturne-clear.wav?v=cb722ddfba",
  "/foley/nocturne-hold-loop.wav?v=cb722ddfba",
  "/foley/nocturne-reject.wav?v=cb722ddfba",
  "/foley/nocturne-sheet.wav?v=cb722ddfba",
  "/foley/nocturne-slam.wav?v=cb722ddfba",
  "/foley/nocturne-thud.wav?v=cb722ddfba",
  "/foley/nocturne-tick.wav?v=cb722ddfba",
  "/foley/nocturne-undo.wav?v=cb722ddfba",
  "/foley/pearl-clear.wav?v=cb722ddfba",
  "/foley/pearl-hold-loop.wav?v=cb722ddfba",
  "/foley/pearl-reject.wav?v=cb722ddfba",
  "/foley/pearl-sheet.wav?v=cb722ddfba",
  "/foley/pearl-slam.wav?v=cb722ddfba",
  "/foley/pearl-thud.wav?v=cb722ddfba",
  "/foley/pearl-tick.wav?v=cb722ddfba",
  "/foley/pearl-undo.wav?v=cb722ddfba",
  "/foley/phase-clear.wav?v=cb722ddfba",
  "/foley/phase-hold-loop.wav?v=cb722ddfba",
  "/foley/phase-reject.wav?v=cb722ddfba",
  "/foley/phase-sheet.wav?v=cb722ddfba",
  "/foley/phase-slam.wav?v=cb722ddfba",
  "/foley/phase-thud.wav?v=cb722ddfba",
  "/foley/phase-tick.wav?v=cb722ddfba",
  "/foley/phase-undo.wav?v=cb722ddfba",
  "/foley/pixel-clear.wav?v=cb722ddfba",
  "/foley/pixel-hold-loop.wav?v=cb722ddfba",
  "/foley/pixel-reject.wav?v=cb722ddfba",
  "/foley/pixel-sheet.wav?v=cb722ddfba",
  "/foley/pixel-slam.wav?v=cb722ddfba",
  "/foley/pixel-thud.wav?v=cb722ddfba",
  "/foley/pixel-tick.wav?v=cb722ddfba",
  "/foley/pixel-undo.wav?v=cb722ddfba",
  "/foley/relay-clear.wav?v=cb722ddfba",
  "/foley/relay-hold-loop.wav?v=cb722ddfba",
  "/foley/relay-reject.wav?v=cb722ddfba",
  "/foley/relay-sheet.wav?v=cb722ddfba",
  "/foley/relay-slam.wav?v=cb722ddfba",
  "/foley/relay-thud.wav?v=cb722ddfba",
  "/foley/relay-tick.wav?v=cb722ddfba",
  "/foley/relay-undo.wav?v=cb722ddfba",
  "/foley/snap-clear.wav?v=cb722ddfba",
  "/foley/snap-hold-loop.wav?v=cb722ddfba",
  "/foley/snap-reject.wav?v=cb722ddfba",
  "/foley/snap-sheet.wav?v=cb722ddfba",
  "/foley/snap-slam.wav?v=cb722ddfba",
  "/foley/snap-thud.wav?v=cb722ddfba",
  "/foley/snap-tick.wav?v=cb722ddfba",
  "/foley/snap-undo.wav?v=cb722ddfba",
  "/foley/touch-clear.wav?v=cb722ddfba",
  "/foley/touch-hold-loop.wav?v=cb722ddfba",
  "/foley/touch-reject.wav?v=cb722ddfba",
  "/foley/touch-sheet.wav?v=cb722ddfba",
  "/foley/touch-slam.wav?v=cb722ddfba",
  "/foley/touch-thud.wav?v=cb722ddfba",
  "/foley/touch-tick.wav?v=cb722ddfba",
  "/foley/touch-undo.wav?v=cb722ddfba",
  "/foley/velvet-clear.wav?v=cb722ddfba",
  "/foley/velvet-hold-loop.wav?v=cb722ddfba",
  "/foley/velvet-reject.wav?v=cb722ddfba",
  "/foley/velvet-sheet.wav?v=cb722ddfba",
  "/foley/velvet-slam.wav?v=cb722ddfba",
  "/foley/velvet-thud.wav?v=cb722ddfba",
  "/foley/velvet-tick.wav?v=cb722ddfba",
  "/foley/velvet-undo.wav?v=cb722ddfba",
  "/voice/mc-approved-alt.wav?v=cb722ddfba",
  "/voice/mc-approved-en.wav?v=cb722ddfba",
  "/voice/mc-approved.wav?v=cb722ddfba",
  "/voice/mc-ask.wav?v=cb722ddfba",
  "/voice/mc-back.wav?v=cb722ddfba",
  "/voice/mc-cancelled.wav?v=cb722ddfba",
  "/voice/mc-card.wav?v=cb722ddfba",
  "/voice/mc-check.wav?v=cb722ddfba",
  "/voice/mc-checking.wav?v=cb722ddfba",
  "/voice/mc-delivered.wav?v=cb722ddfba",
  "/voice/mc-double.wav?v=cb722ddfba",
  "/voice/mc-got-it.wav?v=cb722ddfba",
  "/voice/mc-next.wav?v=cb722ddfba",
  "/voice/mc-note.wav?v=cb722ddfba",
  "/voice/mc-pyun.wav?v=cb722ddfba",
  "/voice/mc-quick.wav?v=cb722ddfba",
  "/voice/mc-received.wav?v=cb722ddfba",
  "/voice/mc-restored.wav?v=cb722ddfba",
  "/voice/mc-send-it.wav?v=cb722ddfba",
  "/voice/mc-sending-alt.wav?v=cb722ddfba",
  "/voice/mc-sending.wav?v=cb722ddfba",
  "/voice/mc-sent-en.wav?v=cb722ddfba",
  "/voice/mc-sent.wav?v=cb722ddfba",
  "/voice/mc-shupa.wav?v=cb722ddfba",
  "/voice/mc-shushu.wav?v=cb722ddfba",
  "/voice/mc-tell.wav?v=cb722ddfba",
  "/voice/mc-twirl.wav?v=cb722ddfba",
  "/voice/mc-undo-en.wav?v=cb722ddfba",
  "/voice/mc-undo.wav?v=cb722ddfba",
  "/voice/se-brass.wav?v=cb722ddfba",
  "/voice/se-coins.wav?v=cb722ddfba",
  "/voice/se-doubletake.wav?v=cb722ddfba",
  "/voice/se-drip.wav?v=cb722ddfba",
  "/voice/se-fly.wav?v=cb722ddfba",
  "/voice/se-launch.wav?v=cb722ddfba",
  "/voice/se-mail.wav?v=cb722ddfba",
  "/voice/se-pencil.wav?v=cb722ddfba",
  "/voice/se-pips.wav?v=cb722ddfba",
  "/voice/se-pizz.wav?v=cb722ddfba",
  "/voice/se-receipt.wav?v=cb722ddfba",
  "/voice/se-register.wav?v=cb722ddfba",
  "/voice/se-rewind.wav?v=cb722ddfba",
  "/voice/se-roll.wav?v=cb722ddfba",
  "/voice/se-scratch.wav?v=cb722ddfba",
  "/voice/se-sling.wav?v=cb722ddfba",
  "/voice/se-spring.wav?v=cb722ddfba",
  "/voice/se-stamp.wav?v=cb722ddfba",
  "/voice/se-type.wav?v=cb722ddfba"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=cb722ddfba"')) throw Error("Version mismatch");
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
