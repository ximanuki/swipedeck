// SWIPEDECK service worker (asset version 9820e460bf).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-9820e460bf";
const SHELL = [
  "/favicon.svg?v=9820e460bf",
  "/skin-init.js?v=9820e460bf",
  "/styles.css?v=9820e460bf",
  "/dist/app.js?v=9820e460bf",
  "/manifest.webmanifest?v=9820e460bf",
  "/icons/icon-192.png?v=9820e460bf",
  "/icons/icon-512.png?v=9820e460bf",
  "/icons/icon-maskable-192.png?v=9820e460bf",
  "/icons/icon-maskable-512.png?v=9820e460bf",
  "/sfx/tick.mp3?v=9820e460bf",
  "/sfx/slam.mp3?v=9820e460bf",
  "/sfx/reject.mp3?v=9820e460bf",
  "/sfx/thud.mp3?v=9820e460bf",
  "/sfx/undo.mp3?v=9820e460bf",
  "/sfx/clear.mp3?v=9820e460bf",
  "/sfx/hold-loop.mp3?v=9820e460bf",
  "/sfx/sheet.mp3?v=9820e460bf",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=9820e460bf",
  "/foley/chord-hold-loop.wav?v=9820e460bf",
  "/foley/chord-reject.wav?v=9820e460bf",
  "/foley/chord-sheet.wav?v=9820e460bf",
  "/foley/chord-slam.wav?v=9820e460bf",
  "/foley/chord-thud.wav?v=9820e460bf",
  "/foley/chord-tick.wav?v=9820e460bf",
  "/foley/chord-undo.wav?v=9820e460bf",
  "/foley/keys-clear.wav?v=9820e460bf",
  "/foley/keys-hold-loop.wav?v=9820e460bf",
  "/foley/keys-reject.wav?v=9820e460bf",
  "/foley/keys-sheet.wav?v=9820e460bf",
  "/foley/keys-slam.wav?v=9820e460bf",
  "/foley/keys-thud.wav?v=9820e460bf",
  "/foley/keys-tick.wav?v=9820e460bf",
  "/foley/keys-undo.wav?v=9820e460bf",
  "/foley/nocturne-clear.wav?v=9820e460bf",
  "/foley/nocturne-hold-loop.wav?v=9820e460bf",
  "/foley/nocturne-reject.wav?v=9820e460bf",
  "/foley/nocturne-sheet.wav?v=9820e460bf",
  "/foley/nocturne-slam.wav?v=9820e460bf",
  "/foley/nocturne-thud.wav?v=9820e460bf",
  "/foley/nocturne-tick.wav?v=9820e460bf",
  "/foley/nocturne-undo.wav?v=9820e460bf",
  "/foley/pearl-clear.wav?v=9820e460bf",
  "/foley/pearl-hold-loop.wav?v=9820e460bf",
  "/foley/pearl-reject.wav?v=9820e460bf",
  "/foley/pearl-sheet.wav?v=9820e460bf",
  "/foley/pearl-slam.wav?v=9820e460bf",
  "/foley/pearl-thud.wav?v=9820e460bf",
  "/foley/pearl-tick.wav?v=9820e460bf",
  "/foley/pearl-undo.wav?v=9820e460bf",
  "/foley/phase-clear.wav?v=9820e460bf",
  "/foley/phase-hold-loop.wav?v=9820e460bf",
  "/foley/phase-reject.wav?v=9820e460bf",
  "/foley/phase-sheet.wav?v=9820e460bf",
  "/foley/phase-slam.wav?v=9820e460bf",
  "/foley/phase-thud.wav?v=9820e460bf",
  "/foley/phase-tick.wav?v=9820e460bf",
  "/foley/phase-undo.wav?v=9820e460bf",
  "/foley/pixel-clear.wav?v=9820e460bf",
  "/foley/pixel-hold-loop.wav?v=9820e460bf",
  "/foley/pixel-reject.wav?v=9820e460bf",
  "/foley/pixel-sheet.wav?v=9820e460bf",
  "/foley/pixel-slam.wav?v=9820e460bf",
  "/foley/pixel-thud.wav?v=9820e460bf",
  "/foley/pixel-tick.wav?v=9820e460bf",
  "/foley/pixel-undo.wav?v=9820e460bf",
  "/foley/relay-clear.wav?v=9820e460bf",
  "/foley/relay-hold-loop.wav?v=9820e460bf",
  "/foley/relay-reject.wav?v=9820e460bf",
  "/foley/relay-sheet.wav?v=9820e460bf",
  "/foley/relay-slam.wav?v=9820e460bf",
  "/foley/relay-thud.wav?v=9820e460bf",
  "/foley/relay-tick.wav?v=9820e460bf",
  "/foley/relay-undo.wav?v=9820e460bf",
  "/foley/snap-clear.wav?v=9820e460bf",
  "/foley/snap-hold-loop.wav?v=9820e460bf",
  "/foley/snap-reject.wav?v=9820e460bf",
  "/foley/snap-sheet.wav?v=9820e460bf",
  "/foley/snap-slam.wav?v=9820e460bf",
  "/foley/snap-thud.wav?v=9820e460bf",
  "/foley/snap-tick.wav?v=9820e460bf",
  "/foley/snap-undo.wav?v=9820e460bf",
  "/foley/touch-clear.wav?v=9820e460bf",
  "/foley/touch-hold-loop.wav?v=9820e460bf",
  "/foley/touch-reject.wav?v=9820e460bf",
  "/foley/touch-sheet.wav?v=9820e460bf",
  "/foley/touch-slam.wav?v=9820e460bf",
  "/foley/touch-thud.wav?v=9820e460bf",
  "/foley/touch-tick.wav?v=9820e460bf",
  "/foley/touch-undo.wav?v=9820e460bf",
  "/foley/velvet-clear.wav?v=9820e460bf",
  "/foley/velvet-hold-loop.wav?v=9820e460bf",
  "/foley/velvet-reject.wav?v=9820e460bf",
  "/foley/velvet-sheet.wav?v=9820e460bf",
  "/foley/velvet-slam.wav?v=9820e460bf",
  "/foley/velvet-thud.wav?v=9820e460bf",
  "/foley/velvet-tick.wav?v=9820e460bf",
  "/foley/velvet-undo.wav?v=9820e460bf",
  "/voice/mc-approved-alt.wav?v=9820e460bf",
  "/voice/mc-approved-en.wav?v=9820e460bf",
  "/voice/mc-approved.wav?v=9820e460bf",
  "/voice/mc-ask.wav?v=9820e460bf",
  "/voice/mc-back.wav?v=9820e460bf",
  "/voice/mc-cancelled.wav?v=9820e460bf",
  "/voice/mc-card.wav?v=9820e460bf",
  "/voice/mc-check.wav?v=9820e460bf",
  "/voice/mc-checking.wav?v=9820e460bf",
  "/voice/mc-delivered.wav?v=9820e460bf",
  "/voice/mc-double.wav?v=9820e460bf",
  "/voice/mc-got-it.wav?v=9820e460bf",
  "/voice/mc-next.wav?v=9820e460bf",
  "/voice/mc-note.wav?v=9820e460bf",
  "/voice/mc-pyun.wav?v=9820e460bf",
  "/voice/mc-quick.wav?v=9820e460bf",
  "/voice/mc-received.wav?v=9820e460bf",
  "/voice/mc-restored.wav?v=9820e460bf",
  "/voice/mc-send-it.wav?v=9820e460bf",
  "/voice/mc-sending-alt.wav?v=9820e460bf",
  "/voice/mc-sending.wav?v=9820e460bf",
  "/voice/mc-sent-en.wav?v=9820e460bf",
  "/voice/mc-sent.wav?v=9820e460bf",
  "/voice/mc-shupa.wav?v=9820e460bf",
  "/voice/mc-shushu.wav?v=9820e460bf",
  "/voice/mc-tell.wav?v=9820e460bf",
  "/voice/mc-twirl.wav?v=9820e460bf",
  "/voice/mc-undo-en.wav?v=9820e460bf",
  "/voice/mc-undo.wav?v=9820e460bf",
  "/voice/se-brass.wav?v=9820e460bf",
  "/voice/se-coins.wav?v=9820e460bf",
  "/voice/se-doubletake.wav?v=9820e460bf",
  "/voice/se-drip.wav?v=9820e460bf",
  "/voice/se-fly.wav?v=9820e460bf",
  "/voice/se-launch.wav?v=9820e460bf",
  "/voice/se-mail.wav?v=9820e460bf",
  "/voice/se-pencil.wav?v=9820e460bf",
  "/voice/se-pips.wav?v=9820e460bf",
  "/voice/se-pizz.wav?v=9820e460bf",
  "/voice/se-receipt.wav?v=9820e460bf",
  "/voice/se-register.wav?v=9820e460bf",
  "/voice/se-rewind.wav?v=9820e460bf",
  "/voice/se-roll.wav?v=9820e460bf",
  "/voice/se-scratch.wav?v=9820e460bf",
  "/voice/se-sling.wav?v=9820e460bf",
  "/voice/se-spring.wav?v=9820e460bf",
  "/voice/se-stamp.wav?v=9820e460bf",
  "/voice/se-type.wav?v=9820e460bf"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=9820e460bf"')) throw Error("Version mismatch");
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
