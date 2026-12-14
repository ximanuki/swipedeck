// SWIPEDECK service worker (asset version 19fa7370ac).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-19fa7370ac";
const SHELL = [
  "/favicon.svg?v=19fa7370ac",
  "/skin-init.js?v=19fa7370ac",
  "/styles.css?v=19fa7370ac",
  "/dist/app.js?v=19fa7370ac",
  "/manifest.webmanifest?v=19fa7370ac",
  "/icons/icon-192.png?v=19fa7370ac",
  "/icons/icon-512.png?v=19fa7370ac",
  "/icons/icon-maskable-192.png?v=19fa7370ac",
  "/icons/icon-maskable-512.png?v=19fa7370ac",
  "/sfx/tick.mp3?v=19fa7370ac",
  "/sfx/slam.mp3?v=19fa7370ac",
  "/sfx/reject.mp3?v=19fa7370ac",
  "/sfx/thud.mp3?v=19fa7370ac",
  "/sfx/undo.mp3?v=19fa7370ac",
  "/sfx/clear.mp3?v=19fa7370ac",
  "/sfx/hold-loop.mp3?v=19fa7370ac",
  "/sfx/sheet.mp3?v=19fa7370ac",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=19fa7370ac",
  "/foley/chord-hold-loop.wav?v=19fa7370ac",
  "/foley/chord-reject.wav?v=19fa7370ac",
  "/foley/chord-sheet.wav?v=19fa7370ac",
  "/foley/chord-slam.wav?v=19fa7370ac",
  "/foley/chord-thud.wav?v=19fa7370ac",
  "/foley/chord-tick.wav?v=19fa7370ac",
  "/foley/chord-undo.wav?v=19fa7370ac",
  "/foley/keys-clear.wav?v=19fa7370ac",
  "/foley/keys-hold-loop.wav?v=19fa7370ac",
  "/foley/keys-reject.wav?v=19fa7370ac",
  "/foley/keys-sheet.wav?v=19fa7370ac",
  "/foley/keys-slam.wav?v=19fa7370ac",
  "/foley/keys-thud.wav?v=19fa7370ac",
  "/foley/keys-tick.wav?v=19fa7370ac",
  "/foley/keys-undo.wav?v=19fa7370ac",
  "/foley/nocturne-clear.wav?v=19fa7370ac",
  "/foley/nocturne-hold-loop.wav?v=19fa7370ac",
  "/foley/nocturne-reject.wav?v=19fa7370ac",
  "/foley/nocturne-sheet.wav?v=19fa7370ac",
  "/foley/nocturne-slam.wav?v=19fa7370ac",
  "/foley/nocturne-thud.wav?v=19fa7370ac",
  "/foley/nocturne-tick.wav?v=19fa7370ac",
  "/foley/nocturne-undo.wav?v=19fa7370ac",
  "/foley/pearl-clear.wav?v=19fa7370ac",
  "/foley/pearl-hold-loop.wav?v=19fa7370ac",
  "/foley/pearl-reject.wav?v=19fa7370ac",
  "/foley/pearl-sheet.wav?v=19fa7370ac",
  "/foley/pearl-slam.wav?v=19fa7370ac",
  "/foley/pearl-thud.wav?v=19fa7370ac",
  "/foley/pearl-tick.wav?v=19fa7370ac",
  "/foley/pearl-undo.wav?v=19fa7370ac",
  "/foley/phase-clear.wav?v=19fa7370ac",
  "/foley/phase-hold-loop.wav?v=19fa7370ac",
  "/foley/phase-reject.wav?v=19fa7370ac",
  "/foley/phase-sheet.wav?v=19fa7370ac",
  "/foley/phase-slam.wav?v=19fa7370ac",
  "/foley/phase-thud.wav?v=19fa7370ac",
  "/foley/phase-tick.wav?v=19fa7370ac",
  "/foley/phase-undo.wav?v=19fa7370ac",
  "/foley/pixel-clear.wav?v=19fa7370ac",
  "/foley/pixel-hold-loop.wav?v=19fa7370ac",
  "/foley/pixel-reject.wav?v=19fa7370ac",
  "/foley/pixel-sheet.wav?v=19fa7370ac",
  "/foley/pixel-slam.wav?v=19fa7370ac",
  "/foley/pixel-thud.wav?v=19fa7370ac",
  "/foley/pixel-tick.wav?v=19fa7370ac",
  "/foley/pixel-undo.wav?v=19fa7370ac",
  "/foley/relay-clear.wav?v=19fa7370ac",
  "/foley/relay-hold-loop.wav?v=19fa7370ac",
  "/foley/relay-reject.wav?v=19fa7370ac",
  "/foley/relay-sheet.wav?v=19fa7370ac",
  "/foley/relay-slam.wav?v=19fa7370ac",
  "/foley/relay-thud.wav?v=19fa7370ac",
  "/foley/relay-tick.wav?v=19fa7370ac",
  "/foley/relay-undo.wav?v=19fa7370ac",
  "/foley/snap-clear.wav?v=19fa7370ac",
  "/foley/snap-hold-loop.wav?v=19fa7370ac",
  "/foley/snap-reject.wav?v=19fa7370ac",
  "/foley/snap-sheet.wav?v=19fa7370ac",
  "/foley/snap-slam.wav?v=19fa7370ac",
  "/foley/snap-thud.wav?v=19fa7370ac",
  "/foley/snap-tick.wav?v=19fa7370ac",
  "/foley/snap-undo.wav?v=19fa7370ac",
  "/foley/touch-clear.wav?v=19fa7370ac",
  "/foley/touch-hold-loop.wav?v=19fa7370ac",
  "/foley/touch-reject.wav?v=19fa7370ac",
  "/foley/touch-sheet.wav?v=19fa7370ac",
  "/foley/touch-slam.wav?v=19fa7370ac",
  "/foley/touch-thud.wav?v=19fa7370ac",
  "/foley/touch-tick.wav?v=19fa7370ac",
  "/foley/touch-undo.wav?v=19fa7370ac",
  "/foley/velvet-clear.wav?v=19fa7370ac",
  "/foley/velvet-hold-loop.wav?v=19fa7370ac",
  "/foley/velvet-reject.wav?v=19fa7370ac",
  "/foley/velvet-sheet.wav?v=19fa7370ac",
  "/foley/velvet-slam.wav?v=19fa7370ac",
  "/foley/velvet-thud.wav?v=19fa7370ac",
  "/foley/velvet-tick.wav?v=19fa7370ac",
  "/foley/velvet-undo.wav?v=19fa7370ac",
  "/voice/mc-approved-alt.wav?v=19fa7370ac",
  "/voice/mc-approved-en.wav?v=19fa7370ac",
  "/voice/mc-approved.wav?v=19fa7370ac",
  "/voice/mc-ask.wav?v=19fa7370ac",
  "/voice/mc-back.wav?v=19fa7370ac",
  "/voice/mc-cancelled.wav?v=19fa7370ac",
  "/voice/mc-card.wav?v=19fa7370ac",
  "/voice/mc-check.wav?v=19fa7370ac",
  "/voice/mc-checking.wav?v=19fa7370ac",
  "/voice/mc-delivered.wav?v=19fa7370ac",
  "/voice/mc-double.wav?v=19fa7370ac",
  "/voice/mc-got-it.wav?v=19fa7370ac",
  "/voice/mc-next.wav?v=19fa7370ac",
  "/voice/mc-note.wav?v=19fa7370ac",
  "/voice/mc-pyun.wav?v=19fa7370ac",
  "/voice/mc-quick.wav?v=19fa7370ac",
  "/voice/mc-received.wav?v=19fa7370ac",
  "/voice/mc-restored.wav?v=19fa7370ac",
  "/voice/mc-send-it.wav?v=19fa7370ac",
  "/voice/mc-sending-alt.wav?v=19fa7370ac",
  "/voice/mc-sending.wav?v=19fa7370ac",
  "/voice/mc-sent-en.wav?v=19fa7370ac",
  "/voice/mc-sent.wav?v=19fa7370ac",
  "/voice/mc-shupa.wav?v=19fa7370ac",
  "/voice/mc-shushu.wav?v=19fa7370ac",
  "/voice/mc-tell.wav?v=19fa7370ac",
  "/voice/mc-twirl.wav?v=19fa7370ac",
  "/voice/mc-undo-en.wav?v=19fa7370ac",
  "/voice/mc-undo.wav?v=19fa7370ac",
  "/voice/se-brass.wav?v=19fa7370ac",
  "/voice/se-coins.wav?v=19fa7370ac",
  "/voice/se-doubletake.wav?v=19fa7370ac",
  "/voice/se-drip.wav?v=19fa7370ac",
  "/voice/se-fly.wav?v=19fa7370ac",
  "/voice/se-launch.wav?v=19fa7370ac",
  "/voice/se-mail.wav?v=19fa7370ac",
  "/voice/se-pencil.wav?v=19fa7370ac",
  "/voice/se-pips.wav?v=19fa7370ac",
  "/voice/se-pizz.wav?v=19fa7370ac",
  "/voice/se-receipt.wav?v=19fa7370ac",
  "/voice/se-register.wav?v=19fa7370ac",
  "/voice/se-rewind.wav?v=19fa7370ac",
  "/voice/se-roll.wav?v=19fa7370ac",
  "/voice/se-scratch.wav?v=19fa7370ac",
  "/voice/se-sling.wav?v=19fa7370ac",
  "/voice/se-spring.wav?v=19fa7370ac",
  "/voice/se-stamp.wav?v=19fa7370ac",
  "/voice/se-type.wav?v=19fa7370ac"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=19fa7370ac"')) throw Error("Version mismatch");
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
