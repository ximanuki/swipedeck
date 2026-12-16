// SWIPEDECK service worker (asset version e7dfd829fa).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-e7dfd829fa";
const SHELL = [
  "/favicon.svg?v=e7dfd829fa",
  "/skin-init.js?v=e7dfd829fa",
  "/styles.css?v=e7dfd829fa",
  "/dist/app.js?v=e7dfd829fa",
  "/manifest.webmanifest?v=e7dfd829fa",
  "/icons/icon-192.png?v=e7dfd829fa",
  "/icons/icon-512.png?v=e7dfd829fa",
  "/icons/icon-maskable-192.png?v=e7dfd829fa",
  "/icons/icon-maskable-512.png?v=e7dfd829fa",
  "/sfx/tick.mp3?v=e7dfd829fa",
  "/sfx/slam.mp3?v=e7dfd829fa",
  "/sfx/reject.mp3?v=e7dfd829fa",
  "/sfx/thud.mp3?v=e7dfd829fa",
  "/sfx/undo.mp3?v=e7dfd829fa",
  "/sfx/clear.mp3?v=e7dfd829fa",
  "/sfx/hold-loop.mp3?v=e7dfd829fa",
  "/sfx/sheet.mp3?v=e7dfd829fa",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=e7dfd829fa",
  "/foley/chord-hold-loop.wav?v=e7dfd829fa",
  "/foley/chord-reject.wav?v=e7dfd829fa",
  "/foley/chord-sheet.wav?v=e7dfd829fa",
  "/foley/chord-slam.wav?v=e7dfd829fa",
  "/foley/chord-thud.wav?v=e7dfd829fa",
  "/foley/chord-tick.wav?v=e7dfd829fa",
  "/foley/chord-undo.wav?v=e7dfd829fa",
  "/foley/keys-clear.wav?v=e7dfd829fa",
  "/foley/keys-hold-loop.wav?v=e7dfd829fa",
  "/foley/keys-reject.wav?v=e7dfd829fa",
  "/foley/keys-sheet.wav?v=e7dfd829fa",
  "/foley/keys-slam.wav?v=e7dfd829fa",
  "/foley/keys-thud.wav?v=e7dfd829fa",
  "/foley/keys-tick.wav?v=e7dfd829fa",
  "/foley/keys-undo.wav?v=e7dfd829fa",
  "/foley/nocturne-clear.wav?v=e7dfd829fa",
  "/foley/nocturne-hold-loop.wav?v=e7dfd829fa",
  "/foley/nocturne-reject.wav?v=e7dfd829fa",
  "/foley/nocturne-sheet.wav?v=e7dfd829fa",
  "/foley/nocturne-slam.wav?v=e7dfd829fa",
  "/foley/nocturne-thud.wav?v=e7dfd829fa",
  "/foley/nocturne-tick.wav?v=e7dfd829fa",
  "/foley/nocturne-undo.wav?v=e7dfd829fa",
  "/foley/pearl-clear.wav?v=e7dfd829fa",
  "/foley/pearl-hold-loop.wav?v=e7dfd829fa",
  "/foley/pearl-reject.wav?v=e7dfd829fa",
  "/foley/pearl-sheet.wav?v=e7dfd829fa",
  "/foley/pearl-slam.wav?v=e7dfd829fa",
  "/foley/pearl-thud.wav?v=e7dfd829fa",
  "/foley/pearl-tick.wav?v=e7dfd829fa",
  "/foley/pearl-undo.wav?v=e7dfd829fa",
  "/foley/phase-clear.wav?v=e7dfd829fa",
  "/foley/phase-hold-loop.wav?v=e7dfd829fa",
  "/foley/phase-reject.wav?v=e7dfd829fa",
  "/foley/phase-sheet.wav?v=e7dfd829fa",
  "/foley/phase-slam.wav?v=e7dfd829fa",
  "/foley/phase-thud.wav?v=e7dfd829fa",
  "/foley/phase-tick.wav?v=e7dfd829fa",
  "/foley/phase-undo.wav?v=e7dfd829fa",
  "/foley/pixel-clear.wav?v=e7dfd829fa",
  "/foley/pixel-hold-loop.wav?v=e7dfd829fa",
  "/foley/pixel-reject.wav?v=e7dfd829fa",
  "/foley/pixel-sheet.wav?v=e7dfd829fa",
  "/foley/pixel-slam.wav?v=e7dfd829fa",
  "/foley/pixel-thud.wav?v=e7dfd829fa",
  "/foley/pixel-tick.wav?v=e7dfd829fa",
  "/foley/pixel-undo.wav?v=e7dfd829fa",
  "/foley/relay-clear.wav?v=e7dfd829fa",
  "/foley/relay-hold-loop.wav?v=e7dfd829fa",
  "/foley/relay-reject.wav?v=e7dfd829fa",
  "/foley/relay-sheet.wav?v=e7dfd829fa",
  "/foley/relay-slam.wav?v=e7dfd829fa",
  "/foley/relay-thud.wav?v=e7dfd829fa",
  "/foley/relay-tick.wav?v=e7dfd829fa",
  "/foley/relay-undo.wav?v=e7dfd829fa",
  "/foley/snap-clear.wav?v=e7dfd829fa",
  "/foley/snap-hold-loop.wav?v=e7dfd829fa",
  "/foley/snap-reject.wav?v=e7dfd829fa",
  "/foley/snap-sheet.wav?v=e7dfd829fa",
  "/foley/snap-slam.wav?v=e7dfd829fa",
  "/foley/snap-thud.wav?v=e7dfd829fa",
  "/foley/snap-tick.wav?v=e7dfd829fa",
  "/foley/snap-undo.wav?v=e7dfd829fa",
  "/foley/touch-clear.wav?v=e7dfd829fa",
  "/foley/touch-hold-loop.wav?v=e7dfd829fa",
  "/foley/touch-reject.wav?v=e7dfd829fa",
  "/foley/touch-sheet.wav?v=e7dfd829fa",
  "/foley/touch-slam.wav?v=e7dfd829fa",
  "/foley/touch-thud.wav?v=e7dfd829fa",
  "/foley/touch-tick.wav?v=e7dfd829fa",
  "/foley/touch-undo.wav?v=e7dfd829fa",
  "/foley/velvet-clear.wav?v=e7dfd829fa",
  "/foley/velvet-hold-loop.wav?v=e7dfd829fa",
  "/foley/velvet-reject.wav?v=e7dfd829fa",
  "/foley/velvet-sheet.wav?v=e7dfd829fa",
  "/foley/velvet-slam.wav?v=e7dfd829fa",
  "/foley/velvet-thud.wav?v=e7dfd829fa",
  "/foley/velvet-tick.wav?v=e7dfd829fa",
  "/foley/velvet-undo.wav?v=e7dfd829fa",
  "/voice/mc-approved-alt.wav?v=e7dfd829fa",
  "/voice/mc-approved-en.wav?v=e7dfd829fa",
  "/voice/mc-approved.wav?v=e7dfd829fa",
  "/voice/mc-ask.wav?v=e7dfd829fa",
  "/voice/mc-back.wav?v=e7dfd829fa",
  "/voice/mc-cancelled.wav?v=e7dfd829fa",
  "/voice/mc-card.wav?v=e7dfd829fa",
  "/voice/mc-check.wav?v=e7dfd829fa",
  "/voice/mc-checking.wav?v=e7dfd829fa",
  "/voice/mc-delivered.wav?v=e7dfd829fa",
  "/voice/mc-double.wav?v=e7dfd829fa",
  "/voice/mc-got-it.wav?v=e7dfd829fa",
  "/voice/mc-next.wav?v=e7dfd829fa",
  "/voice/mc-note.wav?v=e7dfd829fa",
  "/voice/mc-pyun.wav?v=e7dfd829fa",
  "/voice/mc-quick.wav?v=e7dfd829fa",
  "/voice/mc-received.wav?v=e7dfd829fa",
  "/voice/mc-restored.wav?v=e7dfd829fa",
  "/voice/mc-send-it.wav?v=e7dfd829fa",
  "/voice/mc-sending-alt.wav?v=e7dfd829fa",
  "/voice/mc-sending.wav?v=e7dfd829fa",
  "/voice/mc-sent-en.wav?v=e7dfd829fa",
  "/voice/mc-sent.wav?v=e7dfd829fa",
  "/voice/mc-shupa.wav?v=e7dfd829fa",
  "/voice/mc-shushu.wav?v=e7dfd829fa",
  "/voice/mc-tell.wav?v=e7dfd829fa",
  "/voice/mc-twirl.wav?v=e7dfd829fa",
  "/voice/mc-undo-en.wav?v=e7dfd829fa",
  "/voice/mc-undo.wav?v=e7dfd829fa",
  "/voice/se-brass.wav?v=e7dfd829fa",
  "/voice/se-coins.wav?v=e7dfd829fa",
  "/voice/se-doubletake.wav?v=e7dfd829fa",
  "/voice/se-drip.wav?v=e7dfd829fa",
  "/voice/se-fly.wav?v=e7dfd829fa",
  "/voice/se-launch.wav?v=e7dfd829fa",
  "/voice/se-mail.wav?v=e7dfd829fa",
  "/voice/se-pencil.wav?v=e7dfd829fa",
  "/voice/se-pips.wav?v=e7dfd829fa",
  "/voice/se-pizz.wav?v=e7dfd829fa",
  "/voice/se-receipt.wav?v=e7dfd829fa",
  "/voice/se-register.wav?v=e7dfd829fa",
  "/voice/se-rewind.wav?v=e7dfd829fa",
  "/voice/se-roll.wav?v=e7dfd829fa",
  "/voice/se-scratch.wav?v=e7dfd829fa",
  "/voice/se-sling.wav?v=e7dfd829fa",
  "/voice/se-spring.wav?v=e7dfd829fa",
  "/voice/se-stamp.wav?v=e7dfd829fa",
  "/voice/se-type.wav?v=e7dfd829fa"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=e7dfd829fa"')) throw Error("Version mismatch");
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
