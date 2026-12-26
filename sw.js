// 앱으로 설치했을 때 쓰는 서비스 워커.
// 화면 파일은 늘 인터넷에서 새로 받고(고친 내용이 바로 보이게), 끊겼을 때만 저장해 둔 것을 쓴다. 시세(/api, 비트겟)는 건드리지 않는다.
const CACHE = "bgchart-1";
const LIB = "https://unpkg.com/lightweight-charts@4.2.0/dist/lightweight-charts.standalone.production.js";
const SHELL = ["./", "manifest.webmanifest", "icon-192.png"];

self.addEventListener("install", e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => Promise.all([
    ...SHELL.map(u => c.add(u).catch(() => {})),
    fetch(LIB, { mode: "no-cors" }).then(r => c.put(LIB, r)).catch(() => {}),
  ])));
});
self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("bgchart-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (u.href === LIB) {   // 버전이 고정된 라이브러리는 저장해 둔 것부터
    e.respondWith(caches.match(LIB).then(r => r || fetch(e.request)));
    return;
  }
  if (u.origin !== location.origin || !u.href.startsWith(self.registration.scope) || u.pathname.includes("/api/")) return;
  const key = e.request.mode === "navigate" ? "./" : e.request;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(key, copy)); }
    return r;
  }).catch(() => caches.match(key).then(r => r || Response.error())));
});

self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then(cs => cs.length ? cs[0].focus() : self.clients.openWindow("./")));
});
