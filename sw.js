// 通信なしで起動するための控え。ファイルを変えて公開するときは VERSION も変える
const PREFIX = "textmemo-";
const VERSION = PREFIX + "0.6.3";
const FILES = [
  "./", "style.css", "manifest.webmanifest",
  "js/app.js", "js/changes.js", "js/code.js", "js/jsx.js", "js/csv.js", "js/files.js", "js/history.js", "js/lines.js", "js/search.js", "js/search-client.js", "js/search-worker.js", "js/store.js",
  "vendor/highlight.js", "vendor/highlight-dart.js", "vendor/highlight-dos.js", "vendor/highlight-powershell.js", "vendor/highlight-vbscript.js",
  "vendor/marked.js", "vendor/papaparse.js", "vendor/purify.js",
  "icons/favicon.svg", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))));
});
self.addEventListener("activate", (e) => {
  // 同じ住所で公開している別アプリの控えは消さない
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener("message", (e) => {
  if (e.data === "update") self.skipWaiting();
});
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    caches.open(VERSION).then(async (c) => {
      const hit = await c.match(e.request.mode === "navigate" ? "./" : e.request, { ignoreSearch: true });
      return hit ?? fetch(e.request);
    }),
  );
});
