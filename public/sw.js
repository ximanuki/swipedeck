// SWIPEDECK service worker (asset version ba72b7e27b).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-ba72b7e27b";
const SHELL = [
  "/favicon.svg?v=ba72b7e27b",
  "/skin-init.js?v=ba72b7e27b",
  "/styles.css?v=ba72b7e27b",
  "/dist/app.js?v=ba72b7e27b",
  "/manifest.webmanifest?v=ba72b7e27b",
  "/icons/icon-192.png?v=ba72b7e27b",
  "/icons/icon-512.png?v=ba72b7e27b",
  "/icons/icon-maskable-192.png?v=ba72b7e27b",
  "/icons/icon-maskable-512.png?v=ba72b7e27b",
  "/sfx/tick.mp3?v=ba72b7e27b",
  "/sfx/slam.mp3?v=ba72b7e27b",
  "/sfx/reject.mp3?v=ba72b7e27b",
  "/sfx/thud.mp3?v=ba72b7e27b",
  "/sfx/undo.mp3?v=ba72b7e27b",
  "/sfx/clear.mp3?v=ba72b7e27b",
  "/sfx/hold-loop.mp3?v=ba72b7e27b",
  "/sfx/sheet.mp3?v=ba72b7e27b",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=ba72b7e27b",
  "/foley/chord-hold-loop.wav?v=ba72b7e27b",
  "/foley/chord-reject.wav?v=ba72b7e27b",
  "/foley/chord-sheet.wav?v=ba72b7e27b",
  "/foley/chord-slam.wav?v=ba72b7e27b",
  "/foley/chord-thud.wav?v=ba72b7e27b",
  "/foley/chord-tick.wav?v=ba72b7e27b",
  "/foley/chord-undo.wav?v=ba72b7e27b",
  "/foley/keys-clear.wav?v=ba72b7e27b",
  "/foley/keys-hold-loop.wav?v=ba72b7e27b",
  "/foley/keys-reject.wav?v=ba72b7e27b",
  "/foley/keys-sheet.wav?v=ba72b7e27b",
  "/foley/keys-slam.wav?v=ba72b7e27b",
  "/foley/keys-thud.wav?v=ba72b7e27b",
  "/foley/keys-tick.wav?v=ba72b7e27b",
  "/foley/keys-undo.wav?v=ba72b7e27b",
  "/foley/nocturne-clear.wav?v=ba72b7e27b",
  "/foley/nocturne-hold-loop.wav?v=ba72b7e27b",
  "/foley/nocturne-reject.wav?v=ba72b7e27b",
  "/foley/nocturne-sheet.wav?v=ba72b7e27b",
  "/foley/nocturne-slam.wav?v=ba72b7e27b",
  "/foley/nocturne-thud.wav?v=ba72b7e27b",
  "/foley/nocturne-tick.wav?v=ba72b7e27b",
  "/foley/nocturne-undo.wav?v=ba72b7e27b",
  "/foley/pearl-clear.wav?v=ba72b7e27b",
  "/foley/pearl-hold-loop.wav?v=ba72b7e27b",
  "/foley/pearl-reject.wav?v=ba72b7e27b",
  "/foley/pearl-sheet.wav?v=ba72b7e27b",
  "/foley/pearl-slam.wav?v=ba72b7e27b",
  "/foley/pearl-thud.wav?v=ba72b7e27b",
  "/foley/pearl-tick.wav?v=ba72b7e27b",
  "/foley/pearl-undo.wav?v=ba72b7e27b",
  "/foley/phase-clear.wav?v=ba72b7e27b",
  "/foley/phase-hold-loop.wav?v=ba72b7e27b",
  "/foley/phase-reject.wav?v=ba72b7e27b",
  "/foley/phase-sheet.wav?v=ba72b7e27b",
  "/foley/phase-slam.wav?v=ba72b7e27b",
  "/foley/phase-thud.wav?v=ba72b7e27b",
  "/foley/phase-tick.wav?v=ba72b7e27b",
  "/foley/phase-undo.wav?v=ba72b7e27b",
  "/foley/pixel-clear.wav?v=ba72b7e27b",
  "/foley/pixel-hold-loop.wav?v=ba72b7e27b",
  "/foley/pixel-reject.wav?v=ba72b7e27b",
  "/foley/pixel-sheet.wav?v=ba72b7e27b",
  "/foley/pixel-slam.wav?v=ba72b7e27b",
  "/foley/pixel-thud.wav?v=ba72b7e27b",
  "/foley/pixel-tick.wav?v=ba72b7e27b",
  "/foley/pixel-undo.wav?v=ba72b7e27b",
  "/foley/relay-clear.wav?v=ba72b7e27b",
  "/foley/relay-hold-loop.wav?v=ba72b7e27b",
  "/foley/relay-reject.wav?v=ba72b7e27b",
  "/foley/relay-sheet.wav?v=ba72b7e27b",
  "/foley/relay-slam.wav?v=ba72b7e27b",
  "/foley/relay-thud.wav?v=ba72b7e27b",
  "/foley/relay-tick.wav?v=ba72b7e27b",
  "/foley/relay-undo.wav?v=ba72b7e27b",
  "/foley/snap-clear.wav?v=ba72b7e27b",
  "/foley/snap-hold-loop.wav?v=ba72b7e27b",
  "/foley/snap-reject.wav?v=ba72b7e27b",
  "/foley/snap-sheet.wav?v=ba72b7e27b",
  "/foley/snap-slam.wav?v=ba72b7e27b",
  "/foley/snap-thud.wav?v=ba72b7e27b",
  "/foley/snap-tick.wav?v=ba72b7e27b",
  "/foley/snap-undo.wav?v=ba72b7e27b",
  "/foley/touch-clear.wav?v=ba72b7e27b",
  "/foley/touch-hold-loop.wav?v=ba72b7e27b",
  "/foley/touch-reject.wav?v=ba72b7e27b",
  "/foley/touch-sheet.wav?v=ba72b7e27b",
  "/foley/touch-slam.wav?v=ba72b7e27b",
  "/foley/touch-thud.wav?v=ba72b7e27b",
  "/foley/touch-tick.wav?v=ba72b7e27b",
  "/foley/touch-undo.wav?v=ba72b7e27b",
  "/foley/velvet-clear.wav?v=ba72b7e27b",
  "/foley/velvet-hold-loop.wav?v=ba72b7e27b",
  "/foley/velvet-reject.wav?v=ba72b7e27b",
  "/foley/velvet-sheet.wav?v=ba72b7e27b",
  "/foley/velvet-slam.wav?v=ba72b7e27b",
  "/foley/velvet-thud.wav?v=ba72b7e27b",
  "/foley/velvet-tick.wav?v=ba72b7e27b",
  "/foley/velvet-undo.wav?v=ba72b7e27b",
  "/voice/mc-approved-alt.wav?v=ba72b7e27b",
  "/voice/mc-approved-en.wav?v=ba72b7e27b",
  "/voice/mc-approved.wav?v=ba72b7e27b",
  "/voice/mc-ask.wav?v=ba72b7e27b",
  "/voice/mc-back.wav?v=ba72b7e27b",
  "/voice/mc-cancelled.wav?v=ba72b7e27b",
  "/voice/mc-card.wav?v=ba72b7e27b",
  "/voice/mc-check.wav?v=ba72b7e27b",
  "/voice/mc-checking.wav?v=ba72b7e27b",
  "/voice/mc-delivered.wav?v=ba72b7e27b",
  "/voice/mc-double.wav?v=ba72b7e27b",
  "/voice/mc-got-it.wav?v=ba72b7e27b",
  "/voice/mc-next.wav?v=ba72b7e27b",
  "/voice/mc-note.wav?v=ba72b7e27b",
  "/voice/mc-pyun.wav?v=ba72b7e27b",
  "/voice/mc-quick.wav?v=ba72b7e27b",
  "/voice/mc-received.wav?v=ba72b7e27b",
  "/voice/mc-restored.wav?v=ba72b7e27b",
  "/voice/mc-send-it.wav?v=ba72b7e27b",
  "/voice/mc-sending-alt.wav?v=ba72b7e27b",
  "/voice/mc-sending.wav?v=ba72b7e27b",
  "/voice/mc-sent-en.wav?v=ba72b7e27b",
  "/voice/mc-sent.wav?v=ba72b7e27b",
  "/voice/mc-shupa.wav?v=ba72b7e27b",
  "/voice/mc-shushu.wav?v=ba72b7e27b",
  "/voice/mc-tell.wav?v=ba72b7e27b",
  "/voice/mc-twirl.wav?v=ba72b7e27b",
  "/voice/mc-undo-en.wav?v=ba72b7e27b",
  "/voice/mc-undo.wav?v=ba72b7e27b",
  "/voice/se-brass.wav?v=ba72b7e27b",
  "/voice/se-coins.wav?v=ba72b7e27b",
  "/voice/se-doubletake.wav?v=ba72b7e27b",
  "/voice/se-drip.wav?v=ba72b7e27b",
  "/voice/se-fly.wav?v=ba72b7e27b",
  "/voice/se-launch.wav?v=ba72b7e27b",
  "/voice/se-mail.wav?v=ba72b7e27b",
  "/voice/se-pencil.wav?v=ba72b7e27b",
  "/voice/se-pips.wav?v=ba72b7e27b",
  "/voice/se-pizz.wav?v=ba72b7e27b",
  "/voice/se-receipt.wav?v=ba72b7e27b",
  "/voice/se-register.wav?v=ba72b7e27b",
  "/voice/se-rewind.wav?v=ba72b7e27b",
  "/voice/se-roll.wav?v=ba72b7e27b",
  "/voice/se-scratch.wav?v=ba72b7e27b",
  "/voice/se-sling.wav?v=ba72b7e27b",
  "/voice/se-spring.wav?v=ba72b7e27b",
  "/voice/se-stamp.wav?v=ba72b7e27b",
  "/voice/se-type.wav?v=ba72b7e27b"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=ba72b7e27b"')) throw Error("Version mismatch");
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

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const origin = self.location.origin;
    const tabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const inbox = tabs.find((tab) => {
      const url = new URL(tab.url);
      return url.origin === origin && (url.pathname === "/" || url.pathname === "/index.html");
    });
    if (inbox) {
      try {
        await inbox.focus();
        inbox.postMessage({ type: "swipedeck:open-inbox" });
        return;
      } catch { /* The tab may have closed while the notification was opening. */ }
    }
    await self.clients.openWindow(origin + "/");
  })());
});
