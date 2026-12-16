// SWIPEDECK service worker (asset version 7c63a9115d).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-7c63a9115d";
const SHELL = [
  "/favicon.svg?v=7c63a9115d",
  "/skin-init.js?v=7c63a9115d",
  "/styles.css?v=7c63a9115d",
  "/dist/app.js?v=7c63a9115d",
  "/manifest.webmanifest?v=7c63a9115d",
  "/icons/icon-192.png?v=7c63a9115d",
  "/icons/icon-512.png?v=7c63a9115d",
  "/icons/icon-maskable-192.png?v=7c63a9115d",
  "/icons/icon-maskable-512.png?v=7c63a9115d",
  "/sfx/tick.mp3?v=7c63a9115d",
  "/sfx/slam.mp3?v=7c63a9115d",
  "/sfx/reject.mp3?v=7c63a9115d",
  "/sfx/thud.mp3?v=7c63a9115d",
  "/sfx/undo.mp3?v=7c63a9115d",
  "/sfx/clear.mp3?v=7c63a9115d",
  "/sfx/hold-loop.mp3?v=7c63a9115d",
  "/sfx/sheet.mp3?v=7c63a9115d",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=7c63a9115d",
  "/foley/chord-hold-loop.wav?v=7c63a9115d",
  "/foley/chord-reject.wav?v=7c63a9115d",
  "/foley/chord-sheet.wav?v=7c63a9115d",
  "/foley/chord-slam.wav?v=7c63a9115d",
  "/foley/chord-thud.wav?v=7c63a9115d",
  "/foley/chord-tick.wav?v=7c63a9115d",
  "/foley/chord-undo.wav?v=7c63a9115d",
  "/foley/keys-clear.wav?v=7c63a9115d",
  "/foley/keys-hold-loop.wav?v=7c63a9115d",
  "/foley/keys-reject.wav?v=7c63a9115d",
  "/foley/keys-sheet.wav?v=7c63a9115d",
  "/foley/keys-slam.wav?v=7c63a9115d",
  "/foley/keys-thud.wav?v=7c63a9115d",
  "/foley/keys-tick.wav?v=7c63a9115d",
  "/foley/keys-undo.wav?v=7c63a9115d",
  "/foley/nocturne-clear.wav?v=7c63a9115d",
  "/foley/nocturne-hold-loop.wav?v=7c63a9115d",
  "/foley/nocturne-reject.wav?v=7c63a9115d",
  "/foley/nocturne-sheet.wav?v=7c63a9115d",
  "/foley/nocturne-slam.wav?v=7c63a9115d",
  "/foley/nocturne-thud.wav?v=7c63a9115d",
  "/foley/nocturne-tick.wav?v=7c63a9115d",
  "/foley/nocturne-undo.wav?v=7c63a9115d",
  "/foley/pearl-clear.wav?v=7c63a9115d",
  "/foley/pearl-hold-loop.wav?v=7c63a9115d",
  "/foley/pearl-reject.wav?v=7c63a9115d",
  "/foley/pearl-sheet.wav?v=7c63a9115d",
  "/foley/pearl-slam.wav?v=7c63a9115d",
  "/foley/pearl-thud.wav?v=7c63a9115d",
  "/foley/pearl-tick.wav?v=7c63a9115d",
  "/foley/pearl-undo.wav?v=7c63a9115d",
  "/foley/phase-clear.wav?v=7c63a9115d",
  "/foley/phase-hold-loop.wav?v=7c63a9115d",
  "/foley/phase-reject.wav?v=7c63a9115d",
  "/foley/phase-sheet.wav?v=7c63a9115d",
  "/foley/phase-slam.wav?v=7c63a9115d",
  "/foley/phase-thud.wav?v=7c63a9115d",
  "/foley/phase-tick.wav?v=7c63a9115d",
  "/foley/phase-undo.wav?v=7c63a9115d",
  "/foley/pixel-clear.wav?v=7c63a9115d",
  "/foley/pixel-hold-loop.wav?v=7c63a9115d",
  "/foley/pixel-reject.wav?v=7c63a9115d",
  "/foley/pixel-sheet.wav?v=7c63a9115d",
  "/foley/pixel-slam.wav?v=7c63a9115d",
  "/foley/pixel-thud.wav?v=7c63a9115d",
  "/foley/pixel-tick.wav?v=7c63a9115d",
  "/foley/pixel-undo.wav?v=7c63a9115d",
  "/foley/relay-clear.wav?v=7c63a9115d",
  "/foley/relay-hold-loop.wav?v=7c63a9115d",
  "/foley/relay-reject.wav?v=7c63a9115d",
  "/foley/relay-sheet.wav?v=7c63a9115d",
  "/foley/relay-slam.wav?v=7c63a9115d",
  "/foley/relay-thud.wav?v=7c63a9115d",
  "/foley/relay-tick.wav?v=7c63a9115d",
  "/foley/relay-undo.wav?v=7c63a9115d",
  "/foley/snap-clear.wav?v=7c63a9115d",
  "/foley/snap-hold-loop.wav?v=7c63a9115d",
  "/foley/snap-reject.wav?v=7c63a9115d",
  "/foley/snap-sheet.wav?v=7c63a9115d",
  "/foley/snap-slam.wav?v=7c63a9115d",
  "/foley/snap-thud.wav?v=7c63a9115d",
  "/foley/snap-tick.wav?v=7c63a9115d",
  "/foley/snap-undo.wav?v=7c63a9115d",
  "/foley/touch-clear.wav?v=7c63a9115d",
  "/foley/touch-hold-loop.wav?v=7c63a9115d",
  "/foley/touch-reject.wav?v=7c63a9115d",
  "/foley/touch-sheet.wav?v=7c63a9115d",
  "/foley/touch-slam.wav?v=7c63a9115d",
  "/foley/touch-thud.wav?v=7c63a9115d",
  "/foley/touch-tick.wav?v=7c63a9115d",
  "/foley/touch-undo.wav?v=7c63a9115d",
  "/foley/velvet-clear.wav?v=7c63a9115d",
  "/foley/velvet-hold-loop.wav?v=7c63a9115d",
  "/foley/velvet-reject.wav?v=7c63a9115d",
  "/foley/velvet-sheet.wav?v=7c63a9115d",
  "/foley/velvet-slam.wav?v=7c63a9115d",
  "/foley/velvet-thud.wav?v=7c63a9115d",
  "/foley/velvet-tick.wav?v=7c63a9115d",
  "/foley/velvet-undo.wav?v=7c63a9115d",
  "/voice/mc-approved-alt.wav?v=7c63a9115d",
  "/voice/mc-approved-en.wav?v=7c63a9115d",
  "/voice/mc-approved.wav?v=7c63a9115d",
  "/voice/mc-ask.wav?v=7c63a9115d",
  "/voice/mc-back.wav?v=7c63a9115d",
  "/voice/mc-cancelled.wav?v=7c63a9115d",
  "/voice/mc-card.wav?v=7c63a9115d",
  "/voice/mc-check.wav?v=7c63a9115d",
  "/voice/mc-checking.wav?v=7c63a9115d",
  "/voice/mc-delivered.wav?v=7c63a9115d",
  "/voice/mc-double.wav?v=7c63a9115d",
  "/voice/mc-got-it.wav?v=7c63a9115d",
  "/voice/mc-next.wav?v=7c63a9115d",
  "/voice/mc-note.wav?v=7c63a9115d",
  "/voice/mc-pyun.wav?v=7c63a9115d",
  "/voice/mc-quick.wav?v=7c63a9115d",
  "/voice/mc-received.wav?v=7c63a9115d",
  "/voice/mc-restored.wav?v=7c63a9115d",
  "/voice/mc-send-it.wav?v=7c63a9115d",
  "/voice/mc-sending-alt.wav?v=7c63a9115d",
  "/voice/mc-sending.wav?v=7c63a9115d",
  "/voice/mc-sent-en.wav?v=7c63a9115d",
  "/voice/mc-sent.wav?v=7c63a9115d",
  "/voice/mc-shupa.wav?v=7c63a9115d",
  "/voice/mc-shushu.wav?v=7c63a9115d",
  "/voice/mc-tell.wav?v=7c63a9115d",
  "/voice/mc-twirl.wav?v=7c63a9115d",
  "/voice/mc-undo-en.wav?v=7c63a9115d",
  "/voice/mc-undo.wav?v=7c63a9115d",
  "/voice/se-brass.wav?v=7c63a9115d",
  "/voice/se-coins.wav?v=7c63a9115d",
  "/voice/se-doubletake.wav?v=7c63a9115d",
  "/voice/se-drip.wav?v=7c63a9115d",
  "/voice/se-fly.wav?v=7c63a9115d",
  "/voice/se-launch.wav?v=7c63a9115d",
  "/voice/se-mail.wav?v=7c63a9115d",
  "/voice/se-pencil.wav?v=7c63a9115d",
  "/voice/se-pips.wav?v=7c63a9115d",
  "/voice/se-pizz.wav?v=7c63a9115d",
  "/voice/se-receipt.wav?v=7c63a9115d",
  "/voice/se-register.wav?v=7c63a9115d",
  "/voice/se-rewind.wav?v=7c63a9115d",
  "/voice/se-roll.wav?v=7c63a9115d",
  "/voice/se-scratch.wav?v=7c63a9115d",
  "/voice/se-sling.wav?v=7c63a9115d",
  "/voice/se-spring.wav?v=7c63a9115d",
  "/voice/se-stamp.wav?v=7c63a9115d",
  "/voice/se-type.wav?v=7c63a9115d"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=7c63a9115d"')) throw Error("Version mismatch");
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
