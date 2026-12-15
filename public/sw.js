// SWIPEDECK service worker (asset version 98b0cc84af).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-98b0cc84af";
const SHELL = [
  "/favicon.svg?v=98b0cc84af",
  "/skin-init.js?v=98b0cc84af",
  "/styles.css?v=98b0cc84af",
  "/dist/app.js?v=98b0cc84af",
  "/manifest.webmanifest?v=98b0cc84af",
  "/icons/icon-192.png?v=98b0cc84af",
  "/icons/icon-512.png?v=98b0cc84af",
  "/icons/icon-maskable-192.png?v=98b0cc84af",
  "/icons/icon-maskable-512.png?v=98b0cc84af",
  "/sfx/tick.mp3?v=98b0cc84af",
  "/sfx/slam.mp3?v=98b0cc84af",
  "/sfx/reject.mp3?v=98b0cc84af",
  "/sfx/thud.mp3?v=98b0cc84af",
  "/sfx/undo.mp3?v=98b0cc84af",
  "/sfx/clear.mp3?v=98b0cc84af",
  "/sfx/hold-loop.mp3?v=98b0cc84af",
  "/sfx/sheet.mp3?v=98b0cc84af",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=98b0cc84af",
  "/foley/chord-hold-loop.wav?v=98b0cc84af",
  "/foley/chord-reject.wav?v=98b0cc84af",
  "/foley/chord-sheet.wav?v=98b0cc84af",
  "/foley/chord-slam.wav?v=98b0cc84af",
  "/foley/chord-thud.wav?v=98b0cc84af",
  "/foley/chord-tick.wav?v=98b0cc84af",
  "/foley/chord-undo.wav?v=98b0cc84af",
  "/foley/keys-clear.wav?v=98b0cc84af",
  "/foley/keys-hold-loop.wav?v=98b0cc84af",
  "/foley/keys-reject.wav?v=98b0cc84af",
  "/foley/keys-sheet.wav?v=98b0cc84af",
  "/foley/keys-slam.wav?v=98b0cc84af",
  "/foley/keys-thud.wav?v=98b0cc84af",
  "/foley/keys-tick.wav?v=98b0cc84af",
  "/foley/keys-undo.wav?v=98b0cc84af",
  "/foley/nocturne-clear.wav?v=98b0cc84af",
  "/foley/nocturne-hold-loop.wav?v=98b0cc84af",
  "/foley/nocturne-reject.wav?v=98b0cc84af",
  "/foley/nocturne-sheet.wav?v=98b0cc84af",
  "/foley/nocturne-slam.wav?v=98b0cc84af",
  "/foley/nocturne-thud.wav?v=98b0cc84af",
  "/foley/nocturne-tick.wav?v=98b0cc84af",
  "/foley/nocturne-undo.wav?v=98b0cc84af",
  "/foley/pearl-clear.wav?v=98b0cc84af",
  "/foley/pearl-hold-loop.wav?v=98b0cc84af",
  "/foley/pearl-reject.wav?v=98b0cc84af",
  "/foley/pearl-sheet.wav?v=98b0cc84af",
  "/foley/pearl-slam.wav?v=98b0cc84af",
  "/foley/pearl-thud.wav?v=98b0cc84af",
  "/foley/pearl-tick.wav?v=98b0cc84af",
  "/foley/pearl-undo.wav?v=98b0cc84af",
  "/foley/phase-clear.wav?v=98b0cc84af",
  "/foley/phase-hold-loop.wav?v=98b0cc84af",
  "/foley/phase-reject.wav?v=98b0cc84af",
  "/foley/phase-sheet.wav?v=98b0cc84af",
  "/foley/phase-slam.wav?v=98b0cc84af",
  "/foley/phase-thud.wav?v=98b0cc84af",
  "/foley/phase-tick.wav?v=98b0cc84af",
  "/foley/phase-undo.wav?v=98b0cc84af",
  "/foley/pixel-clear.wav?v=98b0cc84af",
  "/foley/pixel-hold-loop.wav?v=98b0cc84af",
  "/foley/pixel-reject.wav?v=98b0cc84af",
  "/foley/pixel-sheet.wav?v=98b0cc84af",
  "/foley/pixel-slam.wav?v=98b0cc84af",
  "/foley/pixel-thud.wav?v=98b0cc84af",
  "/foley/pixel-tick.wav?v=98b0cc84af",
  "/foley/pixel-undo.wav?v=98b0cc84af",
  "/foley/relay-clear.wav?v=98b0cc84af",
  "/foley/relay-hold-loop.wav?v=98b0cc84af",
  "/foley/relay-reject.wav?v=98b0cc84af",
  "/foley/relay-sheet.wav?v=98b0cc84af",
  "/foley/relay-slam.wav?v=98b0cc84af",
  "/foley/relay-thud.wav?v=98b0cc84af",
  "/foley/relay-tick.wav?v=98b0cc84af",
  "/foley/relay-undo.wav?v=98b0cc84af",
  "/foley/snap-clear.wav?v=98b0cc84af",
  "/foley/snap-hold-loop.wav?v=98b0cc84af",
  "/foley/snap-reject.wav?v=98b0cc84af",
  "/foley/snap-sheet.wav?v=98b0cc84af",
  "/foley/snap-slam.wav?v=98b0cc84af",
  "/foley/snap-thud.wav?v=98b0cc84af",
  "/foley/snap-tick.wav?v=98b0cc84af",
  "/foley/snap-undo.wav?v=98b0cc84af",
  "/foley/touch-clear.wav?v=98b0cc84af",
  "/foley/touch-hold-loop.wav?v=98b0cc84af",
  "/foley/touch-reject.wav?v=98b0cc84af",
  "/foley/touch-sheet.wav?v=98b0cc84af",
  "/foley/touch-slam.wav?v=98b0cc84af",
  "/foley/touch-thud.wav?v=98b0cc84af",
  "/foley/touch-tick.wav?v=98b0cc84af",
  "/foley/touch-undo.wav?v=98b0cc84af",
  "/foley/velvet-clear.wav?v=98b0cc84af",
  "/foley/velvet-hold-loop.wav?v=98b0cc84af",
  "/foley/velvet-reject.wav?v=98b0cc84af",
  "/foley/velvet-sheet.wav?v=98b0cc84af",
  "/foley/velvet-slam.wav?v=98b0cc84af",
  "/foley/velvet-thud.wav?v=98b0cc84af",
  "/foley/velvet-tick.wav?v=98b0cc84af",
  "/foley/velvet-undo.wav?v=98b0cc84af",
  "/voice/mc-approved-alt.wav?v=98b0cc84af",
  "/voice/mc-approved-en.wav?v=98b0cc84af",
  "/voice/mc-approved.wav?v=98b0cc84af",
  "/voice/mc-ask.wav?v=98b0cc84af",
  "/voice/mc-back.wav?v=98b0cc84af",
  "/voice/mc-cancelled.wav?v=98b0cc84af",
  "/voice/mc-card.wav?v=98b0cc84af",
  "/voice/mc-check.wav?v=98b0cc84af",
  "/voice/mc-checking.wav?v=98b0cc84af",
  "/voice/mc-delivered.wav?v=98b0cc84af",
  "/voice/mc-double.wav?v=98b0cc84af",
  "/voice/mc-got-it.wav?v=98b0cc84af",
  "/voice/mc-next.wav?v=98b0cc84af",
  "/voice/mc-note.wav?v=98b0cc84af",
  "/voice/mc-pyun.wav?v=98b0cc84af",
  "/voice/mc-quick.wav?v=98b0cc84af",
  "/voice/mc-received.wav?v=98b0cc84af",
  "/voice/mc-restored.wav?v=98b0cc84af",
  "/voice/mc-send-it.wav?v=98b0cc84af",
  "/voice/mc-sending-alt.wav?v=98b0cc84af",
  "/voice/mc-sending.wav?v=98b0cc84af",
  "/voice/mc-sent-en.wav?v=98b0cc84af",
  "/voice/mc-sent.wav?v=98b0cc84af",
  "/voice/mc-shupa.wav?v=98b0cc84af",
  "/voice/mc-shushu.wav?v=98b0cc84af",
  "/voice/mc-tell.wav?v=98b0cc84af",
  "/voice/mc-twirl.wav?v=98b0cc84af",
  "/voice/mc-undo-en.wav?v=98b0cc84af",
  "/voice/mc-undo.wav?v=98b0cc84af",
  "/voice/se-brass.wav?v=98b0cc84af",
  "/voice/se-coins.wav?v=98b0cc84af",
  "/voice/se-doubletake.wav?v=98b0cc84af",
  "/voice/se-drip.wav?v=98b0cc84af",
  "/voice/se-fly.wav?v=98b0cc84af",
  "/voice/se-launch.wav?v=98b0cc84af",
  "/voice/se-mail.wav?v=98b0cc84af",
  "/voice/se-pencil.wav?v=98b0cc84af",
  "/voice/se-pips.wav?v=98b0cc84af",
  "/voice/se-pizz.wav?v=98b0cc84af",
  "/voice/se-receipt.wav?v=98b0cc84af",
  "/voice/se-register.wav?v=98b0cc84af",
  "/voice/se-rewind.wav?v=98b0cc84af",
  "/voice/se-roll.wav?v=98b0cc84af",
  "/voice/se-scratch.wav?v=98b0cc84af",
  "/voice/se-sling.wav?v=98b0cc84af",
  "/voice/se-spring.wav?v=98b0cc84af",
  "/voice/se-stamp.wav?v=98b0cc84af",
  "/voice/se-type.wav?v=98b0cc84af"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=98b0cc84af"')) throw Error("Version mismatch");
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
