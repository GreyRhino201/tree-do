const cacheName = "tree-do-shell-v40";
const shell = ["./", "./index.html", "./style.css", "./theme.js", "./quick-entry.js", "./app.js", "./drag.js", "./schedule.js", "./google.js", "./family.js", "./vendor/auth.js", "./manifest.webmanifest",
  "./icon-180.png", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    // Populate the entire new cache before replacing the active worker.
    await cache.addAll(shell.map(path => new Request(new URL(path, self.registration.scope), {
      cache: "reload"
    })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith("tree-do-shell-") && key !== cacheName)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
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

self.addEventListener("push", event => {
  const { message, id } = event.data.json();
  event.waitUntil(self.registration.showNotification("Tree Do", {
    body: message, tag: id, icon: "./icon-192.png"
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window" });
    const existing = windows.find(client => client.url.startsWith(self.registration.scope));
    if (existing) return existing.focus();
    return self.clients.openWindow(self.registration.scope);
  })());
});
