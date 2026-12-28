const CACHE_NAME = "landguard3-v3.0";
const CORE_ASSETS = [
  "/",
  "/static/css/styles.css",
  "/static/js/i18n.js",
  "/static/js/pdf.js",
  "/static/js/app.js",
  "/static/vendor/maplibre-gl.js",
  "/static/vendor/maplibre-gl.css",
  "/static/vendor/lucide.min.js",
  "/static/vendor/chart.umd.min.js",
  "/static/vendor/jspdf.umd.min.js",
  "/static/vendor/jspdf.plugin.autotable.min.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS).catch(() => {}))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET") return;
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(
      fetch(event.request)
        .then((resp) => {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone)).catch(() => {});
          return resp;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request).catch(() => cached))
  );
});
