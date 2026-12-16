// SWIPEDECK service worker (asset version c375ee3b99).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-c375ee3b99";
const SHELL = [
  "/favicon.svg?v=c375ee3b99",
  "/skin-init.js?v=c375ee3b99",
  "/styles.css?v=c375ee3b99",
  "/dist/app.js?v=c375ee3b99",
  "/manifest.webmanifest?v=c375ee3b99",
  "/icons/icon-192.png?v=c375ee3b99",
  "/icons/icon-512.png?v=c375ee3b99",
  "/icons/icon-maskable-192.png?v=c375ee3b99",
  "/icons/icon-maskable-512.png?v=c375ee3b99",
  "/sfx/tick.mp3?v=c375ee3b99",
  "/sfx/slam.mp3?v=c375ee3b99",
  "/sfx/reject.mp3?v=c375ee3b99",
  "/sfx/thud.mp3?v=c375ee3b99",
  "/sfx/undo.mp3?v=c375ee3b99",
  "/sfx/clear.mp3?v=c375ee3b99",
  "/sfx/hold-loop.mp3?v=c375ee3b99",
  "/sfx/sheet.mp3?v=c375ee3b99",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=c375ee3b99",
  "/foley/chord-hold-loop.wav?v=c375ee3b99",
  "/foley/chord-reject.wav?v=c375ee3b99",
  "/foley/chord-sheet.wav?v=c375ee3b99",
  "/foley/chord-slam.wav?v=c375ee3b99",
  "/foley/chord-thud.wav?v=c375ee3b99",
  "/foley/chord-tick.wav?v=c375ee3b99",
  "/foley/chord-undo.wav?v=c375ee3b99",
  "/foley/keys-clear.wav?v=c375ee3b99",
  "/foley/keys-hold-loop.wav?v=c375ee3b99",
  "/foley/keys-reject.wav?v=c375ee3b99",
  "/foley/keys-sheet.wav?v=c375ee3b99",
  "/foley/keys-slam.wav?v=c375ee3b99",
  "/foley/keys-thud.wav?v=c375ee3b99",
  "/foley/keys-tick.wav?v=c375ee3b99",
  "/foley/keys-undo.wav?v=c375ee3b99",
  "/foley/nocturne-clear.wav?v=c375ee3b99",
  "/foley/nocturne-hold-loop.wav?v=c375ee3b99",
  "/foley/nocturne-reject.wav?v=c375ee3b99",
  "/foley/nocturne-sheet.wav?v=c375ee3b99",
  "/foley/nocturne-slam.wav?v=c375ee3b99",
  "/foley/nocturne-thud.wav?v=c375ee3b99",
  "/foley/nocturne-tick.wav?v=c375ee3b99",
  "/foley/nocturne-undo.wav?v=c375ee3b99",
  "/foley/pearl-clear.wav?v=c375ee3b99",
  "/foley/pearl-hold-loop.wav?v=c375ee3b99",
  "/foley/pearl-reject.wav?v=c375ee3b99",
  "/foley/pearl-sheet.wav?v=c375ee3b99",
  "/foley/pearl-slam.wav?v=c375ee3b99",
  "/foley/pearl-thud.wav?v=c375ee3b99",
  "/foley/pearl-tick.wav?v=c375ee3b99",
  "/foley/pearl-undo.wav?v=c375ee3b99",
  "/foley/phase-clear.wav?v=c375ee3b99",
  "/foley/phase-hold-loop.wav?v=c375ee3b99",
  "/foley/phase-reject.wav?v=c375ee3b99",
  "/foley/phase-sheet.wav?v=c375ee3b99",
  "/foley/phase-slam.wav?v=c375ee3b99",
  "/foley/phase-thud.wav?v=c375ee3b99",
  "/foley/phase-tick.wav?v=c375ee3b99",
  "/foley/phase-undo.wav?v=c375ee3b99",
  "/foley/pixel-clear.wav?v=c375ee3b99",
  "/foley/pixel-hold-loop.wav?v=c375ee3b99",
  "/foley/pixel-reject.wav?v=c375ee3b99",
  "/foley/pixel-sheet.wav?v=c375ee3b99",
  "/foley/pixel-slam.wav?v=c375ee3b99",
  "/foley/pixel-thud.wav?v=c375ee3b99",
  "/foley/pixel-tick.wav?v=c375ee3b99",
  "/foley/pixel-undo.wav?v=c375ee3b99",
  "/foley/relay-clear.wav?v=c375ee3b99",
  "/foley/relay-hold-loop.wav?v=c375ee3b99",
  "/foley/relay-reject.wav?v=c375ee3b99",
  "/foley/relay-sheet.wav?v=c375ee3b99",
  "/foley/relay-slam.wav?v=c375ee3b99",
  "/foley/relay-thud.wav?v=c375ee3b99",
  "/foley/relay-tick.wav?v=c375ee3b99",
  "/foley/relay-undo.wav?v=c375ee3b99",
  "/foley/snap-clear.wav?v=c375ee3b99",
  "/foley/snap-hold-loop.wav?v=c375ee3b99",
  "/foley/snap-reject.wav?v=c375ee3b99",
  "/foley/snap-sheet.wav?v=c375ee3b99",
  "/foley/snap-slam.wav?v=c375ee3b99",
  "/foley/snap-thud.wav?v=c375ee3b99",
  "/foley/snap-tick.wav?v=c375ee3b99",
  "/foley/snap-undo.wav?v=c375ee3b99",
  "/foley/touch-clear.wav?v=c375ee3b99",
  "/foley/touch-hold-loop.wav?v=c375ee3b99",
  "/foley/touch-reject.wav?v=c375ee3b99",
  "/foley/touch-sheet.wav?v=c375ee3b99",
  "/foley/touch-slam.wav?v=c375ee3b99",
  "/foley/touch-thud.wav?v=c375ee3b99",
  "/foley/touch-tick.wav?v=c375ee3b99",
  "/foley/touch-undo.wav?v=c375ee3b99",
  "/foley/velvet-clear.wav?v=c375ee3b99",
  "/foley/velvet-hold-loop.wav?v=c375ee3b99",
  "/foley/velvet-reject.wav?v=c375ee3b99",
  "/foley/velvet-sheet.wav?v=c375ee3b99",
  "/foley/velvet-slam.wav?v=c375ee3b99",
  "/foley/velvet-thud.wav?v=c375ee3b99",
  "/foley/velvet-tick.wav?v=c375ee3b99",
  "/foley/velvet-undo.wav?v=c375ee3b99",
  "/voice/mc-approved-alt.wav?v=c375ee3b99",
  "/voice/mc-approved-en.wav?v=c375ee3b99",
  "/voice/mc-approved.wav?v=c375ee3b99",
  "/voice/mc-ask.wav?v=c375ee3b99",
  "/voice/mc-back.wav?v=c375ee3b99",
  "/voice/mc-cancelled.wav?v=c375ee3b99",
  "/voice/mc-card.wav?v=c375ee3b99",
  "/voice/mc-check.wav?v=c375ee3b99",
  "/voice/mc-checking.wav?v=c375ee3b99",
  "/voice/mc-delivered.wav?v=c375ee3b99",
  "/voice/mc-double.wav?v=c375ee3b99",
  "/voice/mc-got-it.wav?v=c375ee3b99",
  "/voice/mc-next.wav?v=c375ee3b99",
  "/voice/mc-note.wav?v=c375ee3b99",
  "/voice/mc-pyun.wav?v=c375ee3b99",
  "/voice/mc-quick.wav?v=c375ee3b99",
  "/voice/mc-received.wav?v=c375ee3b99",
  "/voice/mc-restored.wav?v=c375ee3b99",
  "/voice/mc-send-it.wav?v=c375ee3b99",
  "/voice/mc-sending-alt.wav?v=c375ee3b99",
  "/voice/mc-sending.wav?v=c375ee3b99",
  "/voice/mc-sent-en.wav?v=c375ee3b99",
  "/voice/mc-sent.wav?v=c375ee3b99",
  "/voice/mc-shupa.wav?v=c375ee3b99",
  "/voice/mc-shushu.wav?v=c375ee3b99",
  "/voice/mc-tell.wav?v=c375ee3b99",
  "/voice/mc-twirl.wav?v=c375ee3b99",
  "/voice/mc-undo-en.wav?v=c375ee3b99",
  "/voice/mc-undo.wav?v=c375ee3b99",
  "/voice/se-brass.wav?v=c375ee3b99",
  "/voice/se-coins.wav?v=c375ee3b99",
  "/voice/se-doubletake.wav?v=c375ee3b99",
  "/voice/se-drip.wav?v=c375ee3b99",
  "/voice/se-fly.wav?v=c375ee3b99",
  "/voice/se-launch.wav?v=c375ee3b99",
  "/voice/se-mail.wav?v=c375ee3b99",
  "/voice/se-pencil.wav?v=c375ee3b99",
  "/voice/se-pips.wav?v=c375ee3b99",
  "/voice/se-pizz.wav?v=c375ee3b99",
  "/voice/se-receipt.wav?v=c375ee3b99",
  "/voice/se-register.wav?v=c375ee3b99",
  "/voice/se-rewind.wav?v=c375ee3b99",
  "/voice/se-roll.wav?v=c375ee3b99",
  "/voice/se-scratch.wav?v=c375ee3b99",
  "/voice/se-sling.wav?v=c375ee3b99",
  "/voice/se-spring.wav?v=c375ee3b99",
  "/voice/se-stamp.wav?v=c375ee3b99",
  "/voice/se-type.wav?v=c375ee3b99"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=c375ee3b99"')) throw Error("Version mismatch");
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
