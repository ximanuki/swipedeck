// SWIPEDECK service worker (asset version a2b091224d).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-a2b091224d";
const SHELL = [
  "/favicon.svg?v=a2b091224d",
  "/skin-init.js?v=a2b091224d",
  "/styles.css?v=a2b091224d",
  "/dist/app.js?v=a2b091224d",
  "/manifest.webmanifest?v=a2b091224d",
  "/icons/icon-192.png?v=a2b091224d",
  "/icons/icon-512.png?v=a2b091224d",
  "/icons/icon-maskable-192.png?v=a2b091224d",
  "/icons/icon-maskable-512.png?v=a2b091224d",
  "/sfx/tick.mp3?v=a2b091224d",
  "/sfx/slam.mp3?v=a2b091224d",
  "/sfx/reject.mp3?v=a2b091224d",
  "/sfx/thud.mp3?v=a2b091224d",
  "/sfx/undo.mp3?v=a2b091224d",
  "/sfx/clear.mp3?v=a2b091224d",
  "/sfx/hold-loop.mp3?v=a2b091224d",
  "/sfx/sheet.mp3?v=a2b091224d",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=a2b091224d",
  "/foley/chord-hold-loop.wav?v=a2b091224d",
  "/foley/chord-reject.wav?v=a2b091224d",
  "/foley/chord-sheet.wav?v=a2b091224d",
  "/foley/chord-slam.wav?v=a2b091224d",
  "/foley/chord-thud.wav?v=a2b091224d",
  "/foley/chord-tick.wav?v=a2b091224d",
  "/foley/chord-undo.wav?v=a2b091224d",
  "/foley/keys-clear.wav?v=a2b091224d",
  "/foley/keys-hold-loop.wav?v=a2b091224d",
  "/foley/keys-reject.wav?v=a2b091224d",
  "/foley/keys-sheet.wav?v=a2b091224d",
  "/foley/keys-slam.wav?v=a2b091224d",
  "/foley/keys-thud.wav?v=a2b091224d",
  "/foley/keys-tick.wav?v=a2b091224d",
  "/foley/keys-undo.wav?v=a2b091224d",
  "/foley/nocturne-clear.wav?v=a2b091224d",
  "/foley/nocturne-hold-loop.wav?v=a2b091224d",
  "/foley/nocturne-reject.wav?v=a2b091224d",
  "/foley/nocturne-sheet.wav?v=a2b091224d",
  "/foley/nocturne-slam.wav?v=a2b091224d",
  "/foley/nocturne-thud.wav?v=a2b091224d",
  "/foley/nocturne-tick.wav?v=a2b091224d",
  "/foley/nocturne-undo.wav?v=a2b091224d",
  "/foley/pearl-clear.wav?v=a2b091224d",
  "/foley/pearl-hold-loop.wav?v=a2b091224d",
  "/foley/pearl-reject.wav?v=a2b091224d",
  "/foley/pearl-sheet.wav?v=a2b091224d",
  "/foley/pearl-slam.wav?v=a2b091224d",
  "/foley/pearl-thud.wav?v=a2b091224d",
  "/foley/pearl-tick.wav?v=a2b091224d",
  "/foley/pearl-undo.wav?v=a2b091224d",
  "/foley/phase-clear.wav?v=a2b091224d",
  "/foley/phase-hold-loop.wav?v=a2b091224d",
  "/foley/phase-reject.wav?v=a2b091224d",
  "/foley/phase-sheet.wav?v=a2b091224d",
  "/foley/phase-slam.wav?v=a2b091224d",
  "/foley/phase-thud.wav?v=a2b091224d",
  "/foley/phase-tick.wav?v=a2b091224d",
  "/foley/phase-undo.wav?v=a2b091224d",
  "/foley/pixel-clear.wav?v=a2b091224d",
  "/foley/pixel-hold-loop.wav?v=a2b091224d",
  "/foley/pixel-reject.wav?v=a2b091224d",
  "/foley/pixel-sheet.wav?v=a2b091224d",
  "/foley/pixel-slam.wav?v=a2b091224d",
  "/foley/pixel-thud.wav?v=a2b091224d",
  "/foley/pixel-tick.wav?v=a2b091224d",
  "/foley/pixel-undo.wav?v=a2b091224d",
  "/foley/relay-clear.wav?v=a2b091224d",
  "/foley/relay-hold-loop.wav?v=a2b091224d",
  "/foley/relay-reject.wav?v=a2b091224d",
  "/foley/relay-sheet.wav?v=a2b091224d",
  "/foley/relay-slam.wav?v=a2b091224d",
  "/foley/relay-thud.wav?v=a2b091224d",
  "/foley/relay-tick.wav?v=a2b091224d",
  "/foley/relay-undo.wav?v=a2b091224d",
  "/foley/snap-clear.wav?v=a2b091224d",
  "/foley/snap-hold-loop.wav?v=a2b091224d",
  "/foley/snap-reject.wav?v=a2b091224d",
  "/foley/snap-sheet.wav?v=a2b091224d",
  "/foley/snap-slam.wav?v=a2b091224d",
  "/foley/snap-thud.wav?v=a2b091224d",
  "/foley/snap-tick.wav?v=a2b091224d",
  "/foley/snap-undo.wav?v=a2b091224d",
  "/foley/touch-clear.wav?v=a2b091224d",
  "/foley/touch-hold-loop.wav?v=a2b091224d",
  "/foley/touch-reject.wav?v=a2b091224d",
  "/foley/touch-sheet.wav?v=a2b091224d",
  "/foley/touch-slam.wav?v=a2b091224d",
  "/foley/touch-thud.wav?v=a2b091224d",
  "/foley/touch-tick.wav?v=a2b091224d",
  "/foley/touch-undo.wav?v=a2b091224d",
  "/foley/velvet-clear.wav?v=a2b091224d",
  "/foley/velvet-hold-loop.wav?v=a2b091224d",
  "/foley/velvet-reject.wav?v=a2b091224d",
  "/foley/velvet-sheet.wav?v=a2b091224d",
  "/foley/velvet-slam.wav?v=a2b091224d",
  "/foley/velvet-thud.wav?v=a2b091224d",
  "/foley/velvet-tick.wav?v=a2b091224d",
  "/foley/velvet-undo.wav?v=a2b091224d",
  "/voice/mc-approved-alt.wav?v=a2b091224d",
  "/voice/mc-approved-en.wav?v=a2b091224d",
  "/voice/mc-approved.wav?v=a2b091224d",
  "/voice/mc-ask.wav?v=a2b091224d",
  "/voice/mc-back.wav?v=a2b091224d",
  "/voice/mc-cancelled.wav?v=a2b091224d",
  "/voice/mc-card.wav?v=a2b091224d",
  "/voice/mc-check.wav?v=a2b091224d",
  "/voice/mc-checking.wav?v=a2b091224d",
  "/voice/mc-delivered.wav?v=a2b091224d",
  "/voice/mc-double.wav?v=a2b091224d",
  "/voice/mc-got-it.wav?v=a2b091224d",
  "/voice/mc-next.wav?v=a2b091224d",
  "/voice/mc-note.wav?v=a2b091224d",
  "/voice/mc-pyun.wav?v=a2b091224d",
  "/voice/mc-quick.wav?v=a2b091224d",
  "/voice/mc-received.wav?v=a2b091224d",
  "/voice/mc-restored.wav?v=a2b091224d",
  "/voice/mc-send-it.wav?v=a2b091224d",
  "/voice/mc-sending-alt.wav?v=a2b091224d",
  "/voice/mc-sending.wav?v=a2b091224d",
  "/voice/mc-sent-en.wav?v=a2b091224d",
  "/voice/mc-sent.wav?v=a2b091224d",
  "/voice/mc-shupa.wav?v=a2b091224d",
  "/voice/mc-shushu.wav?v=a2b091224d",
  "/voice/mc-tell.wav?v=a2b091224d",
  "/voice/mc-twirl.wav?v=a2b091224d",
  "/voice/mc-undo-en.wav?v=a2b091224d",
  "/voice/mc-undo.wav?v=a2b091224d",
  "/voice/se-brass.wav?v=a2b091224d",
  "/voice/se-coins.wav?v=a2b091224d",
  "/voice/se-doubletake.wav?v=a2b091224d",
  "/voice/se-drip.wav?v=a2b091224d",
  "/voice/se-fly.wav?v=a2b091224d",
  "/voice/se-launch.wav?v=a2b091224d",
  "/voice/se-mail.wav?v=a2b091224d",
  "/voice/se-pencil.wav?v=a2b091224d",
  "/voice/se-pips.wav?v=a2b091224d",
  "/voice/se-pizz.wav?v=a2b091224d",
  "/voice/se-receipt.wav?v=a2b091224d",
  "/voice/se-register.wav?v=a2b091224d",
  "/voice/se-rewind.wav?v=a2b091224d",
  "/voice/se-roll.wav?v=a2b091224d",
  "/voice/se-scratch.wav?v=a2b091224d",
  "/voice/se-sling.wav?v=a2b091224d",
  "/voice/se-spring.wav?v=a2b091224d",
  "/voice/se-stamp.wav?v=a2b091224d",
  "/voice/se-type.wav?v=a2b091224d"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=a2b091224d"')) throw Error("Version mismatch");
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
