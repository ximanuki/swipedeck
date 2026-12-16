// SWIPEDECK service worker (asset version bcde997751).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-bcde997751";
const SHELL = [
  "/favicon.svg?v=bcde997751",
  "/skin-init.js?v=bcde997751",
  "/styles.css?v=bcde997751",
  "/dist/app.js?v=bcde997751",
  "/manifest.webmanifest?v=bcde997751",
  "/icons/icon-192.png?v=bcde997751",
  "/icons/icon-512.png?v=bcde997751",
  "/icons/icon-maskable-192.png?v=bcde997751",
  "/icons/icon-maskable-512.png?v=bcde997751",
  "/sfx/tick.mp3?v=bcde997751",
  "/sfx/slam.mp3?v=bcde997751",
  "/sfx/reject.mp3?v=bcde997751",
  "/sfx/thud.mp3?v=bcde997751",
  "/sfx/undo.mp3?v=bcde997751",
  "/sfx/clear.mp3?v=bcde997751",
  "/sfx/hold-loop.mp3?v=bcde997751",
  "/sfx/sheet.mp3?v=bcde997751",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=bcde997751",
  "/foley/chord-hold-loop.wav?v=bcde997751",
  "/foley/chord-reject.wav?v=bcde997751",
  "/foley/chord-sheet.wav?v=bcde997751",
  "/foley/chord-slam.wav?v=bcde997751",
  "/foley/chord-thud.wav?v=bcde997751",
  "/foley/chord-tick.wav?v=bcde997751",
  "/foley/chord-undo.wav?v=bcde997751",
  "/foley/keys-clear.wav?v=bcde997751",
  "/foley/keys-hold-loop.wav?v=bcde997751",
  "/foley/keys-reject.wav?v=bcde997751",
  "/foley/keys-sheet.wav?v=bcde997751",
  "/foley/keys-slam.wav?v=bcde997751",
  "/foley/keys-thud.wav?v=bcde997751",
  "/foley/keys-tick.wav?v=bcde997751",
  "/foley/keys-undo.wav?v=bcde997751",
  "/foley/nocturne-clear.wav?v=bcde997751",
  "/foley/nocturne-hold-loop.wav?v=bcde997751",
  "/foley/nocturne-reject.wav?v=bcde997751",
  "/foley/nocturne-sheet.wav?v=bcde997751",
  "/foley/nocturne-slam.wav?v=bcde997751",
  "/foley/nocturne-thud.wav?v=bcde997751",
  "/foley/nocturne-tick.wav?v=bcde997751",
  "/foley/nocturne-undo.wav?v=bcde997751",
  "/foley/pearl-clear.wav?v=bcde997751",
  "/foley/pearl-hold-loop.wav?v=bcde997751",
  "/foley/pearl-reject.wav?v=bcde997751",
  "/foley/pearl-sheet.wav?v=bcde997751",
  "/foley/pearl-slam.wav?v=bcde997751",
  "/foley/pearl-thud.wav?v=bcde997751",
  "/foley/pearl-tick.wav?v=bcde997751",
  "/foley/pearl-undo.wav?v=bcde997751",
  "/foley/phase-clear.wav?v=bcde997751",
  "/foley/phase-hold-loop.wav?v=bcde997751",
  "/foley/phase-reject.wav?v=bcde997751",
  "/foley/phase-sheet.wav?v=bcde997751",
  "/foley/phase-slam.wav?v=bcde997751",
  "/foley/phase-thud.wav?v=bcde997751",
  "/foley/phase-tick.wav?v=bcde997751",
  "/foley/phase-undo.wav?v=bcde997751",
  "/foley/pixel-clear.wav?v=bcde997751",
  "/foley/pixel-hold-loop.wav?v=bcde997751",
  "/foley/pixel-reject.wav?v=bcde997751",
  "/foley/pixel-sheet.wav?v=bcde997751",
  "/foley/pixel-slam.wav?v=bcde997751",
  "/foley/pixel-thud.wav?v=bcde997751",
  "/foley/pixel-tick.wav?v=bcde997751",
  "/foley/pixel-undo.wav?v=bcde997751",
  "/foley/relay-clear.wav?v=bcde997751",
  "/foley/relay-hold-loop.wav?v=bcde997751",
  "/foley/relay-reject.wav?v=bcde997751",
  "/foley/relay-sheet.wav?v=bcde997751",
  "/foley/relay-slam.wav?v=bcde997751",
  "/foley/relay-thud.wav?v=bcde997751",
  "/foley/relay-tick.wav?v=bcde997751",
  "/foley/relay-undo.wav?v=bcde997751",
  "/foley/snap-clear.wav?v=bcde997751",
  "/foley/snap-hold-loop.wav?v=bcde997751",
  "/foley/snap-reject.wav?v=bcde997751",
  "/foley/snap-sheet.wav?v=bcde997751",
  "/foley/snap-slam.wav?v=bcde997751",
  "/foley/snap-thud.wav?v=bcde997751",
  "/foley/snap-tick.wav?v=bcde997751",
  "/foley/snap-undo.wav?v=bcde997751",
  "/foley/touch-clear.wav?v=bcde997751",
  "/foley/touch-hold-loop.wav?v=bcde997751",
  "/foley/touch-reject.wav?v=bcde997751",
  "/foley/touch-sheet.wav?v=bcde997751",
  "/foley/touch-slam.wav?v=bcde997751",
  "/foley/touch-thud.wav?v=bcde997751",
  "/foley/touch-tick.wav?v=bcde997751",
  "/foley/touch-undo.wav?v=bcde997751",
  "/foley/velvet-clear.wav?v=bcde997751",
  "/foley/velvet-hold-loop.wav?v=bcde997751",
  "/foley/velvet-reject.wav?v=bcde997751",
  "/foley/velvet-sheet.wav?v=bcde997751",
  "/foley/velvet-slam.wav?v=bcde997751",
  "/foley/velvet-thud.wav?v=bcde997751",
  "/foley/velvet-tick.wav?v=bcde997751",
  "/foley/velvet-undo.wav?v=bcde997751",
  "/voice/mc-approved-alt.wav?v=bcde997751",
  "/voice/mc-approved-en.wav?v=bcde997751",
  "/voice/mc-approved.wav?v=bcde997751",
  "/voice/mc-ask.wav?v=bcde997751",
  "/voice/mc-back.wav?v=bcde997751",
  "/voice/mc-cancelled.wav?v=bcde997751",
  "/voice/mc-card.wav?v=bcde997751",
  "/voice/mc-check.wav?v=bcde997751",
  "/voice/mc-checking.wav?v=bcde997751",
  "/voice/mc-delivered.wav?v=bcde997751",
  "/voice/mc-double.wav?v=bcde997751",
  "/voice/mc-got-it.wav?v=bcde997751",
  "/voice/mc-next.wav?v=bcde997751",
  "/voice/mc-note.wav?v=bcde997751",
  "/voice/mc-pyun.wav?v=bcde997751",
  "/voice/mc-quick.wav?v=bcde997751",
  "/voice/mc-received.wav?v=bcde997751",
  "/voice/mc-restored.wav?v=bcde997751",
  "/voice/mc-send-it.wav?v=bcde997751",
  "/voice/mc-sending-alt.wav?v=bcde997751",
  "/voice/mc-sending.wav?v=bcde997751",
  "/voice/mc-sent-en.wav?v=bcde997751",
  "/voice/mc-sent.wav?v=bcde997751",
  "/voice/mc-shupa.wav?v=bcde997751",
  "/voice/mc-shushu.wav?v=bcde997751",
  "/voice/mc-tell.wav?v=bcde997751",
  "/voice/mc-twirl.wav?v=bcde997751",
  "/voice/mc-undo-en.wav?v=bcde997751",
  "/voice/mc-undo.wav?v=bcde997751",
  "/voice/se-brass.wav?v=bcde997751",
  "/voice/se-coins.wav?v=bcde997751",
  "/voice/se-doubletake.wav?v=bcde997751",
  "/voice/se-drip.wav?v=bcde997751",
  "/voice/se-fly.wav?v=bcde997751",
  "/voice/se-launch.wav?v=bcde997751",
  "/voice/se-mail.wav?v=bcde997751",
  "/voice/se-pencil.wav?v=bcde997751",
  "/voice/se-pips.wav?v=bcde997751",
  "/voice/se-pizz.wav?v=bcde997751",
  "/voice/se-receipt.wav?v=bcde997751",
  "/voice/se-register.wav?v=bcde997751",
  "/voice/se-rewind.wav?v=bcde997751",
  "/voice/se-roll.wav?v=bcde997751",
  "/voice/se-scratch.wav?v=bcde997751",
  "/voice/se-sling.wav?v=bcde997751",
  "/voice/se-spring.wav?v=bcde997751",
  "/voice/se-stamp.wav?v=bcde997751",
  "/voice/se-type.wav?v=bcde997751"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=bcde997751"')) throw Error("Version mismatch");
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
