// SWIPEDECK service worker (asset version f64a5ca733).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-f64a5ca733";
const SHELL = [
  "/favicon.svg?v=f64a5ca733",
  "/skin-init.js?v=f64a5ca733",
  "/styles.css?v=f64a5ca733",
  "/dist/app.js?v=f64a5ca733",
  "/manifest.webmanifest?v=f64a5ca733",
  "/icons/icon-192.png?v=f64a5ca733",
  "/icons/icon-512.png?v=f64a5ca733",
  "/icons/icon-maskable-192.png?v=f64a5ca733",
  "/icons/icon-maskable-512.png?v=f64a5ca733",
  "/sfx/tick.mp3?v=f64a5ca733",
  "/sfx/slam.mp3?v=f64a5ca733",
  "/sfx/reject.mp3?v=f64a5ca733",
  "/sfx/thud.mp3?v=f64a5ca733",
  "/sfx/undo.mp3?v=f64a5ca733",
  "/sfx/clear.mp3?v=f64a5ca733",
  "/sfx/hold-loop.mp3?v=f64a5ca733",
  "/sfx/sheet.mp3?v=f64a5ca733",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=f64a5ca733",
  "/foley/chord-hold-loop.wav?v=f64a5ca733",
  "/foley/chord-reject.wav?v=f64a5ca733",
  "/foley/chord-sheet.wav?v=f64a5ca733",
  "/foley/chord-slam.wav?v=f64a5ca733",
  "/foley/chord-thud.wav?v=f64a5ca733",
  "/foley/chord-tick.wav?v=f64a5ca733",
  "/foley/chord-undo.wav?v=f64a5ca733",
  "/foley/keys-clear.wav?v=f64a5ca733",
  "/foley/keys-hold-loop.wav?v=f64a5ca733",
  "/foley/keys-reject.wav?v=f64a5ca733",
  "/foley/keys-sheet.wav?v=f64a5ca733",
  "/foley/keys-slam.wav?v=f64a5ca733",
  "/foley/keys-thud.wav?v=f64a5ca733",
  "/foley/keys-tick.wav?v=f64a5ca733",
  "/foley/keys-undo.wav?v=f64a5ca733",
  "/foley/nocturne-clear.wav?v=f64a5ca733",
  "/foley/nocturne-hold-loop.wav?v=f64a5ca733",
  "/foley/nocturne-reject.wav?v=f64a5ca733",
  "/foley/nocturne-sheet.wav?v=f64a5ca733",
  "/foley/nocturne-slam.wav?v=f64a5ca733",
  "/foley/nocturne-thud.wav?v=f64a5ca733",
  "/foley/nocturne-tick.wav?v=f64a5ca733",
  "/foley/nocturne-undo.wav?v=f64a5ca733",
  "/foley/pearl-clear.wav?v=f64a5ca733",
  "/foley/pearl-hold-loop.wav?v=f64a5ca733",
  "/foley/pearl-reject.wav?v=f64a5ca733",
  "/foley/pearl-sheet.wav?v=f64a5ca733",
  "/foley/pearl-slam.wav?v=f64a5ca733",
  "/foley/pearl-thud.wav?v=f64a5ca733",
  "/foley/pearl-tick.wav?v=f64a5ca733",
  "/foley/pearl-undo.wav?v=f64a5ca733",
  "/foley/phase-clear.wav?v=f64a5ca733",
  "/foley/phase-hold-loop.wav?v=f64a5ca733",
  "/foley/phase-reject.wav?v=f64a5ca733",
  "/foley/phase-sheet.wav?v=f64a5ca733",
  "/foley/phase-slam.wav?v=f64a5ca733",
  "/foley/phase-thud.wav?v=f64a5ca733",
  "/foley/phase-tick.wav?v=f64a5ca733",
  "/foley/phase-undo.wav?v=f64a5ca733",
  "/foley/pixel-clear.wav?v=f64a5ca733",
  "/foley/pixel-hold-loop.wav?v=f64a5ca733",
  "/foley/pixel-reject.wav?v=f64a5ca733",
  "/foley/pixel-sheet.wav?v=f64a5ca733",
  "/foley/pixel-slam.wav?v=f64a5ca733",
  "/foley/pixel-thud.wav?v=f64a5ca733",
  "/foley/pixel-tick.wav?v=f64a5ca733",
  "/foley/pixel-undo.wav?v=f64a5ca733",
  "/foley/relay-clear.wav?v=f64a5ca733",
  "/foley/relay-hold-loop.wav?v=f64a5ca733",
  "/foley/relay-reject.wav?v=f64a5ca733",
  "/foley/relay-sheet.wav?v=f64a5ca733",
  "/foley/relay-slam.wav?v=f64a5ca733",
  "/foley/relay-thud.wav?v=f64a5ca733",
  "/foley/relay-tick.wav?v=f64a5ca733",
  "/foley/relay-undo.wav?v=f64a5ca733",
  "/foley/snap-clear.wav?v=f64a5ca733",
  "/foley/snap-hold-loop.wav?v=f64a5ca733",
  "/foley/snap-reject.wav?v=f64a5ca733",
  "/foley/snap-sheet.wav?v=f64a5ca733",
  "/foley/snap-slam.wav?v=f64a5ca733",
  "/foley/snap-thud.wav?v=f64a5ca733",
  "/foley/snap-tick.wav?v=f64a5ca733",
  "/foley/snap-undo.wav?v=f64a5ca733",
  "/foley/touch-clear.wav?v=f64a5ca733",
  "/foley/touch-hold-loop.wav?v=f64a5ca733",
  "/foley/touch-reject.wav?v=f64a5ca733",
  "/foley/touch-sheet.wav?v=f64a5ca733",
  "/foley/touch-slam.wav?v=f64a5ca733",
  "/foley/touch-thud.wav?v=f64a5ca733",
  "/foley/touch-tick.wav?v=f64a5ca733",
  "/foley/touch-undo.wav?v=f64a5ca733",
  "/foley/velvet-clear.wav?v=f64a5ca733",
  "/foley/velvet-hold-loop.wav?v=f64a5ca733",
  "/foley/velvet-reject.wav?v=f64a5ca733",
  "/foley/velvet-sheet.wav?v=f64a5ca733",
  "/foley/velvet-slam.wav?v=f64a5ca733",
  "/foley/velvet-thud.wav?v=f64a5ca733",
  "/foley/velvet-tick.wav?v=f64a5ca733",
  "/foley/velvet-undo.wav?v=f64a5ca733",
  "/voice/mc-approved-alt.wav?v=f64a5ca733",
  "/voice/mc-approved-en.wav?v=f64a5ca733",
  "/voice/mc-approved.wav?v=f64a5ca733",
  "/voice/mc-ask.wav?v=f64a5ca733",
  "/voice/mc-back.wav?v=f64a5ca733",
  "/voice/mc-cancelled.wav?v=f64a5ca733",
  "/voice/mc-card.wav?v=f64a5ca733",
  "/voice/mc-check.wav?v=f64a5ca733",
  "/voice/mc-checking.wav?v=f64a5ca733",
  "/voice/mc-delivered.wav?v=f64a5ca733",
  "/voice/mc-double.wav?v=f64a5ca733",
  "/voice/mc-got-it.wav?v=f64a5ca733",
  "/voice/mc-next.wav?v=f64a5ca733",
  "/voice/mc-note.wav?v=f64a5ca733",
  "/voice/mc-pyun.wav?v=f64a5ca733",
  "/voice/mc-quick.wav?v=f64a5ca733",
  "/voice/mc-received.wav?v=f64a5ca733",
  "/voice/mc-restored.wav?v=f64a5ca733",
  "/voice/mc-send-it.wav?v=f64a5ca733",
  "/voice/mc-sending-alt.wav?v=f64a5ca733",
  "/voice/mc-sending.wav?v=f64a5ca733",
  "/voice/mc-sent-en.wav?v=f64a5ca733",
  "/voice/mc-sent.wav?v=f64a5ca733",
  "/voice/mc-shupa.wav?v=f64a5ca733",
  "/voice/mc-shushu.wav?v=f64a5ca733",
  "/voice/mc-tell.wav?v=f64a5ca733",
  "/voice/mc-twirl.wav?v=f64a5ca733",
  "/voice/mc-undo-en.wav?v=f64a5ca733",
  "/voice/mc-undo.wav?v=f64a5ca733",
  "/voice/se-brass.wav?v=f64a5ca733",
  "/voice/se-coins.wav?v=f64a5ca733",
  "/voice/se-doubletake.wav?v=f64a5ca733",
  "/voice/se-drip.wav?v=f64a5ca733",
  "/voice/se-fly.wav?v=f64a5ca733",
  "/voice/se-launch.wav?v=f64a5ca733",
  "/voice/se-mail.wav?v=f64a5ca733",
  "/voice/se-pencil.wav?v=f64a5ca733",
  "/voice/se-pips.wav?v=f64a5ca733",
  "/voice/se-pizz.wav?v=f64a5ca733",
  "/voice/se-receipt.wav?v=f64a5ca733",
  "/voice/se-register.wav?v=f64a5ca733",
  "/voice/se-rewind.wav?v=f64a5ca733",
  "/voice/se-roll.wav?v=f64a5ca733",
  "/voice/se-scratch.wav?v=f64a5ca733",
  "/voice/se-sling.wav?v=f64a5ca733",
  "/voice/se-spring.wav?v=f64a5ca733",
  "/voice/se-stamp.wav?v=f64a5ca733",
  "/voice/se-type.wav?v=f64a5ca733"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=f64a5ca733"')) throw Error("Version mismatch");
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
