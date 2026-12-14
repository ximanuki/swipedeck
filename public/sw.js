// SWIPEDECK service worker (asset version 03e5a22cfb).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-03e5a22cfb";
const SHELL = [
  "/favicon.svg?v=03e5a22cfb",
  "/skin-init.js?v=03e5a22cfb",
  "/styles.css?v=03e5a22cfb",
  "/dist/app.js?v=03e5a22cfb",
  "/manifest.webmanifest?v=03e5a22cfb",
  "/icons/icon-192.png?v=03e5a22cfb",
  "/icons/icon-512.png?v=03e5a22cfb",
  "/icons/icon-maskable-192.png?v=03e5a22cfb",
  "/icons/icon-maskable-512.png?v=03e5a22cfb",
  "/sfx/tick.mp3?v=03e5a22cfb",
  "/sfx/slam.mp3?v=03e5a22cfb",
  "/sfx/reject.mp3?v=03e5a22cfb",
  "/sfx/thud.mp3?v=03e5a22cfb",
  "/sfx/undo.mp3?v=03e5a22cfb",
  "/sfx/clear.mp3?v=03e5a22cfb",
  "/sfx/hold-loop.mp3?v=03e5a22cfb",
  "/sfx/sheet.mp3?v=03e5a22cfb",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=03e5a22cfb",
  "/foley/chord-hold-loop.wav?v=03e5a22cfb",
  "/foley/chord-reject.wav?v=03e5a22cfb",
  "/foley/chord-sheet.wav?v=03e5a22cfb",
  "/foley/chord-slam.wav?v=03e5a22cfb",
  "/foley/chord-thud.wav?v=03e5a22cfb",
  "/foley/chord-tick.wav?v=03e5a22cfb",
  "/foley/chord-undo.wav?v=03e5a22cfb",
  "/foley/keys-clear.wav?v=03e5a22cfb",
  "/foley/keys-hold-loop.wav?v=03e5a22cfb",
  "/foley/keys-reject.wav?v=03e5a22cfb",
  "/foley/keys-sheet.wav?v=03e5a22cfb",
  "/foley/keys-slam.wav?v=03e5a22cfb",
  "/foley/keys-thud.wav?v=03e5a22cfb",
  "/foley/keys-tick.wav?v=03e5a22cfb",
  "/foley/keys-undo.wav?v=03e5a22cfb",
  "/foley/nocturne-clear.wav?v=03e5a22cfb",
  "/foley/nocturne-hold-loop.wav?v=03e5a22cfb",
  "/foley/nocturne-reject.wav?v=03e5a22cfb",
  "/foley/nocturne-sheet.wav?v=03e5a22cfb",
  "/foley/nocturne-slam.wav?v=03e5a22cfb",
  "/foley/nocturne-thud.wav?v=03e5a22cfb",
  "/foley/nocturne-tick.wav?v=03e5a22cfb",
  "/foley/nocturne-undo.wav?v=03e5a22cfb",
  "/foley/pearl-clear.wav?v=03e5a22cfb",
  "/foley/pearl-hold-loop.wav?v=03e5a22cfb",
  "/foley/pearl-reject.wav?v=03e5a22cfb",
  "/foley/pearl-sheet.wav?v=03e5a22cfb",
  "/foley/pearl-slam.wav?v=03e5a22cfb",
  "/foley/pearl-thud.wav?v=03e5a22cfb",
  "/foley/pearl-tick.wav?v=03e5a22cfb",
  "/foley/pearl-undo.wav?v=03e5a22cfb",
  "/foley/phase-clear.wav?v=03e5a22cfb",
  "/foley/phase-hold-loop.wav?v=03e5a22cfb",
  "/foley/phase-reject.wav?v=03e5a22cfb",
  "/foley/phase-sheet.wav?v=03e5a22cfb",
  "/foley/phase-slam.wav?v=03e5a22cfb",
  "/foley/phase-thud.wav?v=03e5a22cfb",
  "/foley/phase-tick.wav?v=03e5a22cfb",
  "/foley/phase-undo.wav?v=03e5a22cfb",
  "/foley/pixel-clear.wav?v=03e5a22cfb",
  "/foley/pixel-hold-loop.wav?v=03e5a22cfb",
  "/foley/pixel-reject.wav?v=03e5a22cfb",
  "/foley/pixel-sheet.wav?v=03e5a22cfb",
  "/foley/pixel-slam.wav?v=03e5a22cfb",
  "/foley/pixel-thud.wav?v=03e5a22cfb",
  "/foley/pixel-tick.wav?v=03e5a22cfb",
  "/foley/pixel-undo.wav?v=03e5a22cfb",
  "/foley/relay-clear.wav?v=03e5a22cfb",
  "/foley/relay-hold-loop.wav?v=03e5a22cfb",
  "/foley/relay-reject.wav?v=03e5a22cfb",
  "/foley/relay-sheet.wav?v=03e5a22cfb",
  "/foley/relay-slam.wav?v=03e5a22cfb",
  "/foley/relay-thud.wav?v=03e5a22cfb",
  "/foley/relay-tick.wav?v=03e5a22cfb",
  "/foley/relay-undo.wav?v=03e5a22cfb",
  "/foley/snap-clear.wav?v=03e5a22cfb",
  "/foley/snap-hold-loop.wav?v=03e5a22cfb",
  "/foley/snap-reject.wav?v=03e5a22cfb",
  "/foley/snap-sheet.wav?v=03e5a22cfb",
  "/foley/snap-slam.wav?v=03e5a22cfb",
  "/foley/snap-thud.wav?v=03e5a22cfb",
  "/foley/snap-tick.wav?v=03e5a22cfb",
  "/foley/snap-undo.wav?v=03e5a22cfb",
  "/foley/touch-clear.wav?v=03e5a22cfb",
  "/foley/touch-hold-loop.wav?v=03e5a22cfb",
  "/foley/touch-reject.wav?v=03e5a22cfb",
  "/foley/touch-sheet.wav?v=03e5a22cfb",
  "/foley/touch-slam.wav?v=03e5a22cfb",
  "/foley/touch-thud.wav?v=03e5a22cfb",
  "/foley/touch-tick.wav?v=03e5a22cfb",
  "/foley/touch-undo.wav?v=03e5a22cfb",
  "/foley/velvet-clear.wav?v=03e5a22cfb",
  "/foley/velvet-hold-loop.wav?v=03e5a22cfb",
  "/foley/velvet-reject.wav?v=03e5a22cfb",
  "/foley/velvet-sheet.wav?v=03e5a22cfb",
  "/foley/velvet-slam.wav?v=03e5a22cfb",
  "/foley/velvet-thud.wav?v=03e5a22cfb",
  "/foley/velvet-tick.wav?v=03e5a22cfb",
  "/foley/velvet-undo.wav?v=03e5a22cfb",
  "/voice/mc-approved-alt.wav?v=03e5a22cfb",
  "/voice/mc-approved-en.wav?v=03e5a22cfb",
  "/voice/mc-approved.wav?v=03e5a22cfb",
  "/voice/mc-ask.wav?v=03e5a22cfb",
  "/voice/mc-back.wav?v=03e5a22cfb",
  "/voice/mc-cancelled.wav?v=03e5a22cfb",
  "/voice/mc-card.wav?v=03e5a22cfb",
  "/voice/mc-check.wav?v=03e5a22cfb",
  "/voice/mc-checking.wav?v=03e5a22cfb",
  "/voice/mc-delivered.wav?v=03e5a22cfb",
  "/voice/mc-double.wav?v=03e5a22cfb",
  "/voice/mc-got-it.wav?v=03e5a22cfb",
  "/voice/mc-next.wav?v=03e5a22cfb",
  "/voice/mc-note.wav?v=03e5a22cfb",
  "/voice/mc-pyun.wav?v=03e5a22cfb",
  "/voice/mc-quick.wav?v=03e5a22cfb",
  "/voice/mc-received.wav?v=03e5a22cfb",
  "/voice/mc-restored.wav?v=03e5a22cfb",
  "/voice/mc-send-it.wav?v=03e5a22cfb",
  "/voice/mc-sending-alt.wav?v=03e5a22cfb",
  "/voice/mc-sending.wav?v=03e5a22cfb",
  "/voice/mc-sent-en.wav?v=03e5a22cfb",
  "/voice/mc-sent.wav?v=03e5a22cfb",
  "/voice/mc-shupa.wav?v=03e5a22cfb",
  "/voice/mc-shushu.wav?v=03e5a22cfb",
  "/voice/mc-tell.wav?v=03e5a22cfb",
  "/voice/mc-twirl.wav?v=03e5a22cfb",
  "/voice/mc-undo-en.wav?v=03e5a22cfb",
  "/voice/mc-undo.wav?v=03e5a22cfb",
  "/voice/se-brass.wav?v=03e5a22cfb",
  "/voice/se-coins.wav?v=03e5a22cfb",
  "/voice/se-doubletake.wav?v=03e5a22cfb",
  "/voice/se-drip.wav?v=03e5a22cfb",
  "/voice/se-fly.wav?v=03e5a22cfb",
  "/voice/se-launch.wav?v=03e5a22cfb",
  "/voice/se-mail.wav?v=03e5a22cfb",
  "/voice/se-pencil.wav?v=03e5a22cfb",
  "/voice/se-pips.wav?v=03e5a22cfb",
  "/voice/se-pizz.wav?v=03e5a22cfb",
  "/voice/se-receipt.wav?v=03e5a22cfb",
  "/voice/se-register.wav?v=03e5a22cfb",
  "/voice/se-rewind.wav?v=03e5a22cfb",
  "/voice/se-roll.wav?v=03e5a22cfb",
  "/voice/se-scratch.wav?v=03e5a22cfb",
  "/voice/se-sling.wav?v=03e5a22cfb",
  "/voice/se-spring.wav?v=03e5a22cfb",
  "/voice/se-stamp.wav?v=03e5a22cfb",
  "/voice/se-type.wav?v=03e5a22cfb"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=03e5a22cfb"')) throw Error("Version mismatch");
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
