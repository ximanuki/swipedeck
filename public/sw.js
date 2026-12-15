// SWIPEDECK service worker (asset version 5da1c8b3bd).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-5da1c8b3bd";
const SHELL = [
  "/favicon.svg?v=5da1c8b3bd",
  "/skin-init.js?v=5da1c8b3bd",
  "/styles.css?v=5da1c8b3bd",
  "/dist/app.js?v=5da1c8b3bd",
  "/manifest.webmanifest?v=5da1c8b3bd",
  "/icons/icon-192.png?v=5da1c8b3bd",
  "/icons/icon-512.png?v=5da1c8b3bd",
  "/icons/icon-maskable-192.png?v=5da1c8b3bd",
  "/icons/icon-maskable-512.png?v=5da1c8b3bd",
  "/sfx/tick.mp3?v=5da1c8b3bd",
  "/sfx/slam.mp3?v=5da1c8b3bd",
  "/sfx/reject.mp3?v=5da1c8b3bd",
  "/sfx/thud.mp3?v=5da1c8b3bd",
  "/sfx/undo.mp3?v=5da1c8b3bd",
  "/sfx/clear.mp3?v=5da1c8b3bd",
  "/sfx/hold-loop.mp3?v=5da1c8b3bd",
  "/sfx/sheet.mp3?v=5da1c8b3bd",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=5da1c8b3bd",
  "/foley/chord-hold-loop.wav?v=5da1c8b3bd",
  "/foley/chord-reject.wav?v=5da1c8b3bd",
  "/foley/chord-sheet.wav?v=5da1c8b3bd",
  "/foley/chord-slam.wav?v=5da1c8b3bd",
  "/foley/chord-thud.wav?v=5da1c8b3bd",
  "/foley/chord-tick.wav?v=5da1c8b3bd",
  "/foley/chord-undo.wav?v=5da1c8b3bd",
  "/foley/keys-clear.wav?v=5da1c8b3bd",
  "/foley/keys-hold-loop.wav?v=5da1c8b3bd",
  "/foley/keys-reject.wav?v=5da1c8b3bd",
  "/foley/keys-sheet.wav?v=5da1c8b3bd",
  "/foley/keys-slam.wav?v=5da1c8b3bd",
  "/foley/keys-thud.wav?v=5da1c8b3bd",
  "/foley/keys-tick.wav?v=5da1c8b3bd",
  "/foley/keys-undo.wav?v=5da1c8b3bd",
  "/foley/nocturne-clear.wav?v=5da1c8b3bd",
  "/foley/nocturne-hold-loop.wav?v=5da1c8b3bd",
  "/foley/nocturne-reject.wav?v=5da1c8b3bd",
  "/foley/nocturne-sheet.wav?v=5da1c8b3bd",
  "/foley/nocturne-slam.wav?v=5da1c8b3bd",
  "/foley/nocturne-thud.wav?v=5da1c8b3bd",
  "/foley/nocturne-tick.wav?v=5da1c8b3bd",
  "/foley/nocturne-undo.wav?v=5da1c8b3bd",
  "/foley/pearl-clear.wav?v=5da1c8b3bd",
  "/foley/pearl-hold-loop.wav?v=5da1c8b3bd",
  "/foley/pearl-reject.wav?v=5da1c8b3bd",
  "/foley/pearl-sheet.wav?v=5da1c8b3bd",
  "/foley/pearl-slam.wav?v=5da1c8b3bd",
  "/foley/pearl-thud.wav?v=5da1c8b3bd",
  "/foley/pearl-tick.wav?v=5da1c8b3bd",
  "/foley/pearl-undo.wav?v=5da1c8b3bd",
  "/foley/phase-clear.wav?v=5da1c8b3bd",
  "/foley/phase-hold-loop.wav?v=5da1c8b3bd",
  "/foley/phase-reject.wav?v=5da1c8b3bd",
  "/foley/phase-sheet.wav?v=5da1c8b3bd",
  "/foley/phase-slam.wav?v=5da1c8b3bd",
  "/foley/phase-thud.wav?v=5da1c8b3bd",
  "/foley/phase-tick.wav?v=5da1c8b3bd",
  "/foley/phase-undo.wav?v=5da1c8b3bd",
  "/foley/pixel-clear.wav?v=5da1c8b3bd",
  "/foley/pixel-hold-loop.wav?v=5da1c8b3bd",
  "/foley/pixel-reject.wav?v=5da1c8b3bd",
  "/foley/pixel-sheet.wav?v=5da1c8b3bd",
  "/foley/pixel-slam.wav?v=5da1c8b3bd",
  "/foley/pixel-thud.wav?v=5da1c8b3bd",
  "/foley/pixel-tick.wav?v=5da1c8b3bd",
  "/foley/pixel-undo.wav?v=5da1c8b3bd",
  "/foley/relay-clear.wav?v=5da1c8b3bd",
  "/foley/relay-hold-loop.wav?v=5da1c8b3bd",
  "/foley/relay-reject.wav?v=5da1c8b3bd",
  "/foley/relay-sheet.wav?v=5da1c8b3bd",
  "/foley/relay-slam.wav?v=5da1c8b3bd",
  "/foley/relay-thud.wav?v=5da1c8b3bd",
  "/foley/relay-tick.wav?v=5da1c8b3bd",
  "/foley/relay-undo.wav?v=5da1c8b3bd",
  "/foley/snap-clear.wav?v=5da1c8b3bd",
  "/foley/snap-hold-loop.wav?v=5da1c8b3bd",
  "/foley/snap-reject.wav?v=5da1c8b3bd",
  "/foley/snap-sheet.wav?v=5da1c8b3bd",
  "/foley/snap-slam.wav?v=5da1c8b3bd",
  "/foley/snap-thud.wav?v=5da1c8b3bd",
  "/foley/snap-tick.wav?v=5da1c8b3bd",
  "/foley/snap-undo.wav?v=5da1c8b3bd",
  "/foley/touch-clear.wav?v=5da1c8b3bd",
  "/foley/touch-hold-loop.wav?v=5da1c8b3bd",
  "/foley/touch-reject.wav?v=5da1c8b3bd",
  "/foley/touch-sheet.wav?v=5da1c8b3bd",
  "/foley/touch-slam.wav?v=5da1c8b3bd",
  "/foley/touch-thud.wav?v=5da1c8b3bd",
  "/foley/touch-tick.wav?v=5da1c8b3bd",
  "/foley/touch-undo.wav?v=5da1c8b3bd",
  "/foley/velvet-clear.wav?v=5da1c8b3bd",
  "/foley/velvet-hold-loop.wav?v=5da1c8b3bd",
  "/foley/velvet-reject.wav?v=5da1c8b3bd",
  "/foley/velvet-sheet.wav?v=5da1c8b3bd",
  "/foley/velvet-slam.wav?v=5da1c8b3bd",
  "/foley/velvet-thud.wav?v=5da1c8b3bd",
  "/foley/velvet-tick.wav?v=5da1c8b3bd",
  "/foley/velvet-undo.wav?v=5da1c8b3bd",
  "/voice/mc-approved-alt.wav?v=5da1c8b3bd",
  "/voice/mc-approved-en.wav?v=5da1c8b3bd",
  "/voice/mc-approved.wav?v=5da1c8b3bd",
  "/voice/mc-ask.wav?v=5da1c8b3bd",
  "/voice/mc-back.wav?v=5da1c8b3bd",
  "/voice/mc-cancelled.wav?v=5da1c8b3bd",
  "/voice/mc-card.wav?v=5da1c8b3bd",
  "/voice/mc-check.wav?v=5da1c8b3bd",
  "/voice/mc-checking.wav?v=5da1c8b3bd",
  "/voice/mc-delivered.wav?v=5da1c8b3bd",
  "/voice/mc-double.wav?v=5da1c8b3bd",
  "/voice/mc-got-it.wav?v=5da1c8b3bd",
  "/voice/mc-next.wav?v=5da1c8b3bd",
  "/voice/mc-note.wav?v=5da1c8b3bd",
  "/voice/mc-pyun.wav?v=5da1c8b3bd",
  "/voice/mc-quick.wav?v=5da1c8b3bd",
  "/voice/mc-received.wav?v=5da1c8b3bd",
  "/voice/mc-restored.wav?v=5da1c8b3bd",
  "/voice/mc-send-it.wav?v=5da1c8b3bd",
  "/voice/mc-sending-alt.wav?v=5da1c8b3bd",
  "/voice/mc-sending.wav?v=5da1c8b3bd",
  "/voice/mc-sent-en.wav?v=5da1c8b3bd",
  "/voice/mc-sent.wav?v=5da1c8b3bd",
  "/voice/mc-shupa.wav?v=5da1c8b3bd",
  "/voice/mc-shushu.wav?v=5da1c8b3bd",
  "/voice/mc-tell.wav?v=5da1c8b3bd",
  "/voice/mc-twirl.wav?v=5da1c8b3bd",
  "/voice/mc-undo-en.wav?v=5da1c8b3bd",
  "/voice/mc-undo.wav?v=5da1c8b3bd",
  "/voice/se-brass.wav?v=5da1c8b3bd",
  "/voice/se-coins.wav?v=5da1c8b3bd",
  "/voice/se-doubletake.wav?v=5da1c8b3bd",
  "/voice/se-drip.wav?v=5da1c8b3bd",
  "/voice/se-fly.wav?v=5da1c8b3bd",
  "/voice/se-launch.wav?v=5da1c8b3bd",
  "/voice/se-mail.wav?v=5da1c8b3bd",
  "/voice/se-pencil.wav?v=5da1c8b3bd",
  "/voice/se-pips.wav?v=5da1c8b3bd",
  "/voice/se-pizz.wav?v=5da1c8b3bd",
  "/voice/se-receipt.wav?v=5da1c8b3bd",
  "/voice/se-register.wav?v=5da1c8b3bd",
  "/voice/se-rewind.wav?v=5da1c8b3bd",
  "/voice/se-roll.wav?v=5da1c8b3bd",
  "/voice/se-scratch.wav?v=5da1c8b3bd",
  "/voice/se-sling.wav?v=5da1c8b3bd",
  "/voice/se-spring.wav?v=5da1c8b3bd",
  "/voice/se-stamp.wav?v=5da1c8b3bd",
  "/voice/se-type.wav?v=5da1c8b3bd"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=5da1c8b3bd"')) throw Error("Version mismatch");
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
