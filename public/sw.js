// SWIPEDECK service worker (asset version ee3d0efefb).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-ee3d0efefb";
const SHELL = [
  "/favicon.svg?v=ee3d0efefb",
  "/skin-init.js?v=ee3d0efefb",
  "/styles.css?v=ee3d0efefb",
  "/dist/app.js?v=ee3d0efefb",
  "/manifest.webmanifest?v=ee3d0efefb",
  "/icons/icon-192.png?v=ee3d0efefb",
  "/icons/icon-512.png?v=ee3d0efefb",
  "/icons/icon-maskable-192.png?v=ee3d0efefb",
  "/icons/icon-maskable-512.png?v=ee3d0efefb",
  "/sfx/tick.mp3?v=ee3d0efefb",
  "/sfx/slam.mp3?v=ee3d0efefb",
  "/sfx/reject.mp3?v=ee3d0efefb",
  "/sfx/thud.mp3?v=ee3d0efefb",
  "/sfx/undo.mp3?v=ee3d0efefb",
  "/sfx/clear.mp3?v=ee3d0efefb",
  "/sfx/hold-loop.mp3?v=ee3d0efefb",
  "/sfx/sheet.mp3?v=ee3d0efefb",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=ee3d0efefb",
  "/foley/chord-hold-loop.wav?v=ee3d0efefb",
  "/foley/chord-reject.wav?v=ee3d0efefb",
  "/foley/chord-sheet.wav?v=ee3d0efefb",
  "/foley/chord-slam.wav?v=ee3d0efefb",
  "/foley/chord-thud.wav?v=ee3d0efefb",
  "/foley/chord-tick.wav?v=ee3d0efefb",
  "/foley/chord-undo.wav?v=ee3d0efefb",
  "/foley/keys-clear.wav?v=ee3d0efefb",
  "/foley/keys-hold-loop.wav?v=ee3d0efefb",
  "/foley/keys-reject.wav?v=ee3d0efefb",
  "/foley/keys-sheet.wav?v=ee3d0efefb",
  "/foley/keys-slam.wav?v=ee3d0efefb",
  "/foley/keys-thud.wav?v=ee3d0efefb",
  "/foley/keys-tick.wav?v=ee3d0efefb",
  "/foley/keys-undo.wav?v=ee3d0efefb",
  "/foley/nocturne-clear.wav?v=ee3d0efefb",
  "/foley/nocturne-hold-loop.wav?v=ee3d0efefb",
  "/foley/nocturne-reject.wav?v=ee3d0efefb",
  "/foley/nocturne-sheet.wav?v=ee3d0efefb",
  "/foley/nocturne-slam.wav?v=ee3d0efefb",
  "/foley/nocturne-thud.wav?v=ee3d0efefb",
  "/foley/nocturne-tick.wav?v=ee3d0efefb",
  "/foley/nocturne-undo.wav?v=ee3d0efefb",
  "/foley/pearl-clear.wav?v=ee3d0efefb",
  "/foley/pearl-hold-loop.wav?v=ee3d0efefb",
  "/foley/pearl-reject.wav?v=ee3d0efefb",
  "/foley/pearl-sheet.wav?v=ee3d0efefb",
  "/foley/pearl-slam.wav?v=ee3d0efefb",
  "/foley/pearl-thud.wav?v=ee3d0efefb",
  "/foley/pearl-tick.wav?v=ee3d0efefb",
  "/foley/pearl-undo.wav?v=ee3d0efefb",
  "/foley/phase-clear.wav?v=ee3d0efefb",
  "/foley/phase-hold-loop.wav?v=ee3d0efefb",
  "/foley/phase-reject.wav?v=ee3d0efefb",
  "/foley/phase-sheet.wav?v=ee3d0efefb",
  "/foley/phase-slam.wav?v=ee3d0efefb",
  "/foley/phase-thud.wav?v=ee3d0efefb",
  "/foley/phase-tick.wav?v=ee3d0efefb",
  "/foley/phase-undo.wav?v=ee3d0efefb",
  "/foley/pixel-clear.wav?v=ee3d0efefb",
  "/foley/pixel-hold-loop.wav?v=ee3d0efefb",
  "/foley/pixel-reject.wav?v=ee3d0efefb",
  "/foley/pixel-sheet.wav?v=ee3d0efefb",
  "/foley/pixel-slam.wav?v=ee3d0efefb",
  "/foley/pixel-thud.wav?v=ee3d0efefb",
  "/foley/pixel-tick.wav?v=ee3d0efefb",
  "/foley/pixel-undo.wav?v=ee3d0efefb",
  "/foley/relay-clear.wav?v=ee3d0efefb",
  "/foley/relay-hold-loop.wav?v=ee3d0efefb",
  "/foley/relay-reject.wav?v=ee3d0efefb",
  "/foley/relay-sheet.wav?v=ee3d0efefb",
  "/foley/relay-slam.wav?v=ee3d0efefb",
  "/foley/relay-thud.wav?v=ee3d0efefb",
  "/foley/relay-tick.wav?v=ee3d0efefb",
  "/foley/relay-undo.wav?v=ee3d0efefb",
  "/foley/snap-clear.wav?v=ee3d0efefb",
  "/foley/snap-hold-loop.wav?v=ee3d0efefb",
  "/foley/snap-reject.wav?v=ee3d0efefb",
  "/foley/snap-sheet.wav?v=ee3d0efefb",
  "/foley/snap-slam.wav?v=ee3d0efefb",
  "/foley/snap-thud.wav?v=ee3d0efefb",
  "/foley/snap-tick.wav?v=ee3d0efefb",
  "/foley/snap-undo.wav?v=ee3d0efefb",
  "/foley/touch-clear.wav?v=ee3d0efefb",
  "/foley/touch-hold-loop.wav?v=ee3d0efefb",
  "/foley/touch-reject.wav?v=ee3d0efefb",
  "/foley/touch-sheet.wav?v=ee3d0efefb",
  "/foley/touch-slam.wav?v=ee3d0efefb",
  "/foley/touch-thud.wav?v=ee3d0efefb",
  "/foley/touch-tick.wav?v=ee3d0efefb",
  "/foley/touch-undo.wav?v=ee3d0efefb",
  "/foley/velvet-clear.wav?v=ee3d0efefb",
  "/foley/velvet-hold-loop.wav?v=ee3d0efefb",
  "/foley/velvet-reject.wav?v=ee3d0efefb",
  "/foley/velvet-sheet.wav?v=ee3d0efefb",
  "/foley/velvet-slam.wav?v=ee3d0efefb",
  "/foley/velvet-thud.wav?v=ee3d0efefb",
  "/foley/velvet-tick.wav?v=ee3d0efefb",
  "/foley/velvet-undo.wav?v=ee3d0efefb",
  "/voice/mc-approved-alt.wav?v=ee3d0efefb",
  "/voice/mc-approved-en.wav?v=ee3d0efefb",
  "/voice/mc-approved.wav?v=ee3d0efefb",
  "/voice/mc-ask.wav?v=ee3d0efefb",
  "/voice/mc-back.wav?v=ee3d0efefb",
  "/voice/mc-cancelled.wav?v=ee3d0efefb",
  "/voice/mc-card.wav?v=ee3d0efefb",
  "/voice/mc-check.wav?v=ee3d0efefb",
  "/voice/mc-checking.wav?v=ee3d0efefb",
  "/voice/mc-delivered.wav?v=ee3d0efefb",
  "/voice/mc-double.wav?v=ee3d0efefb",
  "/voice/mc-got-it.wav?v=ee3d0efefb",
  "/voice/mc-next.wav?v=ee3d0efefb",
  "/voice/mc-note.wav?v=ee3d0efefb",
  "/voice/mc-pyun.wav?v=ee3d0efefb",
  "/voice/mc-quick.wav?v=ee3d0efefb",
  "/voice/mc-received.wav?v=ee3d0efefb",
  "/voice/mc-restored.wav?v=ee3d0efefb",
  "/voice/mc-send-it.wav?v=ee3d0efefb",
  "/voice/mc-sending-alt.wav?v=ee3d0efefb",
  "/voice/mc-sending.wav?v=ee3d0efefb",
  "/voice/mc-sent-en.wav?v=ee3d0efefb",
  "/voice/mc-sent.wav?v=ee3d0efefb",
  "/voice/mc-shupa.wav?v=ee3d0efefb",
  "/voice/mc-shushu.wav?v=ee3d0efefb",
  "/voice/mc-tell.wav?v=ee3d0efefb",
  "/voice/mc-twirl.wav?v=ee3d0efefb",
  "/voice/mc-undo-en.wav?v=ee3d0efefb",
  "/voice/mc-undo.wav?v=ee3d0efefb",
  "/voice/se-brass.wav?v=ee3d0efefb",
  "/voice/se-coins.wav?v=ee3d0efefb",
  "/voice/se-doubletake.wav?v=ee3d0efefb",
  "/voice/se-drip.wav?v=ee3d0efefb",
  "/voice/se-fly.wav?v=ee3d0efefb",
  "/voice/se-launch.wav?v=ee3d0efefb",
  "/voice/se-mail.wav?v=ee3d0efefb",
  "/voice/se-pencil.wav?v=ee3d0efefb",
  "/voice/se-pips.wav?v=ee3d0efefb",
  "/voice/se-pizz.wav?v=ee3d0efefb",
  "/voice/se-receipt.wav?v=ee3d0efefb",
  "/voice/se-register.wav?v=ee3d0efefb",
  "/voice/se-rewind.wav?v=ee3d0efefb",
  "/voice/se-roll.wav?v=ee3d0efefb",
  "/voice/se-scratch.wav?v=ee3d0efefb",
  "/voice/se-sling.wav?v=ee3d0efefb",
  "/voice/se-spring.wav?v=ee3d0efefb",
  "/voice/se-stamp.wav?v=ee3d0efefb",
  "/voice/se-type.wav?v=ee3d0efefb"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=ee3d0efefb"')) throw Error("Version mismatch");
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
