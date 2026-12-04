// Runs in the browser. It saves the field screens so workers can reopen them offline.
// Requests that need the server still use the internet when available.
// This cache holds pages and assets. Visit drafts are stored separately in IndexedDB.
var CACHE = "src-field-v22";
var PRECACHE = [
    "/field/login",
    "/css/field.css?v=field-actions-2",
    "/images/shave-ice-mark.png",
    "/js/field.js?v=field-account-scope-1",
    "/manifest-field.json",
    "/icons/field-192.png",
    "/icons/field-512.png",
    "/icons/field-maskable-512.png"
];

self.addEventListener("install", function (event) {
    event.waitUntil(
        caches.open(CACHE).then(function (cache) {
            // A missing asset should not prevent the other field resources from being cached.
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

// Checks whether handle.
function shouldHandle(url) {
    return url.pathname.indexOf("/field") === 0 ||
        url.pathname === "/css/field.css" ||
        url.pathname === "/images/shave-ice-mark.png" ||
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
    // Let API calls reach the server. Use the cache only as a fallback for pages and assets.
    if (url.pathname.indexOf("/field/api/") === 0) {
        return;
    }
    event.respondWith(
        fetch(event.request).then(function (res) {
            // A login redirect must not replace the cached record page.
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
