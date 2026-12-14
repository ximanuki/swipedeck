// SWIPEDECK service worker (asset version 503cd08995).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-503cd08995";
const SHELL = [
  "/favicon.svg?v=503cd08995",
  "/skin-init.js?v=503cd08995",
  "/styles.css?v=503cd08995",
  "/dist/app.js?v=503cd08995",
  "/manifest.webmanifest?v=503cd08995",
  "/icons/icon-192.png?v=503cd08995",
  "/icons/icon-512.png?v=503cd08995",
  "/icons/icon-maskable-192.png?v=503cd08995",
  "/icons/icon-maskable-512.png?v=503cd08995",
  "/sfx/tick.mp3?v=503cd08995",
  "/sfx/slam.mp3?v=503cd08995",
  "/sfx/reject.mp3?v=503cd08995",
  "/sfx/thud.mp3?v=503cd08995",
  "/sfx/undo.mp3?v=503cd08995",
  "/sfx/clear.mp3?v=503cd08995",
  "/sfx/hold-loop.mp3?v=503cd08995",
  "/sfx/sheet.mp3?v=503cd08995",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=503cd08995",
  "/foley/chord-hold-loop.wav?v=503cd08995",
  "/foley/chord-reject.wav?v=503cd08995",
  "/foley/chord-sheet.wav?v=503cd08995",
  "/foley/chord-slam.wav?v=503cd08995",
  "/foley/chord-thud.wav?v=503cd08995",
  "/foley/chord-tick.wav?v=503cd08995",
  "/foley/chord-undo.wav?v=503cd08995",
  "/foley/keys-clear.wav?v=503cd08995",
  "/foley/keys-hold-loop.wav?v=503cd08995",
  "/foley/keys-reject.wav?v=503cd08995",
  "/foley/keys-sheet.wav?v=503cd08995",
  "/foley/keys-slam.wav?v=503cd08995",
  "/foley/keys-thud.wav?v=503cd08995",
  "/foley/keys-tick.wav?v=503cd08995",
  "/foley/keys-undo.wav?v=503cd08995",
  "/foley/nocturne-clear.wav?v=503cd08995",
  "/foley/nocturne-hold-loop.wav?v=503cd08995",
  "/foley/nocturne-reject.wav?v=503cd08995",
  "/foley/nocturne-sheet.wav?v=503cd08995",
  "/foley/nocturne-slam.wav?v=503cd08995",
  "/foley/nocturne-thud.wav?v=503cd08995",
  "/foley/nocturne-tick.wav?v=503cd08995",
  "/foley/nocturne-undo.wav?v=503cd08995",
  "/foley/pearl-clear.wav?v=503cd08995",
  "/foley/pearl-hold-loop.wav?v=503cd08995",
  "/foley/pearl-reject.wav?v=503cd08995",
  "/foley/pearl-sheet.wav?v=503cd08995",
  "/foley/pearl-slam.wav?v=503cd08995",
  "/foley/pearl-thud.wav?v=503cd08995",
  "/foley/pearl-tick.wav?v=503cd08995",
  "/foley/pearl-undo.wav?v=503cd08995",
  "/foley/phase-clear.wav?v=503cd08995",
  "/foley/phase-hold-loop.wav?v=503cd08995",
  "/foley/phase-reject.wav?v=503cd08995",
  "/foley/phase-sheet.wav?v=503cd08995",
  "/foley/phase-slam.wav?v=503cd08995",
  "/foley/phase-thud.wav?v=503cd08995",
  "/foley/phase-tick.wav?v=503cd08995",
  "/foley/phase-undo.wav?v=503cd08995",
  "/foley/pixel-clear.wav?v=503cd08995",
  "/foley/pixel-hold-loop.wav?v=503cd08995",
  "/foley/pixel-reject.wav?v=503cd08995",
  "/foley/pixel-sheet.wav?v=503cd08995",
  "/foley/pixel-slam.wav?v=503cd08995",
  "/foley/pixel-thud.wav?v=503cd08995",
  "/foley/pixel-tick.wav?v=503cd08995",
  "/foley/pixel-undo.wav?v=503cd08995",
  "/foley/relay-clear.wav?v=503cd08995",
  "/foley/relay-hold-loop.wav?v=503cd08995",
  "/foley/relay-reject.wav?v=503cd08995",
  "/foley/relay-sheet.wav?v=503cd08995",
  "/foley/relay-slam.wav?v=503cd08995",
  "/foley/relay-thud.wav?v=503cd08995",
  "/foley/relay-tick.wav?v=503cd08995",
  "/foley/relay-undo.wav?v=503cd08995",
  "/foley/snap-clear.wav?v=503cd08995",
  "/foley/snap-hold-loop.wav?v=503cd08995",
  "/foley/snap-reject.wav?v=503cd08995",
  "/foley/snap-sheet.wav?v=503cd08995",
  "/foley/snap-slam.wav?v=503cd08995",
  "/foley/snap-thud.wav?v=503cd08995",
  "/foley/snap-tick.wav?v=503cd08995",
  "/foley/snap-undo.wav?v=503cd08995",
  "/foley/touch-clear.wav?v=503cd08995",
  "/foley/touch-hold-loop.wav?v=503cd08995",
  "/foley/touch-reject.wav?v=503cd08995",
  "/foley/touch-sheet.wav?v=503cd08995",
  "/foley/touch-slam.wav?v=503cd08995",
  "/foley/touch-thud.wav?v=503cd08995",
  "/foley/touch-tick.wav?v=503cd08995",
  "/foley/touch-undo.wav?v=503cd08995",
  "/foley/velvet-clear.wav?v=503cd08995",
  "/foley/velvet-hold-loop.wav?v=503cd08995",
  "/foley/velvet-reject.wav?v=503cd08995",
  "/foley/velvet-sheet.wav?v=503cd08995",
  "/foley/velvet-slam.wav?v=503cd08995",
  "/foley/velvet-thud.wav?v=503cd08995",
  "/foley/velvet-tick.wav?v=503cd08995",
  "/foley/velvet-undo.wav?v=503cd08995",
  "/voice/mc-approved-alt.wav?v=503cd08995",
  "/voice/mc-approved-en.wav?v=503cd08995",
  "/voice/mc-approved.wav?v=503cd08995",
  "/voice/mc-ask.wav?v=503cd08995",
  "/voice/mc-back.wav?v=503cd08995",
  "/voice/mc-cancelled.wav?v=503cd08995",
  "/voice/mc-card.wav?v=503cd08995",
  "/voice/mc-check.wav?v=503cd08995",
  "/voice/mc-checking.wav?v=503cd08995",
  "/voice/mc-delivered.wav?v=503cd08995",
  "/voice/mc-double.wav?v=503cd08995",
  "/voice/mc-got-it.wav?v=503cd08995",
  "/voice/mc-next.wav?v=503cd08995",
  "/voice/mc-note.wav?v=503cd08995",
  "/voice/mc-pyun.wav?v=503cd08995",
  "/voice/mc-quick.wav?v=503cd08995",
  "/voice/mc-received.wav?v=503cd08995",
  "/voice/mc-restored.wav?v=503cd08995",
  "/voice/mc-send-it.wav?v=503cd08995",
  "/voice/mc-sending-alt.wav?v=503cd08995",
  "/voice/mc-sending.wav?v=503cd08995",
  "/voice/mc-sent-en.wav?v=503cd08995",
  "/voice/mc-sent.wav?v=503cd08995",
  "/voice/mc-shupa.wav?v=503cd08995",
  "/voice/mc-shushu.wav?v=503cd08995",
  "/voice/mc-tell.wav?v=503cd08995",
  "/voice/mc-twirl.wav?v=503cd08995",
  "/voice/mc-undo-en.wav?v=503cd08995",
  "/voice/mc-undo.wav?v=503cd08995",
  "/voice/se-brass.wav?v=503cd08995",
  "/voice/se-coins.wav?v=503cd08995",
  "/voice/se-doubletake.wav?v=503cd08995",
  "/voice/se-drip.wav?v=503cd08995",
  "/voice/se-fly.wav?v=503cd08995",
  "/voice/se-launch.wav?v=503cd08995",
  "/voice/se-mail.wav?v=503cd08995",
  "/voice/se-pencil.wav?v=503cd08995",
  "/voice/se-pips.wav?v=503cd08995",
  "/voice/se-pizz.wav?v=503cd08995",
  "/voice/se-receipt.wav?v=503cd08995",
  "/voice/se-register.wav?v=503cd08995",
  "/voice/se-rewind.wav?v=503cd08995",
  "/voice/se-roll.wav?v=503cd08995",
  "/voice/se-scratch.wav?v=503cd08995",
  "/voice/se-sling.wav?v=503cd08995",
  "/voice/se-spring.wav?v=503cd08995",
  "/voice/se-stamp.wav?v=503cd08995",
  "/voice/se-type.wav?v=503cd08995"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=503cd08995"')) throw Error("Version mismatch");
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
