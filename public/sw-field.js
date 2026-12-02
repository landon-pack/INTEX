var CACHE = "src-field-v8";
var PRECACHE = [
    "/field/login",
    "/css/field.css",
    "/js/field.js",
    "/manifest-field.json",
    "/icons/field-192.png",
    "/icons/field-512.png",
    "/icons/field-maskable-512.png"
];

self.addEventListener("install", function (event) {
    event.waitUntil(
        caches.open(CACHE).then(function (cache) {
            return Promise.all(PRECACHE.map(function (url) {
                return cache.add(url).catch(function () {
                    return null;
                });
            }));
        }).then(function () {
            return self.skipWaiting();
        })
    );
});

self.addEventListener("activate", function (event) {
    event.waitUntil(
        caches.keys().then(function (keys) {
            return Promise.all(keys.map(function (key) {
                if (key !== CACHE) {
                    return caches.delete(key);
                }
                return null;
            }));
        }).then(function () {
            return self.clients.claim();
        })
    );
});

function shouldHandle(url) {
    return url.pathname.indexOf("/field") === 0 ||
        url.pathname === "/css/field.css" ||
        url.pathname === "/js/field.js" ||
        url.pathname === "/manifest-field.json";
}

self.addEventListener("fetch", function (event) {
    var url = new URL(event.request.url);
    if (event.request.method !== "GET") {
        return;
    }
    if (!shouldHandle(url)) {
        return;
    }
    if (url.pathname.indexOf("/field/api/") === 0) {
        return;
    }
    event.respondWith(
        fetch(event.request).then(function (res) {
            if (res && res.ok && !res.redirected) {
                var copy = res.clone();
                caches.open(CACHE).then(function (cache) {
                    cache.put(event.request, copy);
                });
            }
            return res;
        }).catch(function () {
            return caches.match(event.request);
        })
    );
});
