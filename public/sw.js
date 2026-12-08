// SWIPEDECK service worker (asset version 6bf9e14cbb, generated from src/client/sw.template.js).
// - /api/* and /mcp are never cached or intercepted (decisions and MCP traffic must always hit the server).
// - Install precaches exact ?v=<asset version> URLs with { cache: "reload" } so HTTP max-age=300 cannot poison the cache.
// - Navigation/HTML and core app bundles (/dist/app.js, /styles.css, /skin-init.js) are network-first
//   (matching pathname regardless of ?v=...) so upgrades never pair fresh HTML with stale JS/CSS.
// - Static icons/manifest/media use stale-while-revalidate.
const CACHE = "swipedeck-6bf9e14cbb";
const SHELL = [
  "/favicon.svg?v=6bf9e14cbb",
  "/skin-init.js?v=6bf9e14cbb",
  "/styles.css?v=6bf9e14cbb",
  "/dist/app.js?v=6bf9e14cbb",
  "/manifest.webmanifest?v=6bf9e14cbb",
  "/icons/icon-192.png?v=6bf9e14cbb",
  "/icons/icon-512.png?v=6bf9e14cbb",
  // Tactile SFX bank (8 mastered cues) precached for offline zero-latency playback.
  "/sfx/tick.mp3?v=6bf9e14cbb",
  "/sfx/slam.mp3?v=6bf9e14cbb",
  "/sfx/reject.mp3?v=6bf9e14cbb",
  "/sfx/thud.mp3?v=6bf9e14cbb",
  "/sfx/undo.mp3?v=6bf9e14cbb",
  "/sfx/clear.mp3?v=6bf9e14cbb",
  "/sfx/hold-loop.mp3?v=6bf9e14cbb",
  "/sfx/sheet.mp3?v=6bf9e14cbb",
];
const NETWORK_FIRST_PATHS = new Set(["/", "/index.html", "/dist/app.js", "/styles.css", "/skin-init.js"]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        Promise.all(
          SHELL.map(async (url) => {
            const res = await fetch(new Request(url, { cache: "reload" }));
            if (res.ok) await cache.put(url, res);
          }),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/mcp") return; // never cache or intercept API / MCP traffic

  if (req.mode === "navigate" || NETWORK_FIRST_PATHS.has(url.pathname)) {
    const cacheKey = req.mode === "navigate" ? "/" : req;
    const netReq =
      req.mode === "navigate"
        ? new Request(req.url, { cache: "no-cache", credentials: "same-origin" })
        : new Request(req, { cache: "no-cache" });
    event.respondWith(
      fetch(netReq)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(cacheKey, copy));
          }
          return res;
        })
        .catch(() =>
          caches
            .match(cacheKey)
            .then((hit) => hit || (req.mode === "navigate" ? new Response("offline", { status: 503 }) : caches.match(url.pathname)))
            .then((hit) => hit || new Response("offline", { status: 503 })),
        ),
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      const net = fetch(req)
        .then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => hit);
      return hit || net;
    }),
  );
});
