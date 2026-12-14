// SWIPEDECK service worker (asset version d95f28024c).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-d95f28024c";
const SHELL = [
  "/favicon.svg?v=d95f28024c",
  "/skin-init.js?v=d95f28024c",
  "/styles.css?v=d95f28024c",
  "/dist/app.js?v=d95f28024c",
  "/manifest.webmanifest?v=d95f28024c",
  "/icons/icon-192.png?v=d95f28024c",
  "/icons/icon-512.png?v=d95f28024c",
  "/icons/icon-maskable-192.png?v=d95f28024c",
  "/icons/icon-maskable-512.png?v=d95f28024c",
  "/sfx/tick.mp3?v=d95f28024c",
  "/sfx/slam.mp3?v=d95f28024c",
  "/sfx/reject.mp3?v=d95f28024c",
  "/sfx/thud.mp3?v=d95f28024c",
  "/sfx/undo.mp3?v=d95f28024c",
  "/sfx/clear.mp3?v=d95f28024c",
  "/sfx/hold-loop.mp3?v=d95f28024c",
  "/sfx/sheet.mp3?v=d95f28024c",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=d95f28024c",
  "/foley/chord-hold-loop.wav?v=d95f28024c",
  "/foley/chord-reject.wav?v=d95f28024c",
  "/foley/chord-sheet.wav?v=d95f28024c",
  "/foley/chord-slam.wav?v=d95f28024c",
  "/foley/chord-thud.wav?v=d95f28024c",
  "/foley/chord-tick.wav?v=d95f28024c",
  "/foley/chord-undo.wav?v=d95f28024c",
  "/foley/keys-clear.wav?v=d95f28024c",
  "/foley/keys-hold-loop.wav?v=d95f28024c",
  "/foley/keys-reject.wav?v=d95f28024c",
  "/foley/keys-sheet.wav?v=d95f28024c",
  "/foley/keys-slam.wav?v=d95f28024c",
  "/foley/keys-thud.wav?v=d95f28024c",
  "/foley/keys-tick.wav?v=d95f28024c",
  "/foley/keys-undo.wav?v=d95f28024c",
  "/foley/nocturne-clear.wav?v=d95f28024c",
  "/foley/nocturne-hold-loop.wav?v=d95f28024c",
  "/foley/nocturne-reject.wav?v=d95f28024c",
  "/foley/nocturne-sheet.wav?v=d95f28024c",
  "/foley/nocturne-slam.wav?v=d95f28024c",
  "/foley/nocturne-thud.wav?v=d95f28024c",
  "/foley/nocturne-tick.wav?v=d95f28024c",
  "/foley/nocturne-undo.wav?v=d95f28024c",
  "/foley/pearl-clear.wav?v=d95f28024c",
  "/foley/pearl-hold-loop.wav?v=d95f28024c",
  "/foley/pearl-reject.wav?v=d95f28024c",
  "/foley/pearl-sheet.wav?v=d95f28024c",
  "/foley/pearl-slam.wav?v=d95f28024c",
  "/foley/pearl-thud.wav?v=d95f28024c",
  "/foley/pearl-tick.wav?v=d95f28024c",
  "/foley/pearl-undo.wav?v=d95f28024c",
  "/foley/phase-clear.wav?v=d95f28024c",
  "/foley/phase-hold-loop.wav?v=d95f28024c",
  "/foley/phase-reject.wav?v=d95f28024c",
  "/foley/phase-sheet.wav?v=d95f28024c",
  "/foley/phase-slam.wav?v=d95f28024c",
  "/foley/phase-thud.wav?v=d95f28024c",
  "/foley/phase-tick.wav?v=d95f28024c",
  "/foley/phase-undo.wav?v=d95f28024c",
  "/foley/pixel-clear.wav?v=d95f28024c",
  "/foley/pixel-hold-loop.wav?v=d95f28024c",
  "/foley/pixel-reject.wav?v=d95f28024c",
  "/foley/pixel-sheet.wav?v=d95f28024c",
  "/foley/pixel-slam.wav?v=d95f28024c",
  "/foley/pixel-thud.wav?v=d95f28024c",
  "/foley/pixel-tick.wav?v=d95f28024c",
  "/foley/pixel-undo.wav?v=d95f28024c",
  "/foley/relay-clear.wav?v=d95f28024c",
  "/foley/relay-hold-loop.wav?v=d95f28024c",
  "/foley/relay-reject.wav?v=d95f28024c",
  "/foley/relay-sheet.wav?v=d95f28024c",
  "/foley/relay-slam.wav?v=d95f28024c",
  "/foley/relay-thud.wav?v=d95f28024c",
  "/foley/relay-tick.wav?v=d95f28024c",
  "/foley/relay-undo.wav?v=d95f28024c",
  "/foley/snap-clear.wav?v=d95f28024c",
  "/foley/snap-hold-loop.wav?v=d95f28024c",
  "/foley/snap-reject.wav?v=d95f28024c",
  "/foley/snap-sheet.wav?v=d95f28024c",
  "/foley/snap-slam.wav?v=d95f28024c",
  "/foley/snap-thud.wav?v=d95f28024c",
  "/foley/snap-tick.wav?v=d95f28024c",
  "/foley/snap-undo.wav?v=d95f28024c",
  "/foley/touch-clear.wav?v=d95f28024c",
  "/foley/touch-hold-loop.wav?v=d95f28024c",
  "/foley/touch-reject.wav?v=d95f28024c",
  "/foley/touch-sheet.wav?v=d95f28024c",
  "/foley/touch-slam.wav?v=d95f28024c",
  "/foley/touch-thud.wav?v=d95f28024c",
  "/foley/touch-tick.wav?v=d95f28024c",
  "/foley/touch-undo.wav?v=d95f28024c",
  "/foley/velvet-clear.wav?v=d95f28024c",
  "/foley/velvet-hold-loop.wav?v=d95f28024c",
  "/foley/velvet-reject.wav?v=d95f28024c",
  "/foley/velvet-sheet.wav?v=d95f28024c",
  "/foley/velvet-slam.wav?v=d95f28024c",
  "/foley/velvet-thud.wav?v=d95f28024c",
  "/foley/velvet-tick.wav?v=d95f28024c",
  "/foley/velvet-undo.wav?v=d95f28024c",
  "/voice/mc-approved-alt.wav?v=d95f28024c",
  "/voice/mc-approved-en.wav?v=d95f28024c",
  "/voice/mc-approved.wav?v=d95f28024c",
  "/voice/mc-ask.wav?v=d95f28024c",
  "/voice/mc-back.wav?v=d95f28024c",
  "/voice/mc-cancelled.wav?v=d95f28024c",
  "/voice/mc-card.wav?v=d95f28024c",
  "/voice/mc-check.wav?v=d95f28024c",
  "/voice/mc-checking.wav?v=d95f28024c",
  "/voice/mc-delivered.wav?v=d95f28024c",
  "/voice/mc-double.wav?v=d95f28024c",
  "/voice/mc-got-it.wav?v=d95f28024c",
  "/voice/mc-next.wav?v=d95f28024c",
  "/voice/mc-note.wav?v=d95f28024c",
  "/voice/mc-pyun.wav?v=d95f28024c",
  "/voice/mc-quick.wav?v=d95f28024c",
  "/voice/mc-received.wav?v=d95f28024c",
  "/voice/mc-restored.wav?v=d95f28024c",
  "/voice/mc-send-it.wav?v=d95f28024c",
  "/voice/mc-sending-alt.wav?v=d95f28024c",
  "/voice/mc-sending.wav?v=d95f28024c",
  "/voice/mc-sent-en.wav?v=d95f28024c",
  "/voice/mc-sent.wav?v=d95f28024c",
  "/voice/mc-shupa.wav?v=d95f28024c",
  "/voice/mc-shushu.wav?v=d95f28024c",
  "/voice/mc-tell.wav?v=d95f28024c",
  "/voice/mc-twirl.wav?v=d95f28024c",
  "/voice/mc-undo-en.wav?v=d95f28024c",
  "/voice/mc-undo.wav?v=d95f28024c",
  "/voice/se-brass.wav?v=d95f28024c",
  "/voice/se-coins.wav?v=d95f28024c",
  "/voice/se-doubletake.wav?v=d95f28024c",
  "/voice/se-drip.wav?v=d95f28024c",
  "/voice/se-fly.wav?v=d95f28024c",
  "/voice/se-launch.wav?v=d95f28024c",
  "/voice/se-mail.wav?v=d95f28024c",
  "/voice/se-pencil.wav?v=d95f28024c",
  "/voice/se-pips.wav?v=d95f28024c",
  "/voice/se-pizz.wav?v=d95f28024c",
  "/voice/se-receipt.wav?v=d95f28024c",
  "/voice/se-register.wav?v=d95f28024c",
  "/voice/se-rewind.wav?v=d95f28024c",
  "/voice/se-roll.wav?v=d95f28024c",
  "/voice/se-scratch.wav?v=d95f28024c",
  "/voice/se-sling.wav?v=d95f28024c",
  "/voice/se-spring.wav?v=d95f28024c",
  "/voice/se-stamp.wav?v=d95f28024c",
  "/voice/se-type.wav?v=d95f28024c"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=d95f28024c"')) throw Error("Version mismatch");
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
