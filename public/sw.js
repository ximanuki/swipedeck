// SWIPEDECK service worker (asset version 19036aaeec).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-19036aaeec";
const SHELL = [
  "/favicon.svg?v=19036aaeec",
  "/skin-init.js?v=19036aaeec",
  "/styles.css?v=19036aaeec",
  "/dist/app.js?v=19036aaeec",
  "/manifest.webmanifest?v=19036aaeec",
  "/icons/icon-192.png?v=19036aaeec",
  "/icons/icon-512.png?v=19036aaeec",
  "/icons/icon-maskable-192.png?v=19036aaeec",
  "/icons/icon-maskable-512.png?v=19036aaeec",
  "/sfx/tick.mp3?v=19036aaeec",
  "/sfx/slam.mp3?v=19036aaeec",
  "/sfx/reject.mp3?v=19036aaeec",
  "/sfx/thud.mp3?v=19036aaeec",
  "/sfx/undo.mp3?v=19036aaeec",
  "/sfx/clear.mp3?v=19036aaeec",
  "/sfx/hold-loop.mp3?v=19036aaeec",
  "/sfx/sheet.mp3?v=19036aaeec",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=19036aaeec",
  "/foley/chord-hold-loop.wav?v=19036aaeec",
  "/foley/chord-reject.wav?v=19036aaeec",
  "/foley/chord-sheet.wav?v=19036aaeec",
  "/foley/chord-slam.wav?v=19036aaeec",
  "/foley/chord-thud.wav?v=19036aaeec",
  "/foley/chord-tick.wav?v=19036aaeec",
  "/foley/chord-undo.wav?v=19036aaeec",
  "/foley/keys-clear.wav?v=19036aaeec",
  "/foley/keys-hold-loop.wav?v=19036aaeec",
  "/foley/keys-reject.wav?v=19036aaeec",
  "/foley/keys-sheet.wav?v=19036aaeec",
  "/foley/keys-slam.wav?v=19036aaeec",
  "/foley/keys-thud.wav?v=19036aaeec",
  "/foley/keys-tick.wav?v=19036aaeec",
  "/foley/keys-undo.wav?v=19036aaeec",
  "/foley/nocturne-clear.wav?v=19036aaeec",
  "/foley/nocturne-hold-loop.wav?v=19036aaeec",
  "/foley/nocturne-reject.wav?v=19036aaeec",
  "/foley/nocturne-sheet.wav?v=19036aaeec",
  "/foley/nocturne-slam.wav?v=19036aaeec",
  "/foley/nocturne-thud.wav?v=19036aaeec",
  "/foley/nocturne-tick.wav?v=19036aaeec",
  "/foley/nocturne-undo.wav?v=19036aaeec",
  "/foley/pearl-clear.wav?v=19036aaeec",
  "/foley/pearl-hold-loop.wav?v=19036aaeec",
  "/foley/pearl-reject.wav?v=19036aaeec",
  "/foley/pearl-sheet.wav?v=19036aaeec",
  "/foley/pearl-slam.wav?v=19036aaeec",
  "/foley/pearl-thud.wav?v=19036aaeec",
  "/foley/pearl-tick.wav?v=19036aaeec",
  "/foley/pearl-undo.wav?v=19036aaeec",
  "/foley/phase-clear.wav?v=19036aaeec",
  "/foley/phase-hold-loop.wav?v=19036aaeec",
  "/foley/phase-reject.wav?v=19036aaeec",
  "/foley/phase-sheet.wav?v=19036aaeec",
  "/foley/phase-slam.wav?v=19036aaeec",
  "/foley/phase-thud.wav?v=19036aaeec",
  "/foley/phase-tick.wav?v=19036aaeec",
  "/foley/phase-undo.wav?v=19036aaeec",
  "/foley/pixel-clear.wav?v=19036aaeec",
  "/foley/pixel-hold-loop.wav?v=19036aaeec",
  "/foley/pixel-reject.wav?v=19036aaeec",
  "/foley/pixel-sheet.wav?v=19036aaeec",
  "/foley/pixel-slam.wav?v=19036aaeec",
  "/foley/pixel-thud.wav?v=19036aaeec",
  "/foley/pixel-tick.wav?v=19036aaeec",
  "/foley/pixel-undo.wav?v=19036aaeec",
  "/foley/relay-clear.wav?v=19036aaeec",
  "/foley/relay-hold-loop.wav?v=19036aaeec",
  "/foley/relay-reject.wav?v=19036aaeec",
  "/foley/relay-sheet.wav?v=19036aaeec",
  "/foley/relay-slam.wav?v=19036aaeec",
  "/foley/relay-thud.wav?v=19036aaeec",
  "/foley/relay-tick.wav?v=19036aaeec",
  "/foley/relay-undo.wav?v=19036aaeec",
  "/foley/snap-clear.wav?v=19036aaeec",
  "/foley/snap-hold-loop.wav?v=19036aaeec",
  "/foley/snap-reject.wav?v=19036aaeec",
  "/foley/snap-sheet.wav?v=19036aaeec",
  "/foley/snap-slam.wav?v=19036aaeec",
  "/foley/snap-thud.wav?v=19036aaeec",
  "/foley/snap-tick.wav?v=19036aaeec",
  "/foley/snap-undo.wav?v=19036aaeec",
  "/foley/touch-clear.wav?v=19036aaeec",
  "/foley/touch-hold-loop.wav?v=19036aaeec",
  "/foley/touch-reject.wav?v=19036aaeec",
  "/foley/touch-sheet.wav?v=19036aaeec",
  "/foley/touch-slam.wav?v=19036aaeec",
  "/foley/touch-thud.wav?v=19036aaeec",
  "/foley/touch-tick.wav?v=19036aaeec",
  "/foley/touch-undo.wav?v=19036aaeec",
  "/foley/velvet-clear.wav?v=19036aaeec",
  "/foley/velvet-hold-loop.wav?v=19036aaeec",
  "/foley/velvet-reject.wav?v=19036aaeec",
  "/foley/velvet-sheet.wav?v=19036aaeec",
  "/foley/velvet-slam.wav?v=19036aaeec",
  "/foley/velvet-thud.wav?v=19036aaeec",
  "/foley/velvet-tick.wav?v=19036aaeec",
  "/foley/velvet-undo.wav?v=19036aaeec",
  "/voice/mc-approved-alt.wav?v=19036aaeec",
  "/voice/mc-approved-en.wav?v=19036aaeec",
  "/voice/mc-approved.wav?v=19036aaeec",
  "/voice/mc-ask.wav?v=19036aaeec",
  "/voice/mc-back.wav?v=19036aaeec",
  "/voice/mc-cancelled.wav?v=19036aaeec",
  "/voice/mc-card.wav?v=19036aaeec",
  "/voice/mc-check.wav?v=19036aaeec",
  "/voice/mc-checking.wav?v=19036aaeec",
  "/voice/mc-delivered.wav?v=19036aaeec",
  "/voice/mc-double.wav?v=19036aaeec",
  "/voice/mc-got-it.wav?v=19036aaeec",
  "/voice/mc-next.wav?v=19036aaeec",
  "/voice/mc-note.wav?v=19036aaeec",
  "/voice/mc-pyun.wav?v=19036aaeec",
  "/voice/mc-quick.wav?v=19036aaeec",
  "/voice/mc-received.wav?v=19036aaeec",
  "/voice/mc-restored.wav?v=19036aaeec",
  "/voice/mc-send-it.wav?v=19036aaeec",
  "/voice/mc-sending-alt.wav?v=19036aaeec",
  "/voice/mc-sending.wav?v=19036aaeec",
  "/voice/mc-sent-en.wav?v=19036aaeec",
  "/voice/mc-sent.wav?v=19036aaeec",
  "/voice/mc-shupa.wav?v=19036aaeec",
  "/voice/mc-shushu.wav?v=19036aaeec",
  "/voice/mc-tell.wav?v=19036aaeec",
  "/voice/mc-twirl.wav?v=19036aaeec",
  "/voice/mc-undo-en.wav?v=19036aaeec",
  "/voice/mc-undo.wav?v=19036aaeec",
  "/voice/se-brass.wav?v=19036aaeec",
  "/voice/se-coins.wav?v=19036aaeec",
  "/voice/se-doubletake.wav?v=19036aaeec",
  "/voice/se-drip.wav?v=19036aaeec",
  "/voice/se-fly.wav?v=19036aaeec",
  "/voice/se-launch.wav?v=19036aaeec",
  "/voice/se-mail.wav?v=19036aaeec",
  "/voice/se-pencil.wav?v=19036aaeec",
  "/voice/se-pips.wav?v=19036aaeec",
  "/voice/se-pizz.wav?v=19036aaeec",
  "/voice/se-receipt.wav?v=19036aaeec",
  "/voice/se-register.wav?v=19036aaeec",
  "/voice/se-rewind.wav?v=19036aaeec",
  "/voice/se-roll.wav?v=19036aaeec",
  "/voice/se-scratch.wav?v=19036aaeec",
  "/voice/se-sling.wav?v=19036aaeec",
  "/voice/se-spring.wav?v=19036aaeec",
  "/voice/se-stamp.wav?v=19036aaeec",
  "/voice/se-type.wav?v=19036aaeec"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=19036aaeec"')) throw Error("Version mismatch");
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
