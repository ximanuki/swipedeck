// SWIPEDECK service worker (asset version 27c6aa3e4c).
// Store one version-matched, credential-free app shell. Requests for live
// data, private media and unrelated pages must always go to their server.
const CACHE = "swipedeck-27c6aa3e4c";
const SHELL = [
  "/favicon.svg?v=27c6aa3e4c",
  "/skin-init.js?v=27c6aa3e4c",
  "/styles.css?v=27c6aa3e4c",
  "/dist/app.js?v=27c6aa3e4c",
  "/manifest.webmanifest?v=27c6aa3e4c",
  "/icons/icon-192.png?v=27c6aa3e4c",
  "/icons/icon-512.png?v=27c6aa3e4c",
  "/icons/icon-maskable-192.png?v=27c6aa3e4c",
  "/icons/icon-maskable-512.png?v=27c6aa3e4c",
  "/sfx/tick.mp3?v=27c6aa3e4c",
  "/sfx/slam.mp3?v=27c6aa3e4c",
  "/sfx/reject.mp3?v=27c6aa3e4c",
  "/sfx/thud.mp3?v=27c6aa3e4c",
  "/sfx/undo.mp3?v=27c6aa3e4c",
  "/sfx/clear.mp3?v=27c6aa3e4c",
  "/sfx/hold-loop.mp3?v=27c6aa3e4c",
  "/sfx/sheet.mp3?v=27c6aa3e4c",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);
const STATIC_ASSETS = new Set([...SHELL, ...[
  "/foley/chord-clear.wav?v=27c6aa3e4c",
  "/foley/chord-hold-loop.wav?v=27c6aa3e4c",
  "/foley/chord-reject.wav?v=27c6aa3e4c",
  "/foley/chord-sheet.wav?v=27c6aa3e4c",
  "/foley/chord-slam.wav?v=27c6aa3e4c",
  "/foley/chord-thud.wav?v=27c6aa3e4c",
  "/foley/chord-tick.wav?v=27c6aa3e4c",
  "/foley/chord-undo.wav?v=27c6aa3e4c",
  "/foley/keys-clear.wav?v=27c6aa3e4c",
  "/foley/keys-hold-loop.wav?v=27c6aa3e4c",
  "/foley/keys-reject.wav?v=27c6aa3e4c",
  "/foley/keys-sheet.wav?v=27c6aa3e4c",
  "/foley/keys-slam.wav?v=27c6aa3e4c",
  "/foley/keys-thud.wav?v=27c6aa3e4c",
  "/foley/keys-tick.wav?v=27c6aa3e4c",
  "/foley/keys-undo.wav?v=27c6aa3e4c",
  "/foley/nocturne-clear.wav?v=27c6aa3e4c",
  "/foley/nocturne-hold-loop.wav?v=27c6aa3e4c",
  "/foley/nocturne-reject.wav?v=27c6aa3e4c",
  "/foley/nocturne-sheet.wav?v=27c6aa3e4c",
  "/foley/nocturne-slam.wav?v=27c6aa3e4c",
  "/foley/nocturne-thud.wav?v=27c6aa3e4c",
  "/foley/nocturne-tick.wav?v=27c6aa3e4c",
  "/foley/nocturne-undo.wav?v=27c6aa3e4c",
  "/foley/pearl-clear.wav?v=27c6aa3e4c",
  "/foley/pearl-hold-loop.wav?v=27c6aa3e4c",
  "/foley/pearl-reject.wav?v=27c6aa3e4c",
  "/foley/pearl-sheet.wav?v=27c6aa3e4c",
  "/foley/pearl-slam.wav?v=27c6aa3e4c",
  "/foley/pearl-thud.wav?v=27c6aa3e4c",
  "/foley/pearl-tick.wav?v=27c6aa3e4c",
  "/foley/pearl-undo.wav?v=27c6aa3e4c",
  "/foley/phase-clear.wav?v=27c6aa3e4c",
  "/foley/phase-hold-loop.wav?v=27c6aa3e4c",
  "/foley/phase-reject.wav?v=27c6aa3e4c",
  "/foley/phase-sheet.wav?v=27c6aa3e4c",
  "/foley/phase-slam.wav?v=27c6aa3e4c",
  "/foley/phase-thud.wav?v=27c6aa3e4c",
  "/foley/phase-tick.wav?v=27c6aa3e4c",
  "/foley/phase-undo.wav?v=27c6aa3e4c",
  "/foley/pixel-clear.wav?v=27c6aa3e4c",
  "/foley/pixel-hold-loop.wav?v=27c6aa3e4c",
  "/foley/pixel-reject.wav?v=27c6aa3e4c",
  "/foley/pixel-sheet.wav?v=27c6aa3e4c",
  "/foley/pixel-slam.wav?v=27c6aa3e4c",
  "/foley/pixel-thud.wav?v=27c6aa3e4c",
  "/foley/pixel-tick.wav?v=27c6aa3e4c",
  "/foley/pixel-undo.wav?v=27c6aa3e4c",
  "/foley/relay-clear.wav?v=27c6aa3e4c",
  "/foley/relay-hold-loop.wav?v=27c6aa3e4c",
  "/foley/relay-reject.wav?v=27c6aa3e4c",
  "/foley/relay-sheet.wav?v=27c6aa3e4c",
  "/foley/relay-slam.wav?v=27c6aa3e4c",
  "/foley/relay-thud.wav?v=27c6aa3e4c",
  "/foley/relay-tick.wav?v=27c6aa3e4c",
  "/foley/relay-undo.wav?v=27c6aa3e4c",
  "/foley/snap-clear.wav?v=27c6aa3e4c",
  "/foley/snap-hold-loop.wav?v=27c6aa3e4c",
  "/foley/snap-reject.wav?v=27c6aa3e4c",
  "/foley/snap-sheet.wav?v=27c6aa3e4c",
  "/foley/snap-slam.wav?v=27c6aa3e4c",
  "/foley/snap-thud.wav?v=27c6aa3e4c",
  "/foley/snap-tick.wav?v=27c6aa3e4c",
  "/foley/snap-undo.wav?v=27c6aa3e4c",
  "/foley/touch-clear.wav?v=27c6aa3e4c",
  "/foley/touch-hold-loop.wav?v=27c6aa3e4c",
  "/foley/touch-reject.wav?v=27c6aa3e4c",
  "/foley/touch-sheet.wav?v=27c6aa3e4c",
  "/foley/touch-slam.wav?v=27c6aa3e4c",
  "/foley/touch-thud.wav?v=27c6aa3e4c",
  "/foley/touch-tick.wav?v=27c6aa3e4c",
  "/foley/touch-undo.wav?v=27c6aa3e4c",
  "/foley/velvet-clear.wav?v=27c6aa3e4c",
  "/foley/velvet-hold-loop.wav?v=27c6aa3e4c",
  "/foley/velvet-reject.wav?v=27c6aa3e4c",
  "/foley/velvet-sheet.wav?v=27c6aa3e4c",
  "/foley/velvet-slam.wav?v=27c6aa3e4c",
  "/foley/velvet-thud.wav?v=27c6aa3e4c",
  "/foley/velvet-tick.wav?v=27c6aa3e4c",
  "/foley/velvet-undo.wav?v=27c6aa3e4c",
  "/voice/mc-approved-alt.wav?v=27c6aa3e4c",
  "/voice/mc-approved-en.wav?v=27c6aa3e4c",
  "/voice/mc-approved.wav?v=27c6aa3e4c",
  "/voice/mc-ask.wav?v=27c6aa3e4c",
  "/voice/mc-back.wav?v=27c6aa3e4c",
  "/voice/mc-cancelled.wav?v=27c6aa3e4c",
  "/voice/mc-card.wav?v=27c6aa3e4c",
  "/voice/mc-check.wav?v=27c6aa3e4c",
  "/voice/mc-checking.wav?v=27c6aa3e4c",
  "/voice/mc-delivered.wav?v=27c6aa3e4c",
  "/voice/mc-double.wav?v=27c6aa3e4c",
  "/voice/mc-got-it.wav?v=27c6aa3e4c",
  "/voice/mc-next.wav?v=27c6aa3e4c",
  "/voice/mc-note.wav?v=27c6aa3e4c",
  "/voice/mc-pyun.wav?v=27c6aa3e4c",
  "/voice/mc-quick.wav?v=27c6aa3e4c",
  "/voice/mc-received.wav?v=27c6aa3e4c",
  "/voice/mc-restored.wav?v=27c6aa3e4c",
  "/voice/mc-send-it.wav?v=27c6aa3e4c",
  "/voice/mc-sending-alt.wav?v=27c6aa3e4c",
  "/voice/mc-sending.wav?v=27c6aa3e4c",
  "/voice/mc-sent-en.wav?v=27c6aa3e4c",
  "/voice/mc-sent.wav?v=27c6aa3e4c",
  "/voice/mc-shupa.wav?v=27c6aa3e4c",
  "/voice/mc-shushu.wav?v=27c6aa3e4c",
  "/voice/mc-tell.wav?v=27c6aa3e4c",
  "/voice/mc-twirl.wav?v=27c6aa3e4c",
  "/voice/mc-undo-en.wav?v=27c6aa3e4c",
  "/voice/mc-undo.wav?v=27c6aa3e4c",
  "/voice/se-brass.wav?v=27c6aa3e4c",
  "/voice/se-coins.wav?v=27c6aa3e4c",
  "/voice/se-doubletake.wav?v=27c6aa3e4c",
  "/voice/se-drip.wav?v=27c6aa3e4c",
  "/voice/se-fly.wav?v=27c6aa3e4c",
  "/voice/se-launch.wav?v=27c6aa3e4c",
  "/voice/se-mail.wav?v=27c6aa3e4c",
  "/voice/se-pencil.wav?v=27c6aa3e4c",
  "/voice/se-pips.wav?v=27c6aa3e4c",
  "/voice/se-pizz.wav?v=27c6aa3e4c",
  "/voice/se-receipt.wav?v=27c6aa3e4c",
  "/voice/se-register.wav?v=27c6aa3e4c",
  "/voice/se-rewind.wav?v=27c6aa3e4c",
  "/voice/se-roll.wav?v=27c6aa3e4c",
  "/voice/se-scratch.wav?v=27c6aa3e4c",
  "/voice/se-sling.wav?v=27c6aa3e4c",
  "/voice/se-spring.wav?v=27c6aa3e4c",
  "/voice/se-stamp.wav?v=27c6aa3e4c",
  "/voice/se-type.wav?v=27c6aa3e4c"
]]);

async function cacheOfflinePage(cache) {
  const res = await fetch("/", { cache: "no-store" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) throw Error("Missing shell");
  const html = await res.text();
  if (!html.includes('src="/dist/app.js?v=27c6aa3e4c"')) throw Error("Version mismatch");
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
