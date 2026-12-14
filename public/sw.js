// SWIPEDECK service worker (asset version aa4c8d4e4d).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-aa4c8d4e4d";
const SHELL = [
  "/favicon.svg?v=aa4c8d4e4d",
  "/skin-init.js?v=aa4c8d4e4d",
  "/styles.css?v=aa4c8d4e4d",
  "/dist/app.js?v=aa4c8d4e4d",
  "/manifest.webmanifest?v=aa4c8d4e4d",
  "/icons/icon-192.png?v=aa4c8d4e4d",
  "/icons/icon-512.png?v=aa4c8d4e4d",
  "/icons/icon-maskable-192.png?v=aa4c8d4e4d",
  "/icons/icon-maskable-512.png?v=aa4c8d4e4d",
  "/sfx/tick.mp3?v=aa4c8d4e4d",
  "/sfx/slam.mp3?v=aa4c8d4e4d",
  "/sfx/reject.mp3?v=aa4c8d4e4d",
  "/sfx/thud.mp3?v=aa4c8d4e4d",
  "/sfx/undo.mp3?v=aa4c8d4e4d",
  "/sfx/clear.mp3?v=aa4c8d4e4d",
  "/sfx/hold-loop.mp3?v=aa4c8d4e4d",
  "/sfx/sheet.mp3?v=aa4c8d4e4d",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=aa4c8d4e4d",
  "/foley/chord-hold-loop.wav?v=aa4c8d4e4d",
  "/foley/chord-reject.wav?v=aa4c8d4e4d",
  "/foley/chord-sheet.wav?v=aa4c8d4e4d",
  "/foley/chord-slam.wav?v=aa4c8d4e4d",
  "/foley/chord-thud.wav?v=aa4c8d4e4d",
  "/foley/chord-tick.wav?v=aa4c8d4e4d",
  "/foley/chord-undo.wav?v=aa4c8d4e4d",
  "/foley/keys-clear.wav?v=aa4c8d4e4d",
  "/foley/keys-hold-loop.wav?v=aa4c8d4e4d",
  "/foley/keys-reject.wav?v=aa4c8d4e4d",
  "/foley/keys-sheet.wav?v=aa4c8d4e4d",
  "/foley/keys-slam.wav?v=aa4c8d4e4d",
  "/foley/keys-thud.wav?v=aa4c8d4e4d",
  "/foley/keys-tick.wav?v=aa4c8d4e4d",
  "/foley/keys-undo.wav?v=aa4c8d4e4d",
  "/foley/nocturne-clear.wav?v=aa4c8d4e4d",
  "/foley/nocturne-hold-loop.wav?v=aa4c8d4e4d",
  "/foley/nocturne-reject.wav?v=aa4c8d4e4d",
  "/foley/nocturne-sheet.wav?v=aa4c8d4e4d",
  "/foley/nocturne-slam.wav?v=aa4c8d4e4d",
  "/foley/nocturne-thud.wav?v=aa4c8d4e4d",
  "/foley/nocturne-tick.wav?v=aa4c8d4e4d",
  "/foley/nocturne-undo.wav?v=aa4c8d4e4d",
  "/foley/pearl-clear.wav?v=aa4c8d4e4d",
  "/foley/pearl-hold-loop.wav?v=aa4c8d4e4d",
  "/foley/pearl-reject.wav?v=aa4c8d4e4d",
  "/foley/pearl-sheet.wav?v=aa4c8d4e4d",
  "/foley/pearl-slam.wav?v=aa4c8d4e4d",
  "/foley/pearl-thud.wav?v=aa4c8d4e4d",
  "/foley/pearl-tick.wav?v=aa4c8d4e4d",
  "/foley/pearl-undo.wav?v=aa4c8d4e4d",
  "/foley/phase-clear.wav?v=aa4c8d4e4d",
  "/foley/phase-hold-loop.wav?v=aa4c8d4e4d",
  "/foley/phase-reject.wav?v=aa4c8d4e4d",
  "/foley/phase-sheet.wav?v=aa4c8d4e4d",
  "/foley/phase-slam.wav?v=aa4c8d4e4d",
  "/foley/phase-thud.wav?v=aa4c8d4e4d",
  "/foley/phase-tick.wav?v=aa4c8d4e4d",
  "/foley/phase-undo.wav?v=aa4c8d4e4d",
  "/foley/pixel-clear.wav?v=aa4c8d4e4d",
  "/foley/pixel-hold-loop.wav?v=aa4c8d4e4d",
  "/foley/pixel-reject.wav?v=aa4c8d4e4d",
  "/foley/pixel-sheet.wav?v=aa4c8d4e4d",
  "/foley/pixel-slam.wav?v=aa4c8d4e4d",
  "/foley/pixel-thud.wav?v=aa4c8d4e4d",
  "/foley/pixel-tick.wav?v=aa4c8d4e4d",
  "/foley/pixel-undo.wav?v=aa4c8d4e4d",
  "/foley/relay-clear.wav?v=aa4c8d4e4d",
  "/foley/relay-hold-loop.wav?v=aa4c8d4e4d",
  "/foley/relay-reject.wav?v=aa4c8d4e4d",
  "/foley/relay-sheet.wav?v=aa4c8d4e4d",
  "/foley/relay-slam.wav?v=aa4c8d4e4d",
  "/foley/relay-thud.wav?v=aa4c8d4e4d",
  "/foley/relay-tick.wav?v=aa4c8d4e4d",
  "/foley/relay-undo.wav?v=aa4c8d4e4d",
  "/foley/snap-clear.wav?v=aa4c8d4e4d",
  "/foley/snap-hold-loop.wav?v=aa4c8d4e4d",
  "/foley/snap-reject.wav?v=aa4c8d4e4d",
  "/foley/snap-sheet.wav?v=aa4c8d4e4d",
  "/foley/snap-slam.wav?v=aa4c8d4e4d",
  "/foley/snap-thud.wav?v=aa4c8d4e4d",
  "/foley/snap-tick.wav?v=aa4c8d4e4d",
  "/foley/snap-undo.wav?v=aa4c8d4e4d",
  "/foley/touch-clear.wav?v=aa4c8d4e4d",
  "/foley/touch-hold-loop.wav?v=aa4c8d4e4d",
  "/foley/touch-reject.wav?v=aa4c8d4e4d",
  "/foley/touch-sheet.wav?v=aa4c8d4e4d",
  "/foley/touch-slam.wav?v=aa4c8d4e4d",
  "/foley/touch-thud.wav?v=aa4c8d4e4d",
  "/foley/touch-tick.wav?v=aa4c8d4e4d",
  "/foley/touch-undo.wav?v=aa4c8d4e4d",
  "/foley/velvet-clear.wav?v=aa4c8d4e4d",
  "/foley/velvet-hold-loop.wav?v=aa4c8d4e4d",
  "/foley/velvet-reject.wav?v=aa4c8d4e4d",
  "/foley/velvet-sheet.wav?v=aa4c8d4e4d",
  "/foley/velvet-slam.wav?v=aa4c8d4e4d",
  "/foley/velvet-thud.wav?v=aa4c8d4e4d",
  "/foley/velvet-tick.wav?v=aa4c8d4e4d",
  "/foley/velvet-undo.wav?v=aa4c8d4e4d",
  "/voice/mc-approved-alt.wav?v=aa4c8d4e4d",
  "/voice/mc-approved-en.wav?v=aa4c8d4e4d",
  "/voice/mc-approved.wav?v=aa4c8d4e4d",
  "/voice/mc-ask.wav?v=aa4c8d4e4d",
  "/voice/mc-back.wav?v=aa4c8d4e4d",
  "/voice/mc-cancelled.wav?v=aa4c8d4e4d",
  "/voice/mc-card.wav?v=aa4c8d4e4d",
  "/voice/mc-check.wav?v=aa4c8d4e4d",
  "/voice/mc-checking.wav?v=aa4c8d4e4d",
  "/voice/mc-delivered.wav?v=aa4c8d4e4d",
  "/voice/mc-double.wav?v=aa4c8d4e4d",
  "/voice/mc-got-it.wav?v=aa4c8d4e4d",
  "/voice/mc-next.wav?v=aa4c8d4e4d",
  "/voice/mc-note.wav?v=aa4c8d4e4d",
  "/voice/mc-pyun.wav?v=aa4c8d4e4d",
  "/voice/mc-quick.wav?v=aa4c8d4e4d",
  "/voice/mc-received.wav?v=aa4c8d4e4d",
  "/voice/mc-restored.wav?v=aa4c8d4e4d",
  "/voice/mc-send-it.wav?v=aa4c8d4e4d",
  "/voice/mc-sending-alt.wav?v=aa4c8d4e4d",
  "/voice/mc-sending.wav?v=aa4c8d4e4d",
  "/voice/mc-sent-en.wav?v=aa4c8d4e4d",
  "/voice/mc-sent.wav?v=aa4c8d4e4d",
  "/voice/mc-shupa.wav?v=aa4c8d4e4d",
  "/voice/mc-shushu.wav?v=aa4c8d4e4d",
  "/voice/mc-tell.wav?v=aa4c8d4e4d",
  "/voice/mc-twirl.wav?v=aa4c8d4e4d",
  "/voice/mc-undo-en.wav?v=aa4c8d4e4d",
  "/voice/mc-undo.wav?v=aa4c8d4e4d",
  "/voice/se-brass.wav?v=aa4c8d4e4d",
  "/voice/se-coins.wav?v=aa4c8d4e4d",
  "/voice/se-doubletake.wav?v=aa4c8d4e4d",
  "/voice/se-drip.wav?v=aa4c8d4e4d",
  "/voice/se-fly.wav?v=aa4c8d4e4d",
  "/voice/se-launch.wav?v=aa4c8d4e4d",
  "/voice/se-mail.wav?v=aa4c8d4e4d",
  "/voice/se-pencil.wav?v=aa4c8d4e4d",
  "/voice/se-pips.wav?v=aa4c8d4e4d",
  "/voice/se-pizz.wav?v=aa4c8d4e4d",
  "/voice/se-receipt.wav?v=aa4c8d4e4d",
  "/voice/se-register.wav?v=aa4c8d4e4d",
  "/voice/se-rewind.wav?v=aa4c8d4e4d",
  "/voice/se-roll.wav?v=aa4c8d4e4d",
  "/voice/se-scratch.wav?v=aa4c8d4e4d",
  "/voice/se-sling.wav?v=aa4c8d4e4d",
  "/voice/se-spring.wav?v=aa4c8d4e4d",
  "/voice/se-stamp.wav?v=aa4c8d4e4d",
  "/voice/se-type.wav?v=aa4c8d4e4d"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=aa4c8d4e4d"')) throw Error("Version mismatch");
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
