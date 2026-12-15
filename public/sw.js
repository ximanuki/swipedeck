// SWIPEDECK service worker (asset version b5bdd2377b).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-b5bdd2377b";
const SHELL = [
  "/favicon.svg?v=b5bdd2377b",
  "/skin-init.js?v=b5bdd2377b",
  "/styles.css?v=b5bdd2377b",
  "/dist/app.js?v=b5bdd2377b",
  "/manifest.webmanifest?v=b5bdd2377b",
  "/icons/icon-192.png?v=b5bdd2377b",
  "/icons/icon-512.png?v=b5bdd2377b",
  "/icons/icon-maskable-192.png?v=b5bdd2377b",
  "/icons/icon-maskable-512.png?v=b5bdd2377b",
  "/sfx/tick.mp3?v=b5bdd2377b",
  "/sfx/slam.mp3?v=b5bdd2377b",
  "/sfx/reject.mp3?v=b5bdd2377b",
  "/sfx/thud.mp3?v=b5bdd2377b",
  "/sfx/undo.mp3?v=b5bdd2377b",
  "/sfx/clear.mp3?v=b5bdd2377b",
  "/sfx/hold-loop.mp3?v=b5bdd2377b",
  "/sfx/sheet.mp3?v=b5bdd2377b",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=b5bdd2377b",
  "/foley/chord-hold-loop.wav?v=b5bdd2377b",
  "/foley/chord-reject.wav?v=b5bdd2377b",
  "/foley/chord-sheet.wav?v=b5bdd2377b",
  "/foley/chord-slam.wav?v=b5bdd2377b",
  "/foley/chord-thud.wav?v=b5bdd2377b",
  "/foley/chord-tick.wav?v=b5bdd2377b",
  "/foley/chord-undo.wav?v=b5bdd2377b",
  "/foley/keys-clear.wav?v=b5bdd2377b",
  "/foley/keys-hold-loop.wav?v=b5bdd2377b",
  "/foley/keys-reject.wav?v=b5bdd2377b",
  "/foley/keys-sheet.wav?v=b5bdd2377b",
  "/foley/keys-slam.wav?v=b5bdd2377b",
  "/foley/keys-thud.wav?v=b5bdd2377b",
  "/foley/keys-tick.wav?v=b5bdd2377b",
  "/foley/keys-undo.wav?v=b5bdd2377b",
  "/foley/nocturne-clear.wav?v=b5bdd2377b",
  "/foley/nocturne-hold-loop.wav?v=b5bdd2377b",
  "/foley/nocturne-reject.wav?v=b5bdd2377b",
  "/foley/nocturne-sheet.wav?v=b5bdd2377b",
  "/foley/nocturne-slam.wav?v=b5bdd2377b",
  "/foley/nocturne-thud.wav?v=b5bdd2377b",
  "/foley/nocturne-tick.wav?v=b5bdd2377b",
  "/foley/nocturne-undo.wav?v=b5bdd2377b",
  "/foley/pearl-clear.wav?v=b5bdd2377b",
  "/foley/pearl-hold-loop.wav?v=b5bdd2377b",
  "/foley/pearl-reject.wav?v=b5bdd2377b",
  "/foley/pearl-sheet.wav?v=b5bdd2377b",
  "/foley/pearl-slam.wav?v=b5bdd2377b",
  "/foley/pearl-thud.wav?v=b5bdd2377b",
  "/foley/pearl-tick.wav?v=b5bdd2377b",
  "/foley/pearl-undo.wav?v=b5bdd2377b",
  "/foley/phase-clear.wav?v=b5bdd2377b",
  "/foley/phase-hold-loop.wav?v=b5bdd2377b",
  "/foley/phase-reject.wav?v=b5bdd2377b",
  "/foley/phase-sheet.wav?v=b5bdd2377b",
  "/foley/phase-slam.wav?v=b5bdd2377b",
  "/foley/phase-thud.wav?v=b5bdd2377b",
  "/foley/phase-tick.wav?v=b5bdd2377b",
  "/foley/phase-undo.wav?v=b5bdd2377b",
  "/foley/pixel-clear.wav?v=b5bdd2377b",
  "/foley/pixel-hold-loop.wav?v=b5bdd2377b",
  "/foley/pixel-reject.wav?v=b5bdd2377b",
  "/foley/pixel-sheet.wav?v=b5bdd2377b",
  "/foley/pixel-slam.wav?v=b5bdd2377b",
  "/foley/pixel-thud.wav?v=b5bdd2377b",
  "/foley/pixel-tick.wav?v=b5bdd2377b",
  "/foley/pixel-undo.wav?v=b5bdd2377b",
  "/foley/relay-clear.wav?v=b5bdd2377b",
  "/foley/relay-hold-loop.wav?v=b5bdd2377b",
  "/foley/relay-reject.wav?v=b5bdd2377b",
  "/foley/relay-sheet.wav?v=b5bdd2377b",
  "/foley/relay-slam.wav?v=b5bdd2377b",
  "/foley/relay-thud.wav?v=b5bdd2377b",
  "/foley/relay-tick.wav?v=b5bdd2377b",
  "/foley/relay-undo.wav?v=b5bdd2377b",
  "/foley/snap-clear.wav?v=b5bdd2377b",
  "/foley/snap-hold-loop.wav?v=b5bdd2377b",
  "/foley/snap-reject.wav?v=b5bdd2377b",
  "/foley/snap-sheet.wav?v=b5bdd2377b",
  "/foley/snap-slam.wav?v=b5bdd2377b",
  "/foley/snap-thud.wav?v=b5bdd2377b",
  "/foley/snap-tick.wav?v=b5bdd2377b",
  "/foley/snap-undo.wav?v=b5bdd2377b",
  "/foley/touch-clear.wav?v=b5bdd2377b",
  "/foley/touch-hold-loop.wav?v=b5bdd2377b",
  "/foley/touch-reject.wav?v=b5bdd2377b",
  "/foley/touch-sheet.wav?v=b5bdd2377b",
  "/foley/touch-slam.wav?v=b5bdd2377b",
  "/foley/touch-thud.wav?v=b5bdd2377b",
  "/foley/touch-tick.wav?v=b5bdd2377b",
  "/foley/touch-undo.wav?v=b5bdd2377b",
  "/foley/velvet-clear.wav?v=b5bdd2377b",
  "/foley/velvet-hold-loop.wav?v=b5bdd2377b",
  "/foley/velvet-reject.wav?v=b5bdd2377b",
  "/foley/velvet-sheet.wav?v=b5bdd2377b",
  "/foley/velvet-slam.wav?v=b5bdd2377b",
  "/foley/velvet-thud.wav?v=b5bdd2377b",
  "/foley/velvet-tick.wav?v=b5bdd2377b",
  "/foley/velvet-undo.wav?v=b5bdd2377b",
  "/voice/mc-approved-alt.wav?v=b5bdd2377b",
  "/voice/mc-approved-en.wav?v=b5bdd2377b",
  "/voice/mc-approved.wav?v=b5bdd2377b",
  "/voice/mc-ask.wav?v=b5bdd2377b",
  "/voice/mc-back.wav?v=b5bdd2377b",
  "/voice/mc-cancelled.wav?v=b5bdd2377b",
  "/voice/mc-card.wav?v=b5bdd2377b",
  "/voice/mc-check.wav?v=b5bdd2377b",
  "/voice/mc-checking.wav?v=b5bdd2377b",
  "/voice/mc-delivered.wav?v=b5bdd2377b",
  "/voice/mc-double.wav?v=b5bdd2377b",
  "/voice/mc-got-it.wav?v=b5bdd2377b",
  "/voice/mc-next.wav?v=b5bdd2377b",
  "/voice/mc-note.wav?v=b5bdd2377b",
  "/voice/mc-pyun.wav?v=b5bdd2377b",
  "/voice/mc-quick.wav?v=b5bdd2377b",
  "/voice/mc-received.wav?v=b5bdd2377b",
  "/voice/mc-restored.wav?v=b5bdd2377b",
  "/voice/mc-send-it.wav?v=b5bdd2377b",
  "/voice/mc-sending-alt.wav?v=b5bdd2377b",
  "/voice/mc-sending.wav?v=b5bdd2377b",
  "/voice/mc-sent-en.wav?v=b5bdd2377b",
  "/voice/mc-sent.wav?v=b5bdd2377b",
  "/voice/mc-shupa.wav?v=b5bdd2377b",
  "/voice/mc-shushu.wav?v=b5bdd2377b",
  "/voice/mc-tell.wav?v=b5bdd2377b",
  "/voice/mc-twirl.wav?v=b5bdd2377b",
  "/voice/mc-undo-en.wav?v=b5bdd2377b",
  "/voice/mc-undo.wav?v=b5bdd2377b",
  "/voice/se-brass.wav?v=b5bdd2377b",
  "/voice/se-coins.wav?v=b5bdd2377b",
  "/voice/se-doubletake.wav?v=b5bdd2377b",
  "/voice/se-drip.wav?v=b5bdd2377b",
  "/voice/se-fly.wav?v=b5bdd2377b",
  "/voice/se-launch.wav?v=b5bdd2377b",
  "/voice/se-mail.wav?v=b5bdd2377b",
  "/voice/se-pencil.wav?v=b5bdd2377b",
  "/voice/se-pips.wav?v=b5bdd2377b",
  "/voice/se-pizz.wav?v=b5bdd2377b",
  "/voice/se-receipt.wav?v=b5bdd2377b",
  "/voice/se-register.wav?v=b5bdd2377b",
  "/voice/se-rewind.wav?v=b5bdd2377b",
  "/voice/se-roll.wav?v=b5bdd2377b",
  "/voice/se-scratch.wav?v=b5bdd2377b",
  "/voice/se-sling.wav?v=b5bdd2377b",
  "/voice/se-spring.wav?v=b5bdd2377b",
  "/voice/se-stamp.wav?v=b5bdd2377b",
  "/voice/se-type.wav?v=b5bdd2377b"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=b5bdd2377b"')) throw Error("Version mismatch");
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
