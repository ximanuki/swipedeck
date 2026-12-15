// SWIPEDECK service worker (asset version 6136fe44fb).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-6136fe44fb";
const SHELL = [
  "/favicon.svg?v=6136fe44fb",
  "/skin-init.js?v=6136fe44fb",
  "/styles.css?v=6136fe44fb",
  "/dist/app.js?v=6136fe44fb",
  "/manifest.webmanifest?v=6136fe44fb",
  "/icons/icon-192.png?v=6136fe44fb",
  "/icons/icon-512.png?v=6136fe44fb",
  "/icons/icon-maskable-192.png?v=6136fe44fb",
  "/icons/icon-maskable-512.png?v=6136fe44fb",
  "/sfx/tick.mp3?v=6136fe44fb",
  "/sfx/slam.mp3?v=6136fe44fb",
  "/sfx/reject.mp3?v=6136fe44fb",
  "/sfx/thud.mp3?v=6136fe44fb",
  "/sfx/undo.mp3?v=6136fe44fb",
  "/sfx/clear.mp3?v=6136fe44fb",
  "/sfx/hold-loop.mp3?v=6136fe44fb",
  "/sfx/sheet.mp3?v=6136fe44fb",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=6136fe44fb",
  "/foley/chord-hold-loop.wav?v=6136fe44fb",
  "/foley/chord-reject.wav?v=6136fe44fb",
  "/foley/chord-sheet.wav?v=6136fe44fb",
  "/foley/chord-slam.wav?v=6136fe44fb",
  "/foley/chord-thud.wav?v=6136fe44fb",
  "/foley/chord-tick.wav?v=6136fe44fb",
  "/foley/chord-undo.wav?v=6136fe44fb",
  "/foley/keys-clear.wav?v=6136fe44fb",
  "/foley/keys-hold-loop.wav?v=6136fe44fb",
  "/foley/keys-reject.wav?v=6136fe44fb",
  "/foley/keys-sheet.wav?v=6136fe44fb",
  "/foley/keys-slam.wav?v=6136fe44fb",
  "/foley/keys-thud.wav?v=6136fe44fb",
  "/foley/keys-tick.wav?v=6136fe44fb",
  "/foley/keys-undo.wav?v=6136fe44fb",
  "/foley/nocturne-clear.wav?v=6136fe44fb",
  "/foley/nocturne-hold-loop.wav?v=6136fe44fb",
  "/foley/nocturne-reject.wav?v=6136fe44fb",
  "/foley/nocturne-sheet.wav?v=6136fe44fb",
  "/foley/nocturne-slam.wav?v=6136fe44fb",
  "/foley/nocturne-thud.wav?v=6136fe44fb",
  "/foley/nocturne-tick.wav?v=6136fe44fb",
  "/foley/nocturne-undo.wav?v=6136fe44fb",
  "/foley/pearl-clear.wav?v=6136fe44fb",
  "/foley/pearl-hold-loop.wav?v=6136fe44fb",
  "/foley/pearl-reject.wav?v=6136fe44fb",
  "/foley/pearl-sheet.wav?v=6136fe44fb",
  "/foley/pearl-slam.wav?v=6136fe44fb",
  "/foley/pearl-thud.wav?v=6136fe44fb",
  "/foley/pearl-tick.wav?v=6136fe44fb",
  "/foley/pearl-undo.wav?v=6136fe44fb",
  "/foley/phase-clear.wav?v=6136fe44fb",
  "/foley/phase-hold-loop.wav?v=6136fe44fb",
  "/foley/phase-reject.wav?v=6136fe44fb",
  "/foley/phase-sheet.wav?v=6136fe44fb",
  "/foley/phase-slam.wav?v=6136fe44fb",
  "/foley/phase-thud.wav?v=6136fe44fb",
  "/foley/phase-tick.wav?v=6136fe44fb",
  "/foley/phase-undo.wav?v=6136fe44fb",
  "/foley/pixel-clear.wav?v=6136fe44fb",
  "/foley/pixel-hold-loop.wav?v=6136fe44fb",
  "/foley/pixel-reject.wav?v=6136fe44fb",
  "/foley/pixel-sheet.wav?v=6136fe44fb",
  "/foley/pixel-slam.wav?v=6136fe44fb",
  "/foley/pixel-thud.wav?v=6136fe44fb",
  "/foley/pixel-tick.wav?v=6136fe44fb",
  "/foley/pixel-undo.wav?v=6136fe44fb",
  "/foley/relay-clear.wav?v=6136fe44fb",
  "/foley/relay-hold-loop.wav?v=6136fe44fb",
  "/foley/relay-reject.wav?v=6136fe44fb",
  "/foley/relay-sheet.wav?v=6136fe44fb",
  "/foley/relay-slam.wav?v=6136fe44fb",
  "/foley/relay-thud.wav?v=6136fe44fb",
  "/foley/relay-tick.wav?v=6136fe44fb",
  "/foley/relay-undo.wav?v=6136fe44fb",
  "/foley/snap-clear.wav?v=6136fe44fb",
  "/foley/snap-hold-loop.wav?v=6136fe44fb",
  "/foley/snap-reject.wav?v=6136fe44fb",
  "/foley/snap-sheet.wav?v=6136fe44fb",
  "/foley/snap-slam.wav?v=6136fe44fb",
  "/foley/snap-thud.wav?v=6136fe44fb",
  "/foley/snap-tick.wav?v=6136fe44fb",
  "/foley/snap-undo.wav?v=6136fe44fb",
  "/foley/touch-clear.wav?v=6136fe44fb",
  "/foley/touch-hold-loop.wav?v=6136fe44fb",
  "/foley/touch-reject.wav?v=6136fe44fb",
  "/foley/touch-sheet.wav?v=6136fe44fb",
  "/foley/touch-slam.wav?v=6136fe44fb",
  "/foley/touch-thud.wav?v=6136fe44fb",
  "/foley/touch-tick.wav?v=6136fe44fb",
  "/foley/touch-undo.wav?v=6136fe44fb",
  "/foley/velvet-clear.wav?v=6136fe44fb",
  "/foley/velvet-hold-loop.wav?v=6136fe44fb",
  "/foley/velvet-reject.wav?v=6136fe44fb",
  "/foley/velvet-sheet.wav?v=6136fe44fb",
  "/foley/velvet-slam.wav?v=6136fe44fb",
  "/foley/velvet-thud.wav?v=6136fe44fb",
  "/foley/velvet-tick.wav?v=6136fe44fb",
  "/foley/velvet-undo.wav?v=6136fe44fb",
  "/voice/mc-approved-alt.wav?v=6136fe44fb",
  "/voice/mc-approved-en.wav?v=6136fe44fb",
  "/voice/mc-approved.wav?v=6136fe44fb",
  "/voice/mc-ask.wav?v=6136fe44fb",
  "/voice/mc-back.wav?v=6136fe44fb",
  "/voice/mc-cancelled.wav?v=6136fe44fb",
  "/voice/mc-card.wav?v=6136fe44fb",
  "/voice/mc-check.wav?v=6136fe44fb",
  "/voice/mc-checking.wav?v=6136fe44fb",
  "/voice/mc-delivered.wav?v=6136fe44fb",
  "/voice/mc-double.wav?v=6136fe44fb",
  "/voice/mc-got-it.wav?v=6136fe44fb",
  "/voice/mc-next.wav?v=6136fe44fb",
  "/voice/mc-note.wav?v=6136fe44fb",
  "/voice/mc-pyun.wav?v=6136fe44fb",
  "/voice/mc-quick.wav?v=6136fe44fb",
  "/voice/mc-received.wav?v=6136fe44fb",
  "/voice/mc-restored.wav?v=6136fe44fb",
  "/voice/mc-send-it.wav?v=6136fe44fb",
  "/voice/mc-sending-alt.wav?v=6136fe44fb",
  "/voice/mc-sending.wav?v=6136fe44fb",
  "/voice/mc-sent-en.wav?v=6136fe44fb",
  "/voice/mc-sent.wav?v=6136fe44fb",
  "/voice/mc-shupa.wav?v=6136fe44fb",
  "/voice/mc-shushu.wav?v=6136fe44fb",
  "/voice/mc-tell.wav?v=6136fe44fb",
  "/voice/mc-twirl.wav?v=6136fe44fb",
  "/voice/mc-undo-en.wav?v=6136fe44fb",
  "/voice/mc-undo.wav?v=6136fe44fb",
  "/voice/se-brass.wav?v=6136fe44fb",
  "/voice/se-coins.wav?v=6136fe44fb",
  "/voice/se-doubletake.wav?v=6136fe44fb",
  "/voice/se-drip.wav?v=6136fe44fb",
  "/voice/se-fly.wav?v=6136fe44fb",
  "/voice/se-launch.wav?v=6136fe44fb",
  "/voice/se-mail.wav?v=6136fe44fb",
  "/voice/se-pencil.wav?v=6136fe44fb",
  "/voice/se-pips.wav?v=6136fe44fb",
  "/voice/se-pizz.wav?v=6136fe44fb",
  "/voice/se-receipt.wav?v=6136fe44fb",
  "/voice/se-register.wav?v=6136fe44fb",
  "/voice/se-rewind.wav?v=6136fe44fb",
  "/voice/se-roll.wav?v=6136fe44fb",
  "/voice/se-scratch.wav?v=6136fe44fb",
  "/voice/se-sling.wav?v=6136fe44fb",
  "/voice/se-spring.wav?v=6136fe44fb",
  "/voice/se-stamp.wav?v=6136fe44fb",
  "/voice/se-type.wav?v=6136fe44fb"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=6136fe44fb"')) throw Error("Version mismatch");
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
