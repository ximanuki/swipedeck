// SWIPEDECK service worker (asset version a4a057c26c).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-a4a057c26c";
const SHELL = [
  "/favicon.svg?v=a4a057c26c",
  "/skin-init.js?v=a4a057c26c",
  "/styles.css?v=a4a057c26c",
  "/dist/app.js?v=a4a057c26c",
  "/manifest.webmanifest?v=a4a057c26c",
  "/icons/icon-192.png?v=a4a057c26c",
  "/icons/icon-512.png?v=a4a057c26c",
  "/icons/icon-maskable-192.png?v=a4a057c26c",
  "/icons/icon-maskable-512.png?v=a4a057c26c",
  "/sfx/tick.mp3?v=a4a057c26c",
  "/sfx/slam.mp3?v=a4a057c26c",
  "/sfx/reject.mp3?v=a4a057c26c",
  "/sfx/thud.mp3?v=a4a057c26c",
  "/sfx/undo.mp3?v=a4a057c26c",
  "/sfx/clear.mp3?v=a4a057c26c",
  "/sfx/hold-loop.mp3?v=a4a057c26c",
  "/sfx/sheet.mp3?v=a4a057c26c",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=a4a057c26c",
  "/foley/chord-hold-loop.wav?v=a4a057c26c",
  "/foley/chord-reject.wav?v=a4a057c26c",
  "/foley/chord-sheet.wav?v=a4a057c26c",
  "/foley/chord-slam.wav?v=a4a057c26c",
  "/foley/chord-thud.wav?v=a4a057c26c",
  "/foley/chord-tick.wav?v=a4a057c26c",
  "/foley/chord-undo.wav?v=a4a057c26c",
  "/foley/keys-clear.wav?v=a4a057c26c",
  "/foley/keys-hold-loop.wav?v=a4a057c26c",
  "/foley/keys-reject.wav?v=a4a057c26c",
  "/foley/keys-sheet.wav?v=a4a057c26c",
  "/foley/keys-slam.wav?v=a4a057c26c",
  "/foley/keys-thud.wav?v=a4a057c26c",
  "/foley/keys-tick.wav?v=a4a057c26c",
  "/foley/keys-undo.wav?v=a4a057c26c",
  "/foley/nocturne-clear.wav?v=a4a057c26c",
  "/foley/nocturne-hold-loop.wav?v=a4a057c26c",
  "/foley/nocturne-reject.wav?v=a4a057c26c",
  "/foley/nocturne-sheet.wav?v=a4a057c26c",
  "/foley/nocturne-slam.wav?v=a4a057c26c",
  "/foley/nocturne-thud.wav?v=a4a057c26c",
  "/foley/nocturne-tick.wav?v=a4a057c26c",
  "/foley/nocturne-undo.wav?v=a4a057c26c",
  "/foley/pearl-clear.wav?v=a4a057c26c",
  "/foley/pearl-hold-loop.wav?v=a4a057c26c",
  "/foley/pearl-reject.wav?v=a4a057c26c",
  "/foley/pearl-sheet.wav?v=a4a057c26c",
  "/foley/pearl-slam.wav?v=a4a057c26c",
  "/foley/pearl-thud.wav?v=a4a057c26c",
  "/foley/pearl-tick.wav?v=a4a057c26c",
  "/foley/pearl-undo.wav?v=a4a057c26c",
  "/foley/phase-clear.wav?v=a4a057c26c",
  "/foley/phase-hold-loop.wav?v=a4a057c26c",
  "/foley/phase-reject.wav?v=a4a057c26c",
  "/foley/phase-sheet.wav?v=a4a057c26c",
  "/foley/phase-slam.wav?v=a4a057c26c",
  "/foley/phase-thud.wav?v=a4a057c26c",
  "/foley/phase-tick.wav?v=a4a057c26c",
  "/foley/phase-undo.wav?v=a4a057c26c",
  "/foley/pixel-clear.wav?v=a4a057c26c",
  "/foley/pixel-hold-loop.wav?v=a4a057c26c",
  "/foley/pixel-reject.wav?v=a4a057c26c",
  "/foley/pixel-sheet.wav?v=a4a057c26c",
  "/foley/pixel-slam.wav?v=a4a057c26c",
  "/foley/pixel-thud.wav?v=a4a057c26c",
  "/foley/pixel-tick.wav?v=a4a057c26c",
  "/foley/pixel-undo.wav?v=a4a057c26c",
  "/foley/relay-clear.wav?v=a4a057c26c",
  "/foley/relay-hold-loop.wav?v=a4a057c26c",
  "/foley/relay-reject.wav?v=a4a057c26c",
  "/foley/relay-sheet.wav?v=a4a057c26c",
  "/foley/relay-slam.wav?v=a4a057c26c",
  "/foley/relay-thud.wav?v=a4a057c26c",
  "/foley/relay-tick.wav?v=a4a057c26c",
  "/foley/relay-undo.wav?v=a4a057c26c",
  "/foley/snap-clear.wav?v=a4a057c26c",
  "/foley/snap-hold-loop.wav?v=a4a057c26c",
  "/foley/snap-reject.wav?v=a4a057c26c",
  "/foley/snap-sheet.wav?v=a4a057c26c",
  "/foley/snap-slam.wav?v=a4a057c26c",
  "/foley/snap-thud.wav?v=a4a057c26c",
  "/foley/snap-tick.wav?v=a4a057c26c",
  "/foley/snap-undo.wav?v=a4a057c26c",
  "/foley/touch-clear.wav?v=a4a057c26c",
  "/foley/touch-hold-loop.wav?v=a4a057c26c",
  "/foley/touch-reject.wav?v=a4a057c26c",
  "/foley/touch-sheet.wav?v=a4a057c26c",
  "/foley/touch-slam.wav?v=a4a057c26c",
  "/foley/touch-thud.wav?v=a4a057c26c",
  "/foley/touch-tick.wav?v=a4a057c26c",
  "/foley/touch-undo.wav?v=a4a057c26c",
  "/foley/velvet-clear.wav?v=a4a057c26c",
  "/foley/velvet-hold-loop.wav?v=a4a057c26c",
  "/foley/velvet-reject.wav?v=a4a057c26c",
  "/foley/velvet-sheet.wav?v=a4a057c26c",
  "/foley/velvet-slam.wav?v=a4a057c26c",
  "/foley/velvet-thud.wav?v=a4a057c26c",
  "/foley/velvet-tick.wav?v=a4a057c26c",
  "/foley/velvet-undo.wav?v=a4a057c26c",
  "/voice/mc-approved-alt.wav?v=a4a057c26c",
  "/voice/mc-approved-en.wav?v=a4a057c26c",
  "/voice/mc-approved.wav?v=a4a057c26c",
  "/voice/mc-ask.wav?v=a4a057c26c",
  "/voice/mc-back.wav?v=a4a057c26c",
  "/voice/mc-cancelled.wav?v=a4a057c26c",
  "/voice/mc-card.wav?v=a4a057c26c",
  "/voice/mc-check.wav?v=a4a057c26c",
  "/voice/mc-checking.wav?v=a4a057c26c",
  "/voice/mc-delivered.wav?v=a4a057c26c",
  "/voice/mc-double.wav?v=a4a057c26c",
  "/voice/mc-got-it.wav?v=a4a057c26c",
  "/voice/mc-next.wav?v=a4a057c26c",
  "/voice/mc-note.wav?v=a4a057c26c",
  "/voice/mc-pyun.wav?v=a4a057c26c",
  "/voice/mc-quick.wav?v=a4a057c26c",
  "/voice/mc-received.wav?v=a4a057c26c",
  "/voice/mc-restored.wav?v=a4a057c26c",
  "/voice/mc-send-it.wav?v=a4a057c26c",
  "/voice/mc-sending-alt.wav?v=a4a057c26c",
  "/voice/mc-sending.wav?v=a4a057c26c",
  "/voice/mc-sent-en.wav?v=a4a057c26c",
  "/voice/mc-sent.wav?v=a4a057c26c",
  "/voice/mc-shupa.wav?v=a4a057c26c",
  "/voice/mc-shushu.wav?v=a4a057c26c",
  "/voice/mc-tell.wav?v=a4a057c26c",
  "/voice/mc-twirl.wav?v=a4a057c26c",
  "/voice/mc-undo-en.wav?v=a4a057c26c",
  "/voice/mc-undo.wav?v=a4a057c26c",
  "/voice/se-brass.wav?v=a4a057c26c",
  "/voice/se-coins.wav?v=a4a057c26c",
  "/voice/se-doubletake.wav?v=a4a057c26c",
  "/voice/se-drip.wav?v=a4a057c26c",
  "/voice/se-fly.wav?v=a4a057c26c",
  "/voice/se-launch.wav?v=a4a057c26c",
  "/voice/se-mail.wav?v=a4a057c26c",
  "/voice/se-pencil.wav?v=a4a057c26c",
  "/voice/se-pips.wav?v=a4a057c26c",
  "/voice/se-pizz.wav?v=a4a057c26c",
  "/voice/se-receipt.wav?v=a4a057c26c",
  "/voice/se-register.wav?v=a4a057c26c",
  "/voice/se-rewind.wav?v=a4a057c26c",
  "/voice/se-roll.wav?v=a4a057c26c",
  "/voice/se-scratch.wav?v=a4a057c26c",
  "/voice/se-sling.wav?v=a4a057c26c",
  "/voice/se-spring.wav?v=a4a057c26c",
  "/voice/se-stamp.wav?v=a4a057c26c",
  "/voice/se-type.wav?v=a4a057c26c"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=a4a057c26c"')) throw Error("Version mismatch");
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
