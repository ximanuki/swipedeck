// SWIPEDECK service worker (asset version 8c92548a3b).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-8c92548a3b";
const SHELL = [
  "/favicon.svg?v=8c92548a3b",
  "/skin-init.js?v=8c92548a3b",
  "/styles.css?v=8c92548a3b",
  "/dist/app.js?v=8c92548a3b",
  "/manifest.webmanifest?v=8c92548a3b",
  "/icons/icon-192.png?v=8c92548a3b",
  "/icons/icon-512.png?v=8c92548a3b",
  "/icons/icon-maskable-192.png?v=8c92548a3b",
  "/icons/icon-maskable-512.png?v=8c92548a3b",
  "/sfx/tick.mp3?v=8c92548a3b",
  "/sfx/slam.mp3?v=8c92548a3b",
  "/sfx/reject.mp3?v=8c92548a3b",
  "/sfx/thud.mp3?v=8c92548a3b",
  "/sfx/undo.mp3?v=8c92548a3b",
  "/sfx/clear.mp3?v=8c92548a3b",
  "/sfx/hold-loop.mp3?v=8c92548a3b",
  "/sfx/sheet.mp3?v=8c92548a3b",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=8c92548a3b",
  "/foley/chord-hold-loop.wav?v=8c92548a3b",
  "/foley/chord-reject.wav?v=8c92548a3b",
  "/foley/chord-sheet.wav?v=8c92548a3b",
  "/foley/chord-slam.wav?v=8c92548a3b",
  "/foley/chord-thud.wav?v=8c92548a3b",
  "/foley/chord-tick.wav?v=8c92548a3b",
  "/foley/chord-undo.wav?v=8c92548a3b",
  "/foley/keys-clear.wav?v=8c92548a3b",
  "/foley/keys-hold-loop.wav?v=8c92548a3b",
  "/foley/keys-reject.wav?v=8c92548a3b",
  "/foley/keys-sheet.wav?v=8c92548a3b",
  "/foley/keys-slam.wav?v=8c92548a3b",
  "/foley/keys-thud.wav?v=8c92548a3b",
  "/foley/keys-tick.wav?v=8c92548a3b",
  "/foley/keys-undo.wav?v=8c92548a3b",
  "/foley/nocturne-clear.wav?v=8c92548a3b",
  "/foley/nocturne-hold-loop.wav?v=8c92548a3b",
  "/foley/nocturne-reject.wav?v=8c92548a3b",
  "/foley/nocturne-sheet.wav?v=8c92548a3b",
  "/foley/nocturne-slam.wav?v=8c92548a3b",
  "/foley/nocturne-thud.wav?v=8c92548a3b",
  "/foley/nocturne-tick.wav?v=8c92548a3b",
  "/foley/nocturne-undo.wav?v=8c92548a3b",
  "/foley/pearl-clear.wav?v=8c92548a3b",
  "/foley/pearl-hold-loop.wav?v=8c92548a3b",
  "/foley/pearl-reject.wav?v=8c92548a3b",
  "/foley/pearl-sheet.wav?v=8c92548a3b",
  "/foley/pearl-slam.wav?v=8c92548a3b",
  "/foley/pearl-thud.wav?v=8c92548a3b",
  "/foley/pearl-tick.wav?v=8c92548a3b",
  "/foley/pearl-undo.wav?v=8c92548a3b",
  "/foley/phase-clear.wav?v=8c92548a3b",
  "/foley/phase-hold-loop.wav?v=8c92548a3b",
  "/foley/phase-reject.wav?v=8c92548a3b",
  "/foley/phase-sheet.wav?v=8c92548a3b",
  "/foley/phase-slam.wav?v=8c92548a3b",
  "/foley/phase-thud.wav?v=8c92548a3b",
  "/foley/phase-tick.wav?v=8c92548a3b",
  "/foley/phase-undo.wav?v=8c92548a3b",
  "/foley/pixel-clear.wav?v=8c92548a3b",
  "/foley/pixel-hold-loop.wav?v=8c92548a3b",
  "/foley/pixel-reject.wav?v=8c92548a3b",
  "/foley/pixel-sheet.wav?v=8c92548a3b",
  "/foley/pixel-slam.wav?v=8c92548a3b",
  "/foley/pixel-thud.wav?v=8c92548a3b",
  "/foley/pixel-tick.wav?v=8c92548a3b",
  "/foley/pixel-undo.wav?v=8c92548a3b",
  "/foley/relay-clear.wav?v=8c92548a3b",
  "/foley/relay-hold-loop.wav?v=8c92548a3b",
  "/foley/relay-reject.wav?v=8c92548a3b",
  "/foley/relay-sheet.wav?v=8c92548a3b",
  "/foley/relay-slam.wav?v=8c92548a3b",
  "/foley/relay-thud.wav?v=8c92548a3b",
  "/foley/relay-tick.wav?v=8c92548a3b",
  "/foley/relay-undo.wav?v=8c92548a3b",
  "/foley/snap-clear.wav?v=8c92548a3b",
  "/foley/snap-hold-loop.wav?v=8c92548a3b",
  "/foley/snap-reject.wav?v=8c92548a3b",
  "/foley/snap-sheet.wav?v=8c92548a3b",
  "/foley/snap-slam.wav?v=8c92548a3b",
  "/foley/snap-thud.wav?v=8c92548a3b",
  "/foley/snap-tick.wav?v=8c92548a3b",
  "/foley/snap-undo.wav?v=8c92548a3b",
  "/foley/touch-clear.wav?v=8c92548a3b",
  "/foley/touch-hold-loop.wav?v=8c92548a3b",
  "/foley/touch-reject.wav?v=8c92548a3b",
  "/foley/touch-sheet.wav?v=8c92548a3b",
  "/foley/touch-slam.wav?v=8c92548a3b",
  "/foley/touch-thud.wav?v=8c92548a3b",
  "/foley/touch-tick.wav?v=8c92548a3b",
  "/foley/touch-undo.wav?v=8c92548a3b",
  "/foley/velvet-clear.wav?v=8c92548a3b",
  "/foley/velvet-hold-loop.wav?v=8c92548a3b",
  "/foley/velvet-reject.wav?v=8c92548a3b",
  "/foley/velvet-sheet.wav?v=8c92548a3b",
  "/foley/velvet-slam.wav?v=8c92548a3b",
  "/foley/velvet-thud.wav?v=8c92548a3b",
  "/foley/velvet-tick.wav?v=8c92548a3b",
  "/foley/velvet-undo.wav?v=8c92548a3b",
  "/voice/mc-approved-alt.wav?v=8c92548a3b",
  "/voice/mc-approved-en.wav?v=8c92548a3b",
  "/voice/mc-approved.wav?v=8c92548a3b",
  "/voice/mc-ask.wav?v=8c92548a3b",
  "/voice/mc-back.wav?v=8c92548a3b",
  "/voice/mc-cancelled.wav?v=8c92548a3b",
  "/voice/mc-card.wav?v=8c92548a3b",
  "/voice/mc-check.wav?v=8c92548a3b",
  "/voice/mc-checking.wav?v=8c92548a3b",
  "/voice/mc-delivered.wav?v=8c92548a3b",
  "/voice/mc-double.wav?v=8c92548a3b",
  "/voice/mc-got-it.wav?v=8c92548a3b",
  "/voice/mc-next.wav?v=8c92548a3b",
  "/voice/mc-note.wav?v=8c92548a3b",
  "/voice/mc-pyun.wav?v=8c92548a3b",
  "/voice/mc-quick.wav?v=8c92548a3b",
  "/voice/mc-received.wav?v=8c92548a3b",
  "/voice/mc-restored.wav?v=8c92548a3b",
  "/voice/mc-send-it.wav?v=8c92548a3b",
  "/voice/mc-sending-alt.wav?v=8c92548a3b",
  "/voice/mc-sending.wav?v=8c92548a3b",
  "/voice/mc-sent-en.wav?v=8c92548a3b",
  "/voice/mc-sent.wav?v=8c92548a3b",
  "/voice/mc-shupa.wav?v=8c92548a3b",
  "/voice/mc-shushu.wav?v=8c92548a3b",
  "/voice/mc-tell.wav?v=8c92548a3b",
  "/voice/mc-twirl.wav?v=8c92548a3b",
  "/voice/mc-undo-en.wav?v=8c92548a3b",
  "/voice/mc-undo.wav?v=8c92548a3b",
  "/voice/se-brass.wav?v=8c92548a3b",
  "/voice/se-coins.wav?v=8c92548a3b",
  "/voice/se-doubletake.wav?v=8c92548a3b",
  "/voice/se-drip.wav?v=8c92548a3b",
  "/voice/se-fly.wav?v=8c92548a3b",
  "/voice/se-launch.wav?v=8c92548a3b",
  "/voice/se-mail.wav?v=8c92548a3b",
  "/voice/se-pencil.wav?v=8c92548a3b",
  "/voice/se-pips.wav?v=8c92548a3b",
  "/voice/se-pizz.wav?v=8c92548a3b",
  "/voice/se-receipt.wav?v=8c92548a3b",
  "/voice/se-register.wav?v=8c92548a3b",
  "/voice/se-rewind.wav?v=8c92548a3b",
  "/voice/se-roll.wav?v=8c92548a3b",
  "/voice/se-scratch.wav?v=8c92548a3b",
  "/voice/se-sling.wav?v=8c92548a3b",
  "/voice/se-spring.wav?v=8c92548a3b",
  "/voice/se-stamp.wav?v=8c92548a3b",
  "/voice/se-type.wav?v=8c92548a3b"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=8c92548a3b"')) throw Error("Version mismatch");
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
