// SWIPEDECK service worker (asset version df591d398a).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-df591d398a";
const SHELL = [
  "/favicon.svg?v=df591d398a",
  "/skin-init.js?v=df591d398a",
  "/styles.css?v=df591d398a",
  "/dist/app.js?v=df591d398a",
  "/manifest.webmanifest?v=df591d398a",
  "/icons/icon-192.png?v=df591d398a",
  "/icons/icon-512.png?v=df591d398a",
  "/icons/icon-maskable-192.png?v=df591d398a",
  "/icons/icon-maskable-512.png?v=df591d398a",
  "/sfx/tick.mp3?v=df591d398a",
  "/sfx/slam.mp3?v=df591d398a",
  "/sfx/reject.mp3?v=df591d398a",
  "/sfx/thud.mp3?v=df591d398a",
  "/sfx/undo.mp3?v=df591d398a",
  "/sfx/clear.mp3?v=df591d398a",
  "/sfx/hold-loop.mp3?v=df591d398a",
  "/sfx/sheet.mp3?v=df591d398a",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=df591d398a",
  "/foley/chord-hold-loop.wav?v=df591d398a",
  "/foley/chord-reject.wav?v=df591d398a",
  "/foley/chord-sheet.wav?v=df591d398a",
  "/foley/chord-slam.wav?v=df591d398a",
  "/foley/chord-thud.wav?v=df591d398a",
  "/foley/chord-tick.wav?v=df591d398a",
  "/foley/chord-undo.wav?v=df591d398a",
  "/foley/keys-clear.wav?v=df591d398a",
  "/foley/keys-hold-loop.wav?v=df591d398a",
  "/foley/keys-reject.wav?v=df591d398a",
  "/foley/keys-sheet.wav?v=df591d398a",
  "/foley/keys-slam.wav?v=df591d398a",
  "/foley/keys-thud.wav?v=df591d398a",
  "/foley/keys-tick.wav?v=df591d398a",
  "/foley/keys-undo.wav?v=df591d398a",
  "/foley/nocturne-clear.wav?v=df591d398a",
  "/foley/nocturne-hold-loop.wav?v=df591d398a",
  "/foley/nocturne-reject.wav?v=df591d398a",
  "/foley/nocturne-sheet.wav?v=df591d398a",
  "/foley/nocturne-slam.wav?v=df591d398a",
  "/foley/nocturne-thud.wav?v=df591d398a",
  "/foley/nocturne-tick.wav?v=df591d398a",
  "/foley/nocturne-undo.wav?v=df591d398a",
  "/foley/pearl-clear.wav?v=df591d398a",
  "/foley/pearl-hold-loop.wav?v=df591d398a",
  "/foley/pearl-reject.wav?v=df591d398a",
  "/foley/pearl-sheet.wav?v=df591d398a",
  "/foley/pearl-slam.wav?v=df591d398a",
  "/foley/pearl-thud.wav?v=df591d398a",
  "/foley/pearl-tick.wav?v=df591d398a",
  "/foley/pearl-undo.wav?v=df591d398a",
  "/foley/phase-clear.wav?v=df591d398a",
  "/foley/phase-hold-loop.wav?v=df591d398a",
  "/foley/phase-reject.wav?v=df591d398a",
  "/foley/phase-sheet.wav?v=df591d398a",
  "/foley/phase-slam.wav?v=df591d398a",
  "/foley/phase-thud.wav?v=df591d398a",
  "/foley/phase-tick.wav?v=df591d398a",
  "/foley/phase-undo.wav?v=df591d398a",
  "/foley/pixel-clear.wav?v=df591d398a",
  "/foley/pixel-hold-loop.wav?v=df591d398a",
  "/foley/pixel-reject.wav?v=df591d398a",
  "/foley/pixel-sheet.wav?v=df591d398a",
  "/foley/pixel-slam.wav?v=df591d398a",
  "/foley/pixel-thud.wav?v=df591d398a",
  "/foley/pixel-tick.wav?v=df591d398a",
  "/foley/pixel-undo.wav?v=df591d398a",
  "/foley/relay-clear.wav?v=df591d398a",
  "/foley/relay-hold-loop.wav?v=df591d398a",
  "/foley/relay-reject.wav?v=df591d398a",
  "/foley/relay-sheet.wav?v=df591d398a",
  "/foley/relay-slam.wav?v=df591d398a",
  "/foley/relay-thud.wav?v=df591d398a",
  "/foley/relay-tick.wav?v=df591d398a",
  "/foley/relay-undo.wav?v=df591d398a",
  "/foley/snap-clear.wav?v=df591d398a",
  "/foley/snap-hold-loop.wav?v=df591d398a",
  "/foley/snap-reject.wav?v=df591d398a",
  "/foley/snap-sheet.wav?v=df591d398a",
  "/foley/snap-slam.wav?v=df591d398a",
  "/foley/snap-thud.wav?v=df591d398a",
  "/foley/snap-tick.wav?v=df591d398a",
  "/foley/snap-undo.wav?v=df591d398a",
  "/foley/touch-clear.wav?v=df591d398a",
  "/foley/touch-hold-loop.wav?v=df591d398a",
  "/foley/touch-reject.wav?v=df591d398a",
  "/foley/touch-sheet.wav?v=df591d398a",
  "/foley/touch-slam.wav?v=df591d398a",
  "/foley/touch-thud.wav?v=df591d398a",
  "/foley/touch-tick.wav?v=df591d398a",
  "/foley/touch-undo.wav?v=df591d398a",
  "/foley/velvet-clear.wav?v=df591d398a",
  "/foley/velvet-hold-loop.wav?v=df591d398a",
  "/foley/velvet-reject.wav?v=df591d398a",
  "/foley/velvet-sheet.wav?v=df591d398a",
  "/foley/velvet-slam.wav?v=df591d398a",
  "/foley/velvet-thud.wav?v=df591d398a",
  "/foley/velvet-tick.wav?v=df591d398a",
  "/foley/velvet-undo.wav?v=df591d398a",
  "/voice/mc-approved-alt.wav?v=df591d398a",
  "/voice/mc-approved-en.wav?v=df591d398a",
  "/voice/mc-approved.wav?v=df591d398a",
  "/voice/mc-ask.wav?v=df591d398a",
  "/voice/mc-back.wav?v=df591d398a",
  "/voice/mc-cancelled.wav?v=df591d398a",
  "/voice/mc-card.wav?v=df591d398a",
  "/voice/mc-check.wav?v=df591d398a",
  "/voice/mc-checking.wav?v=df591d398a",
  "/voice/mc-delivered.wav?v=df591d398a",
  "/voice/mc-double.wav?v=df591d398a",
  "/voice/mc-got-it.wav?v=df591d398a",
  "/voice/mc-next.wav?v=df591d398a",
  "/voice/mc-note.wav?v=df591d398a",
  "/voice/mc-pyun.wav?v=df591d398a",
  "/voice/mc-quick.wav?v=df591d398a",
  "/voice/mc-received.wav?v=df591d398a",
  "/voice/mc-restored.wav?v=df591d398a",
  "/voice/mc-send-it.wav?v=df591d398a",
  "/voice/mc-sending-alt.wav?v=df591d398a",
  "/voice/mc-sending.wav?v=df591d398a",
  "/voice/mc-sent-en.wav?v=df591d398a",
  "/voice/mc-sent.wav?v=df591d398a",
  "/voice/mc-shupa.wav?v=df591d398a",
  "/voice/mc-shushu.wav?v=df591d398a",
  "/voice/mc-tell.wav?v=df591d398a",
  "/voice/mc-twirl.wav?v=df591d398a",
  "/voice/mc-undo-en.wav?v=df591d398a",
  "/voice/mc-undo.wav?v=df591d398a",
  "/voice/se-brass.wav?v=df591d398a",
  "/voice/se-coins.wav?v=df591d398a",
  "/voice/se-doubletake.wav?v=df591d398a",
  "/voice/se-drip.wav?v=df591d398a",
  "/voice/se-fly.wav?v=df591d398a",
  "/voice/se-launch.wav?v=df591d398a",
  "/voice/se-mail.wav?v=df591d398a",
  "/voice/se-pencil.wav?v=df591d398a",
  "/voice/se-pips.wav?v=df591d398a",
  "/voice/se-pizz.wav?v=df591d398a",
  "/voice/se-receipt.wav?v=df591d398a",
  "/voice/se-register.wav?v=df591d398a",
  "/voice/se-rewind.wav?v=df591d398a",
  "/voice/se-roll.wav?v=df591d398a",
  "/voice/se-scratch.wav?v=df591d398a",
  "/voice/se-sling.wav?v=df591d398a",
  "/voice/se-spring.wav?v=df591d398a",
  "/voice/se-stamp.wav?v=df591d398a",
  "/voice/se-type.wav?v=df591d398a"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=df591d398a"')) throw Error("Version mismatch");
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
