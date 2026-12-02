const cacheName = "tree-do-shell-v11";
const shell = ["./", "./index.html", "./style.css", "./app.js", "./manifest.webmanifest",
  "./icon-180.png", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith("tree-do-shell-") && key !== cacheName)
    .map(key => caches.delete(key)))));
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  const scope = self.registration.scope;
  if (!url.href.startsWith(scope)) return;
  if (event.request.mode === "navigate") {
    event.respondWith(caches.open(cacheName).then(async cache =>
      await cache.match("./") || fetch(event.request)));
  } else if (shell.some(path => new URL(path, scope).href === url.href)) {
    event.respondWith(caches.open(cacheName).then(async cache =>
      await cache.match(event.request) || fetch(event.request)));
  }
});
