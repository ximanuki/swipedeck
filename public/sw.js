// SWIPEDECK service worker (asset version 36c43a659e).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-36c43a659e";
const SHELL = [
  "/favicon.svg?v=36c43a659e",
  "/skin-init.js?v=36c43a659e",
  "/styles.css?v=36c43a659e",
  "/dist/app.js?v=36c43a659e",
  "/manifest.webmanifest?v=36c43a659e",
  "/icons/icon-192.png?v=36c43a659e",
  "/icons/icon-512.png?v=36c43a659e",
  "/icons/icon-maskable-192.png?v=36c43a659e",
  "/icons/icon-maskable-512.png?v=36c43a659e",
  "/sfx/tick.mp3?v=36c43a659e",
  "/sfx/slam.mp3?v=36c43a659e",
  "/sfx/reject.mp3?v=36c43a659e",
  "/sfx/thud.mp3?v=36c43a659e",
  "/sfx/undo.mp3?v=36c43a659e",
  "/sfx/clear.mp3?v=36c43a659e",
  "/sfx/hold-loop.mp3?v=36c43a659e",
  "/sfx/sheet.mp3?v=36c43a659e",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=36c43a659e",
  "/foley/chord-hold-loop.wav?v=36c43a659e",
  "/foley/chord-reject.wav?v=36c43a659e",
  "/foley/chord-sheet.wav?v=36c43a659e",
  "/foley/chord-slam.wav?v=36c43a659e",
  "/foley/chord-thud.wav?v=36c43a659e",
  "/foley/chord-tick.wav?v=36c43a659e",
  "/foley/chord-undo.wav?v=36c43a659e",
  "/foley/keys-clear.wav?v=36c43a659e",
  "/foley/keys-hold-loop.wav?v=36c43a659e",
  "/foley/keys-reject.wav?v=36c43a659e",
  "/foley/keys-sheet.wav?v=36c43a659e",
  "/foley/keys-slam.wav?v=36c43a659e",
  "/foley/keys-thud.wav?v=36c43a659e",
  "/foley/keys-tick.wav?v=36c43a659e",
  "/foley/keys-undo.wav?v=36c43a659e",
  "/foley/nocturne-clear.wav?v=36c43a659e",
  "/foley/nocturne-hold-loop.wav?v=36c43a659e",
  "/foley/nocturne-reject.wav?v=36c43a659e",
  "/foley/nocturne-sheet.wav?v=36c43a659e",
  "/foley/nocturne-slam.wav?v=36c43a659e",
  "/foley/nocturne-thud.wav?v=36c43a659e",
  "/foley/nocturne-tick.wav?v=36c43a659e",
  "/foley/nocturne-undo.wav?v=36c43a659e",
  "/foley/pearl-clear.wav?v=36c43a659e",
  "/foley/pearl-hold-loop.wav?v=36c43a659e",
  "/foley/pearl-reject.wav?v=36c43a659e",
  "/foley/pearl-sheet.wav?v=36c43a659e",
  "/foley/pearl-slam.wav?v=36c43a659e",
  "/foley/pearl-thud.wav?v=36c43a659e",
  "/foley/pearl-tick.wav?v=36c43a659e",
  "/foley/pearl-undo.wav?v=36c43a659e",
  "/foley/phase-clear.wav?v=36c43a659e",
  "/foley/phase-hold-loop.wav?v=36c43a659e",
  "/foley/phase-reject.wav?v=36c43a659e",
  "/foley/phase-sheet.wav?v=36c43a659e",
  "/foley/phase-slam.wav?v=36c43a659e",
  "/foley/phase-thud.wav?v=36c43a659e",
  "/foley/phase-tick.wav?v=36c43a659e",
  "/foley/phase-undo.wav?v=36c43a659e",
  "/foley/pixel-clear.wav?v=36c43a659e",
  "/foley/pixel-hold-loop.wav?v=36c43a659e",
  "/foley/pixel-reject.wav?v=36c43a659e",
  "/foley/pixel-sheet.wav?v=36c43a659e",
  "/foley/pixel-slam.wav?v=36c43a659e",
  "/foley/pixel-thud.wav?v=36c43a659e",
  "/foley/pixel-tick.wav?v=36c43a659e",
  "/foley/pixel-undo.wav?v=36c43a659e",
  "/foley/relay-clear.wav?v=36c43a659e",
  "/foley/relay-hold-loop.wav?v=36c43a659e",
  "/foley/relay-reject.wav?v=36c43a659e",
  "/foley/relay-sheet.wav?v=36c43a659e",
  "/foley/relay-slam.wav?v=36c43a659e",
  "/foley/relay-thud.wav?v=36c43a659e",
  "/foley/relay-tick.wav?v=36c43a659e",
  "/foley/relay-undo.wav?v=36c43a659e",
  "/foley/snap-clear.wav?v=36c43a659e",
  "/foley/snap-hold-loop.wav?v=36c43a659e",
  "/foley/snap-reject.wav?v=36c43a659e",
  "/foley/snap-sheet.wav?v=36c43a659e",
  "/foley/snap-slam.wav?v=36c43a659e",
  "/foley/snap-thud.wav?v=36c43a659e",
  "/foley/snap-tick.wav?v=36c43a659e",
  "/foley/snap-undo.wav?v=36c43a659e",
  "/foley/touch-clear.wav?v=36c43a659e",
  "/foley/touch-hold-loop.wav?v=36c43a659e",
  "/foley/touch-reject.wav?v=36c43a659e",
  "/foley/touch-sheet.wav?v=36c43a659e",
  "/foley/touch-slam.wav?v=36c43a659e",
  "/foley/touch-thud.wav?v=36c43a659e",
  "/foley/touch-tick.wav?v=36c43a659e",
  "/foley/touch-undo.wav?v=36c43a659e",
  "/foley/velvet-clear.wav?v=36c43a659e",
  "/foley/velvet-hold-loop.wav?v=36c43a659e",
  "/foley/velvet-reject.wav?v=36c43a659e",
  "/foley/velvet-sheet.wav?v=36c43a659e",
  "/foley/velvet-slam.wav?v=36c43a659e",
  "/foley/velvet-thud.wav?v=36c43a659e",
  "/foley/velvet-tick.wav?v=36c43a659e",
  "/foley/velvet-undo.wav?v=36c43a659e",
  "/voice/mc-approved-alt.wav?v=36c43a659e",
  "/voice/mc-approved-en.wav?v=36c43a659e",
  "/voice/mc-approved.wav?v=36c43a659e",
  "/voice/mc-ask.wav?v=36c43a659e",
  "/voice/mc-back.wav?v=36c43a659e",
  "/voice/mc-cancelled.wav?v=36c43a659e",
  "/voice/mc-card.wav?v=36c43a659e",
  "/voice/mc-check.wav?v=36c43a659e",
  "/voice/mc-checking.wav?v=36c43a659e",
  "/voice/mc-delivered.wav?v=36c43a659e",
  "/voice/mc-double.wav?v=36c43a659e",
  "/voice/mc-got-it.wav?v=36c43a659e",
  "/voice/mc-next.wav?v=36c43a659e",
  "/voice/mc-note.wav?v=36c43a659e",
  "/voice/mc-pyun.wav?v=36c43a659e",
  "/voice/mc-quick.wav?v=36c43a659e",
  "/voice/mc-received.wav?v=36c43a659e",
  "/voice/mc-restored.wav?v=36c43a659e",
  "/voice/mc-send-it.wav?v=36c43a659e",
  "/voice/mc-sending-alt.wav?v=36c43a659e",
  "/voice/mc-sending.wav?v=36c43a659e",
  "/voice/mc-sent-en.wav?v=36c43a659e",
  "/voice/mc-sent.wav?v=36c43a659e",
  "/voice/mc-shupa.wav?v=36c43a659e",
  "/voice/mc-shushu.wav?v=36c43a659e",
  "/voice/mc-tell.wav?v=36c43a659e",
  "/voice/mc-twirl.wav?v=36c43a659e",
  "/voice/mc-undo-en.wav?v=36c43a659e",
  "/voice/mc-undo.wav?v=36c43a659e",
  "/voice/se-brass.wav?v=36c43a659e",
  "/voice/se-coins.wav?v=36c43a659e",
  "/voice/se-doubletake.wav?v=36c43a659e",
  "/voice/se-drip.wav?v=36c43a659e",
  "/voice/se-fly.wav?v=36c43a659e",
  "/voice/se-launch.wav?v=36c43a659e",
  "/voice/se-mail.wav?v=36c43a659e",
  "/voice/se-pencil.wav?v=36c43a659e",
  "/voice/se-pips.wav?v=36c43a659e",
  "/voice/se-pizz.wav?v=36c43a659e",
  "/voice/se-receipt.wav?v=36c43a659e",
  "/voice/se-register.wav?v=36c43a659e",
  "/voice/se-rewind.wav?v=36c43a659e",
  "/voice/se-roll.wav?v=36c43a659e",
  "/voice/se-scratch.wav?v=36c43a659e",
  "/voice/se-sling.wav?v=36c43a659e",
  "/voice/se-spring.wav?v=36c43a659e",
  "/voice/se-stamp.wav?v=36c43a659e",
  "/voice/se-type.wav?v=36c43a659e"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=36c43a659e"')) throw Error("Version mismatch");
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
