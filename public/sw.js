// SWIPEDECK service worker (asset version eb7b03bdfb).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-eb7b03bdfb";
const SHELL = [
  "/favicon.svg?v=eb7b03bdfb",
  "/skin-init.js?v=eb7b03bdfb",
  "/styles.css?v=eb7b03bdfb",
  "/dist/app.js?v=eb7b03bdfb",
  "/manifest.webmanifest?v=eb7b03bdfb",
  "/icons/icon-192.png?v=eb7b03bdfb",
  "/icons/icon-512.png?v=eb7b03bdfb",
  "/icons/icon-maskable-192.png?v=eb7b03bdfb",
  "/icons/icon-maskable-512.png?v=eb7b03bdfb",
  "/sfx/tick.mp3?v=eb7b03bdfb",
  "/sfx/slam.mp3?v=eb7b03bdfb",
  "/sfx/reject.mp3?v=eb7b03bdfb",
  "/sfx/thud.mp3?v=eb7b03bdfb",
  "/sfx/undo.mp3?v=eb7b03bdfb",
  "/sfx/clear.mp3?v=eb7b03bdfb",
  "/sfx/hold-loop.mp3?v=eb7b03bdfb",
  "/sfx/sheet.mp3?v=eb7b03bdfb",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=eb7b03bdfb",
  "/foley/chord-hold-loop.wav?v=eb7b03bdfb",
  "/foley/chord-reject.wav?v=eb7b03bdfb",
  "/foley/chord-sheet.wav?v=eb7b03bdfb",
  "/foley/chord-slam.wav?v=eb7b03bdfb",
  "/foley/chord-thud.wav?v=eb7b03bdfb",
  "/foley/chord-tick.wav?v=eb7b03bdfb",
  "/foley/chord-undo.wav?v=eb7b03bdfb",
  "/foley/keys-clear.wav?v=eb7b03bdfb",
  "/foley/keys-hold-loop.wav?v=eb7b03bdfb",
  "/foley/keys-reject.wav?v=eb7b03bdfb",
  "/foley/keys-sheet.wav?v=eb7b03bdfb",
  "/foley/keys-slam.wav?v=eb7b03bdfb",
  "/foley/keys-thud.wav?v=eb7b03bdfb",
  "/foley/keys-tick.wav?v=eb7b03bdfb",
  "/foley/keys-undo.wav?v=eb7b03bdfb",
  "/foley/nocturne-clear.wav?v=eb7b03bdfb",
  "/foley/nocturne-hold-loop.wav?v=eb7b03bdfb",
  "/foley/nocturne-reject.wav?v=eb7b03bdfb",
  "/foley/nocturne-sheet.wav?v=eb7b03bdfb",
  "/foley/nocturne-slam.wav?v=eb7b03bdfb",
  "/foley/nocturne-thud.wav?v=eb7b03bdfb",
  "/foley/nocturne-tick.wav?v=eb7b03bdfb",
  "/foley/nocturne-undo.wav?v=eb7b03bdfb",
  "/foley/pearl-clear.wav?v=eb7b03bdfb",
  "/foley/pearl-hold-loop.wav?v=eb7b03bdfb",
  "/foley/pearl-reject.wav?v=eb7b03bdfb",
  "/foley/pearl-sheet.wav?v=eb7b03bdfb",
  "/foley/pearl-slam.wav?v=eb7b03bdfb",
  "/foley/pearl-thud.wav?v=eb7b03bdfb",
  "/foley/pearl-tick.wav?v=eb7b03bdfb",
  "/foley/pearl-undo.wav?v=eb7b03bdfb",
  "/foley/phase-clear.wav?v=eb7b03bdfb",
  "/foley/phase-hold-loop.wav?v=eb7b03bdfb",
  "/foley/phase-reject.wav?v=eb7b03bdfb",
  "/foley/phase-sheet.wav?v=eb7b03bdfb",
  "/foley/phase-slam.wav?v=eb7b03bdfb",
  "/foley/phase-thud.wav?v=eb7b03bdfb",
  "/foley/phase-tick.wav?v=eb7b03bdfb",
  "/foley/phase-undo.wav?v=eb7b03bdfb",
  "/foley/pixel-clear.wav?v=eb7b03bdfb",
  "/foley/pixel-hold-loop.wav?v=eb7b03bdfb",
  "/foley/pixel-reject.wav?v=eb7b03bdfb",
  "/foley/pixel-sheet.wav?v=eb7b03bdfb",
  "/foley/pixel-slam.wav?v=eb7b03bdfb",
  "/foley/pixel-thud.wav?v=eb7b03bdfb",
  "/foley/pixel-tick.wav?v=eb7b03bdfb",
  "/foley/pixel-undo.wav?v=eb7b03bdfb",
  "/foley/relay-clear.wav?v=eb7b03bdfb",
  "/foley/relay-hold-loop.wav?v=eb7b03bdfb",
  "/foley/relay-reject.wav?v=eb7b03bdfb",
  "/foley/relay-sheet.wav?v=eb7b03bdfb",
  "/foley/relay-slam.wav?v=eb7b03bdfb",
  "/foley/relay-thud.wav?v=eb7b03bdfb",
  "/foley/relay-tick.wav?v=eb7b03bdfb",
  "/foley/relay-undo.wav?v=eb7b03bdfb",
  "/foley/snap-clear.wav?v=eb7b03bdfb",
  "/foley/snap-hold-loop.wav?v=eb7b03bdfb",
  "/foley/snap-reject.wav?v=eb7b03bdfb",
  "/foley/snap-sheet.wav?v=eb7b03bdfb",
  "/foley/snap-slam.wav?v=eb7b03bdfb",
  "/foley/snap-thud.wav?v=eb7b03bdfb",
  "/foley/snap-tick.wav?v=eb7b03bdfb",
  "/foley/snap-undo.wav?v=eb7b03bdfb",
  "/foley/touch-clear.wav?v=eb7b03bdfb",
  "/foley/touch-hold-loop.wav?v=eb7b03bdfb",
  "/foley/touch-reject.wav?v=eb7b03bdfb",
  "/foley/touch-sheet.wav?v=eb7b03bdfb",
  "/foley/touch-slam.wav?v=eb7b03bdfb",
  "/foley/touch-thud.wav?v=eb7b03bdfb",
  "/foley/touch-tick.wav?v=eb7b03bdfb",
  "/foley/touch-undo.wav?v=eb7b03bdfb",
  "/foley/velvet-clear.wav?v=eb7b03bdfb",
  "/foley/velvet-hold-loop.wav?v=eb7b03bdfb",
  "/foley/velvet-reject.wav?v=eb7b03bdfb",
  "/foley/velvet-sheet.wav?v=eb7b03bdfb",
  "/foley/velvet-slam.wav?v=eb7b03bdfb",
  "/foley/velvet-thud.wav?v=eb7b03bdfb",
  "/foley/velvet-tick.wav?v=eb7b03bdfb",
  "/foley/velvet-undo.wav?v=eb7b03bdfb",
  "/voice/mc-approved-alt.wav?v=eb7b03bdfb",
  "/voice/mc-approved-en.wav?v=eb7b03bdfb",
  "/voice/mc-approved.wav?v=eb7b03bdfb",
  "/voice/mc-ask.wav?v=eb7b03bdfb",
  "/voice/mc-back.wav?v=eb7b03bdfb",
  "/voice/mc-cancelled.wav?v=eb7b03bdfb",
  "/voice/mc-card.wav?v=eb7b03bdfb",
  "/voice/mc-check.wav?v=eb7b03bdfb",
  "/voice/mc-checking.wav?v=eb7b03bdfb",
  "/voice/mc-delivered.wav?v=eb7b03bdfb",
  "/voice/mc-double.wav?v=eb7b03bdfb",
  "/voice/mc-got-it.wav?v=eb7b03bdfb",
  "/voice/mc-next.wav?v=eb7b03bdfb",
  "/voice/mc-note.wav?v=eb7b03bdfb",
  "/voice/mc-pyun.wav?v=eb7b03bdfb",
  "/voice/mc-quick.wav?v=eb7b03bdfb",
  "/voice/mc-received.wav?v=eb7b03bdfb",
  "/voice/mc-restored.wav?v=eb7b03bdfb",
  "/voice/mc-send-it.wav?v=eb7b03bdfb",
  "/voice/mc-sending-alt.wav?v=eb7b03bdfb",
  "/voice/mc-sending.wav?v=eb7b03bdfb",
  "/voice/mc-sent-en.wav?v=eb7b03bdfb",
  "/voice/mc-sent.wav?v=eb7b03bdfb",
  "/voice/mc-shupa.wav?v=eb7b03bdfb",
  "/voice/mc-shushu.wav?v=eb7b03bdfb",
  "/voice/mc-tell.wav?v=eb7b03bdfb",
  "/voice/mc-twirl.wav?v=eb7b03bdfb",
  "/voice/mc-undo-en.wav?v=eb7b03bdfb",
  "/voice/mc-undo.wav?v=eb7b03bdfb",
  "/voice/se-brass.wav?v=eb7b03bdfb",
  "/voice/se-coins.wav?v=eb7b03bdfb",
  "/voice/se-doubletake.wav?v=eb7b03bdfb",
  "/voice/se-drip.wav?v=eb7b03bdfb",
  "/voice/se-fly.wav?v=eb7b03bdfb",
  "/voice/se-launch.wav?v=eb7b03bdfb",
  "/voice/se-mail.wav?v=eb7b03bdfb",
  "/voice/se-pencil.wav?v=eb7b03bdfb",
  "/voice/se-pips.wav?v=eb7b03bdfb",
  "/voice/se-pizz.wav?v=eb7b03bdfb",
  "/voice/se-receipt.wav?v=eb7b03bdfb",
  "/voice/se-register.wav?v=eb7b03bdfb",
  "/voice/se-rewind.wav?v=eb7b03bdfb",
  "/voice/se-roll.wav?v=eb7b03bdfb",
  "/voice/se-scratch.wav?v=eb7b03bdfb",
  "/voice/se-sling.wav?v=eb7b03bdfb",
  "/voice/se-spring.wav?v=eb7b03bdfb",
  "/voice/se-stamp.wav?v=eb7b03bdfb",
  "/voice/se-type.wav?v=eb7b03bdfb"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=eb7b03bdfb"')) throw Error("Version mismatch");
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
