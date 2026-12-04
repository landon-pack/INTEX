// Keeps field visits on the device until sync and tracks the server review state separately.
(function () {
    var LEGACY_DB_NAME = "src-field";
    var STAFF_SCOPE = document.body && document.body.getAttribute("data-field-staff-id") || "";
    var DB_NAME = /^\d+$/.test(STAFF_SCOPE) ? "src-field-staff-" + STAFF_SCOPE : "src-field-unauthenticated";
    var STORE = "entries";
    var photosDraft = [];
    var keptPhotos = [];
    var geo = { latitude: null, longitude: null };
    var geoSelected = false;
    var gpsPlaceName = null;
    var syncing = false;
    var syncPromise = Promise.resolve();
    var officeRefreshInProgress = false;
    var officeRefreshPromise = null;
    var editingId = "";
    var formLocked = false;
    var loadedEntry = null;
    var MAX_PHOTO_BYTES = 5 * 1024 * 1024;
    var photoProcessing = 0;
    var googleMapsLoader = null;

    // Assign the visit ID before going online so a retry can refer to the same visit.
    function newId() {
        if (typeof crypto !== "undefined" && crypto.randomUUID) {
            return crypto.randomUUID();
        }
        return "id-" + Date.now() + "-" + Math.random().toString(16).slice(2);
    }

    // Handles today str.
    function todayStr() {
        var d = new Date();
        var m = String(d.getMonth() + 1);
        var day = String(d.getDate());
        if (m.length < 2) {
            m = "0" + m;
        }
        if (day.length < 2) {
            day = "0" + day;
        }
        return d.getFullYear() + "-" + m + "-" + day;
    }

    // IndexedDB keeps drafts and photo blobs available after a reload or loss of signal.
    // Open the device database where drafts and pending photos remain available without a connection.
    function openDbNamed(name) {
        return new Promise(function (resolve, reject) {
            var req = indexedDB.open(name, 1);
            req.onupgradeneeded = function () {
                if (!req.result.objectStoreNames.contains(STORE)) {
                    req.result.createObjectStore(STORE, { keyPath: "client_id" });
                }
            };
            req.onsuccess = function () {
                resolve(req.result);
            };
            req.onerror = function () {
                reject(req.error);
            };
        });
    }

    function openDb() {
        return openDbNamed(DB_NAME);
    }

    // Use one IndexedDB transaction per operation against the visit store.
    function withStore(mode, fn) {
        return openDb().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE, mode);
                var store = tx.objectStore(STORE);
                var result = fn(store);
                tx.oncomplete = function () {
                    db.close();
                    resolve(result);
                };
                tx.onerror = function () {
                    db.close();
                    reject(tx.error);
                };
            });
        });
    }

    // Handles put entry.
    function putEntry(entry) {
        if (STAFF_SCOPE) entry.owner_staff_id = STAFF_SCOPE;
        return withStore("readwrite", function (store) {
            store.put(entry);
        });
    }

    // Deletes entry.
    function deleteEntry(clientId) {
        return withStore("readwrite", function (store) {
            store.delete(clientId);
        });
    }

    // Checks whether cleared from log.
    function isClearedFromLog(row) {
        var status = row && row.review_status;
        return status === "approved" || status === "rejected" || (row && row.send_status === "locked");
    }

    function allEntriesFrom(name) {
        return openDbNamed(name).then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE, "readonly");
                var req = tx.objectStore(STORE).getAll();
                req.onsuccess = function () {
                    resolve(req.result || []);
                };
                req.onerror = function () {
                    reject(req.error);
                };
                tx.oncomplete = function () { db.close(); };
                tx.onerror = function () { db.close(); };
            });
        });
    }

    // Handles all entries.
    function allEntries() {
        return allEntriesFrom(DB_NAME).then(function (rows) {
            return rows.filter(function (row) { return String(row.owner_staff_id || "") === String(STAFF_SCOPE); });
        });
    }

    // Returns entry.
    function getEntry(clientId) {
        return openDb().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE, "readonly");
                var req = tx.objectStore(STORE).get(clientId);
                req.onsuccess = function () {
                    resolve(req.result || null);
                };
                req.onerror = function () {
                    reject(req.error);
                };
            });
        });
    }

    // Reads catalog.
    function readCatalog(listId) {
        var list = document.getElementById(listId);
        var items = [];
        var rows;
        var i;
        if (!list) {
            return items;
        }
        rows = list.querySelectorAll("li");
        for (i = 0; i < rows.length; i += 1) {
            items.push({
                id: numOrNull(rows[i].getAttribute("data-id")),
                name: String(rows[i].textContent || "").trim(),
                latitude: numOrNull(rows[i].getAttribute("data-latitude")),
                longitude: numOrNull(rows[i].getAttribute("data-longitude"))
            });
        }
        return items;
    }

    // Finds catalog choices that match the text entered by the field worker.
    function matchCatalog(items, typed) {
        var name = String(typed || "").trim().toLowerCase();
        var i;
        if (!name) {
            return null;
        }
        for (i = 0; i < items.length; i += 1) {
            if (items[i].name.toLowerCase() === name) {
                return items[i].id;
            }
        }
        return null;
    }

    // Finds the closest known place to the supplied coordinates.
    function nearestPlace(items, latitude, longitude, maxDistanceKm) {
        var best = null;
        var bestDistance = Infinity;
        var latRadians = latitude * Math.PI / 180;
        var i;
        var dLat;
        var dLng;
        var a;
        var distance;
        for (i = 0; i < items.length; i += 1) {
            if (items[i].latitude == null || items[i].longitude == null) {
                continue;
            }
            dLat = (items[i].latitude - latitude) * Math.PI / 180;
            dLng = (items[i].longitude - longitude) * Math.PI / 180;
            a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(latRadians) * Math.cos(items[i].latitude * Math.PI / 180)
                * Math.sin(dLng / 2) * Math.sin(dLng / 2);
            a = Math.min(1, Math.max(0, a));
            distance = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
            if (distance < bestDistance) {
                best = items[i];
                bestDistance = distance;
            }
        }
        return bestDistance <= (maxDistanceKm == null ? 30 : maxDistanceKm) ? best : null;
    }

    // Loads google maps.
    function loadGoogleMaps() {
        if (window.google && window.google.maps && window.google.maps.Geocoder) {
            return Promise.resolve();
        }
        if (googleMapsLoader) {
            return googleMapsLoader;
        }
        var keyMeta = document.querySelector('meta[name="google-maps-api-key"]');
        var key = keyMeta ? String(keyMeta.content || "").trim() : "";
        if (!key) {
            return Promise.reject(new Error("geocoding_unavailable"));
        }
        googleMapsLoader = new Promise(function (resolve, reject) {
            var callbackName = "srcFieldGoogleMapsReady";
            var script = document.createElement("script");
            window[callbackName] = function () {
                delete window[callbackName];
                if (window.google && window.google.maps && window.google.maps.Geocoder) {
                    resolve();
                } else {
                    reject(new Error("geocoding_unavailable"));
                }
            };
            script.async = true;
            script.onerror = function () {
                delete window[callbackName];
                googleMapsLoader = null;
                reject(new Error("geocoding_unavailable"));
            };
            script.src = "https://maps.googleapis.com/maps/api/js?key=" + encodeURIComponent(key)
                + "&callback=" + callbackName + "&loading=async";
            document.head.appendChild(script);
        });
        return googleMapsLoader;
    }

    // Extracts the city name from a geocoding address.
    function cityFromAddress(results) {
        var wanted = ["locality", "postal_town", "sublocality_level_1", "administrative_area_level_3", "administrative_area_level_2", "administrative_area_level_1"];
        var i;
        var j;
        var components;
        for (i = 0; i < results.length; i += 1) {
            components = results[i].address_components || [];
            for (j = 0; j < wanted.length; j += 1) {
                var match = components.find(function (component) {
                    return (component.types || []).indexOf(wanted[j]) !== -1;
                });
                if (match && match.long_name) {
                    return match.long_name;
                }
            }
        }
        if (results.length && results[0].formatted_address) {
            var first = String(results[0].formatted_address).split(",")[0].trim();
            if (first && first.toLowerCase() !== "solomon islands") return first;
        }
        return "";
    }

    // Handles reverse geocode city.
    function reverseGeocodeCity(latitude, longitude) {
        return loadGoogleMaps().then(function () {
            return new Promise(function (resolve, reject) {
                var geocoder = new window.google.maps.Geocoder();
                geocoder.geocode({ location: { lat: latitude, lng: longitude } }, function (results, status) {
                    var city;
                    if (status !== "OK" || !results || !results.length) {
                        reject(new Error("geocoding_failed"));
                        return;
                    }
                    city = cityFromAddress(results);
                    if (!city) {
                        reject(new Error("city_not_found"));
                        return;
                    }
                    resolve(city);
                });
            });
        });
    }

    // Scores a catalog choice against the entered search text.
    function rankMatch(name, query) {
        var n = name.toLowerCase();
        var q = String(query || "").trim().toLowerCase();
        if (!q) {
            return 1;
        }
        if (n.indexOf(q) === 0) {
            return 0;
        }
        if (n.indexOf(q) !== -1) {
            return 1;
        }
        return -1;
    }

    // Connects a catalog-backed text field to its suggestion list and selection behavior.
    function setupCombo(inputId, catalogId, suggestId) {
        var input = document.getElementById(inputId);
        var suggest = document.getElementById(suggestId);
        var catalog = readCatalog(catalogId);
        // Hides.
        function hide() {
            if (!suggest) {
                return;
            }
            suggest.hidden = true;
            suggest.innerHTML = "";
        }
        // Shows.
        function show(filter) {
            var ranked = [];
            var i;
            var item;
            var rank;
            var li;
            var btn;
            if (!suggest) {
                return;
            }
            suggest.innerHTML = "";
            for (i = 0; i < catalog.length; i += 1) {
                item = catalog[i];
                rank = rankMatch(item.name, filter);
                if (rank === -1) {
                    continue;
                }
                ranked.push({ item: item, rank: rank });
            }
            ranked.sort(function (a, b) {
                if (a.rank === b.rank) {
                    return a.item.name.localeCompare(b.item.name);
                }
                return a.rank - b.rank;
            });
            for (i = 0; i < ranked.length; i += 1) {
                item = ranked[i].item;
                li = document.createElement("li");
                btn = document.createElement("button");
                btn.type = "button";
                btn.textContent = item.name;
                btn.addEventListener("pointerdown", function (picked) {
                    return function (event) {
                        event.preventDefault();
                        input.value = picked;
                        input.dispatchEvent(new Event("input", { bubbles: true }));
                        hide();
                    };
                }(item.name));
                li.appendChild(btn);
                suggest.appendChild(li);
            }
            suggest.hidden = ranked.length === 0;
        }
        if (!input || !suggest) {
            return catalog;
        }
        input.addEventListener("focus", function () {
            show(input.value);
        });
        input.addEventListener("input", function () {
            show(input.value);
        });
        document.addEventListener("pointerdown", function (event) {
            if (event.target === input || suggest.contains(event.target)) {
                return;
            }
            hide();
        });
        return catalog;
    }

    // Detects a slow or metered connection so the field app can limit network work.
    function isSlowLink() {
        var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        var kind;
        if (!conn) {
            return false;
        }
        if (conn.saveData) {
            return true;
        }
        kind = conn.effectiveType;
        return kind === "slow-2g" || kind === "2g" || kind === "3g";
    }

    // Sets sync status.
    function setSyncStatus(message) {
        var el = document.getElementById("sync-status");
        if (el) {
            el.textContent = message || "";
        }
    }

    function fetchWithTimeout(url, options, duration) {
        var controller = typeof AbortController === "function" ? new AbortController() : null;
        var timeout = window.setTimeout(function () {
            if (controller) controller.abort();
        }, duration);
        var requestOptions = Object.assign({}, options || {});
        if (controller) requestOptions.signal = controller.signal;
        return fetch(url, requestOptions).catch(function (error) {
            if (error && error.name === "AbortError") {
                throw new Error("request_timed_out");
            }
            throw error;
        }).finally(function () {
            window.clearTimeout(timeout);
        });
    }

    // Updates connection ui.
    function updateConnectionUi() {
        var syncBtn = document.getElementById("sync-now");
        if (syncBtn) {
            syncBtn.disabled = !navigator.onLine || syncing;
            syncBtn.setAttribute("aria-disabled", syncBtn.disabled ? "true" : "false");
        }
    }

    window.addEventListener("online", updateConnectionUi);

    // Handles num or null.
    function numOrNull(value) {
        if (value === "" || value === null || value === undefined) {
            return null;
        }
        var n = Number(value);
        if (isNaN(n)) {
            return null;
        }
        return n;
    }

    // Send record fields and photo metadata first. Image files are uploaded separately.
    function entryForSync(row) {
        return {
            client_id: row.client_id,
            project_id: row.project_id,
            community_id: row.community_id,
            project_name: row.project_name,
            place_name: row.place_name,
            entry_date: row.entry_date,
            people_served: row.people_served,
            employees: row.employees,
            hours_worked: row.hours_worked,
            monthly_revenue: row.monthly_revenue,
            currency: row.currency,
            note: row.note,
            latitude: row.latitude,
            longitude: row.longitude,
            photos: (row.photos || []).map(function (p) {
                return {
                    photo_order: p.photo_order,
                    mime: p.mime,
                    has_people: p.has_people !== false,
                    consent_forms_confirmed: p.consent_forms_confirmed === true,
                    consent_recorded: p.consent_recorded === true || p.consent_ok === true,
                    consent_records: Array.isArray(p.consent_records) ? p.consent_records : (p.consent_ok && p.person_first_name ? [{
                        person_first_name: p.person_first_name,
                        consent_date: p.consent_date,
                        is_child: p.is_child === true,
                        guardian_first_name: p.guardian_first_name || ""
                    }] : []),
                    consent_ok: p.consent_ok,
                    consent_date: p.consent_date,
                    is_child: p.is_child,
                    person_first_name: p.person_first_name,
                    guardian_first_name: p.guardian_first_name
                };
            })
        };
    }

    // Handles result list.
    function resultList(data) {
        if (!data) {
            return [];
        }
        if (Array.isArray(data.results)) {
            return data.results;
        }
        if (Array.isArray(data.entries)) {
            return data.entries;
        }
        if (Array.isArray(data)) {
            return data;
        }
        return [];
    }

    // Finds the sync result for one local entry by its client ID.
    function resultFor(list, clientId) {
        var i;
        var row;
        for (i = 0; i < list.length; i += 1) {
            row = list[i];
            if (row && String(row.client_id) === String(clientId)) {
                return row;
            }
        }
        return null;
    }

    // Checks whether a saved entry or photo still needs to sync to the server.
    function needsSync(row) {
        if (!row) {
            return false;
        }
        if (row.review_status === "rejected" || row.deleted_from_office === true) {
            return false;
        }
        if (row.send_status === "sent" || row.send_status === "locked"
            || (row.review_status === "approved" && row.send_status !== "failed")) {
            return false;
        }
        return true;
    }

    // Handles photo sync error.
    function photoSyncError(error) {
        var message = String(error && error.message || "");
        if (message === "photo_missing") {
            return "The photo is missing from this iPhone. Edit this visit and attach it again.";
        }
        if (message === "photo_consent") {
            return "Photo consent details are incomplete. Edit this visit and confirm the consent forms.";
        }
        if (message === "photo_timed_out") {
            return "The photo upload timed out. Try Sync again on a stronger connection.";
        }
        if (message === "photo_too_large") {
            return "The photo is too large to upload. Edit this visit and attach a smaller photo.";
        }
        if (message === "photo_auth") {
            return "Your sign-in expired. Sign in again, then sync this visit.";
        }
        if (message === "photo_server") {
            return "The server could not save the photo. Try Sync again in a moment.";
        }
        if (message === "photo_entry_missing") {
            return "The visit was not found on the server. Keep it on this iPhone and contact an administrator.";
        }
        return "The photo could not upload. Check your connection and try Sync again.";
    }

    // Upload photos one at a time after sync has created the visit they belong to.
    // Upload pending photos after the server has accepted the parent visit.
    function sendPhotos(entry) {
        var list = entry.photos || [];
        var chain = Promise.resolve();
        var pending = list.filter(function (photo) { return photo && photo.uploaded !== true; }).length;
        var completed = 0;
        list.forEach(function (photo) {
            chain = chain.then(function () {
                if (photo && photo.uploaded === true) return null;
                if (!photo.blob) {
                    throw new Error("photo_missing");
                }
                if (photo.has_people !== false
                    && !(photo.consent_forms_confirmed === true || photo.consent_recorded === true || photo.consent_ok === true)) {
                    throw new Error("photo_consent");
                }
                var body = new FormData();
                body.append("client_id", entry.client_id);
                body.append("photo_order", String(photo.photo_order));
                body.append("file", photo.blob, "photo.jpg");
                setSyncStatus("Uploading photo " + (completed + 1) + " of " + pending + "…");
                var controller = typeof AbortController === "function" ? new AbortController() : null;
                var timeout = window.setTimeout(function () {
                    if (controller) controller.abort();
                }, 45000);
                return fetch("/field/api/photos", {
                    method: "POST",
                    body: body,
                    credentials: "same-origin",
                    signal: controller ? controller.signal : undefined
                }).then(function (res) {
                    if (res.redirected || res.status === 401 || res.status === 403) {
                        throw new Error("photo_auth");
                    }
                    if (res.status === 413) throw new Error("photo_too_large");
                    if (res.status === 404) throw new Error("photo_entry_missing");
                    if (res.status >= 500) throw new Error("photo_server");
                    if (!res.ok) {
                        return res.json().catch(function () { return {}; }).then(function (data) {
                            if (data && data.error === "need consent") {
                                throw new Error("photo_consent");
                            }
                            throw new Error("photo");
                        });
                    }
                    photo.uploaded = true;
                    photo.blob = null;
                    completed += 1;
                    return putEntry(entry).then(drawSaves);
                }).catch(function (error) {
                    if (error && error.name === "AbortError") {
                        throw new Error("photo_timed_out");
                    }
                    throw error;
                }).finally(function () {
                    window.clearTimeout(timeout);
                });
            });
        });
        return chain;
    }

    // The Sync button and the connection event share this queue. A guard prevents
    // two sends from this page running at the same time.
    // Send pending entries and retain unsynced work on the device so a later attempt can retry.
    function sendPending(fromButton) {
        if (!navigator.onLine) {
            if (fromButton) setSyncStatus("Sync unsuccessful. You are offline; logs remain saved on this phone.");
            return Promise.resolve();
        }
        if (syncing) {
            return syncPromise.then(function () { return sendPending(fromButton); });
        }
        syncing = true;
        updateConnectionUi();
        if (fromButton) {
            setSyncStatus("Syncing…");
        }
        // Resolve the office's review/delete state before retrying failed visits. This
        // prevents a deleted server row from being recreated by an old phone retry.
        var ready = document.getElementById("saves")
            ? allEntries().then(function (rows) {
                var needsReviewCheck = rows.some(function (row) {
                    return needsSync(row) && (row.visit_synced === true
                        || row.send_status === "failed" || !!row.review_status);
                });
                return needsReviewCheck ? refreshFromOffice() : null;
            })
            : Promise.resolve();
        syncPromise = ready.then(function () {
            return allEntries();
        }).then(function (rows) {
            var pending = rows.filter(needsSync);
            if (!pending.length) {
                if (fromButton) {
                    setSyncStatus("Sync successful. No new logs to send.");
                }
                return refreshFromOffice();
            }
            setSyncStatus("Sending " + pending.length + (pending.length === 1 ? " visit…" : " visits…"));
            return fetchWithTimeout("/field/api/sync", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "same-origin",
                body: JSON.stringify({ entries: pending.map(entryForSync) })
            }, 60000).then(function (res) {
                if (!res.ok) {
                    throw new Error("sync");
                }
                return res.json().catch(function () {
                    return {};
                });
            }).then(function (data) {
                var details = resultList(data);
                var next = Promise.resolve();
                var failed = false;
                pending.forEach(function (row) {
                    next = next.then(function () {
                        var found = resultFor(details, row.client_id);
                        var status = found ? (found.status || found.send_status || "") : "";
                        var review = found ? (found.review_status || "") : "";
                        var ok = status === "saved" || status === "sent" || status === "ok" || status === "conflict";
                        if (status === "locked" || review === "approved" || review === "rejected") {
                            row.review_status = review || "approved";
                            row.visit_synced = true;
                            row.send_status = "sent";
                            row.sync_error = "";
                            if (row.review_status === "rejected") {
                                (row.photos || []).forEach(function (photo) { photo.blob = null; });
                                return putEntry(row).then(drawSaves);
                            }
                            return sendPhotos(row).then(function () {
                                return putEntry(row).then(drawSaves);
                            }).catch(function (error) {
                                failed = true;
                                row.send_status = "failed";
                                row.sync_error = photoSyncError(error);
                                return putEntry(row).then(drawSaves);
                            });
                        }
                        if (!ok) {
                            failed = true;
                            row.send_status = "failed";
                            return putEntry(row).then(drawSaves);
                        }
                        // Keep a visit eligible for retry if its photo upload fails.
                        row.visit_synced = true;
                        row.review_status = review || "pending";
                        row.send_status = (row.photos || []).some(function (photo) { return photo.uploaded !== true; }) ? "saved" : "sent";
                        row.sync_error = "";
                        return putEntry(row).then(drawSaves).then(function () { return sendPhotos(row); }).then(function () {
                            row.send_status = "sent";
                            row.sync_error = "";
                            return putEntry(row).then(drawSaves);
                        }).catch(function (error) {
                            failed = true;
                            row.send_status = "failed";
                            row.sync_error = photoSyncError(error);
                            return putEntry(row).then(drawSaves);
                        });
                    });
                });
                return next.then(function () {
                    return { failed: failed };
                });
            }).catch(function () {
                var fails = Promise.resolve();
                pending.forEach(function (row) {
                    fails = fails.then(function () {
                        row.send_status = "failed";
                        return putEntry(row).then(drawSaves);
                    });
                });
                if (fromButton) {
                    setSyncStatus("Sync unsuccessful. Logs remain saved on this phone.");
                }
                return fails.then(function () {
                    return { failed: true };
                });
            }).then(function (result) {
                return refreshFromOffice().then(function () {
                    if (document.getElementById("saves")) {
                        if (result && result.failed) {
                            setSyncStatus("Sync unsuccessful. Some logs remain saved on this phone.");
                        } else if (fromButton) {
                            setSyncStatus("Sync successful.");
                        } else {
                            setSyncStatus("Synced to office. Waiting for review.");
                        }
                    }
                    return result;
                });
            });
        }).catch(function () {
            if (document.getElementById("saves")) {
                setSyncStatus("Sync unsuccessful. Logs remain saved on this phone.");
            }
        }).then(function () {
            syncing = false;
            updateConnectionUi();
        });
        return syncPromise;
    }

    // Check for review changes that the office made after a visit synced.
    function importLegacySubmissions(reviews) {
        var confirmed = {};
        (reviews || []).forEach(function (review) {
            if (review && review.client_id) confirmed[String(review.client_id)] = review;
        });
        if (!STAFF_SCOPE || !Object.keys(confirmed).length) return Promise.resolve();
        return allEntriesFrom(LEGACY_DB_NAME).then(function (legacyRows) {
            var chain = Promise.resolve();
            legacyRows.forEach(function (row) {
                var review = confirmed[String(row.client_id)];
                if (!review) return;
                chain = chain.then(function () {
                    row.owner_staff_id = STAFF_SCOPE;
                    row.visit_synced = true;
                    row.review_status = review.review_status || "pending";
                    row.send_status = "sent";
                    row.sync_error = "";
                    if (row.review_status === "approved" || row.review_status === "rejected") {
                        (row.photos || []).forEach(function (photo) { photo.blob = null; });
                    }
                    return putEntry(row).then(function () {
                        return withLegacyStore("readwrite", function (store) { store.delete(row.client_id); });
                    });
                });
            });
            return chain;
        }).catch(function () { return undefined; });
    }

    function withLegacyStore(mode, fn) {
        return openDbNamed(LEGACY_DB_NAME).then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE, mode);
                var result = fn(tx.objectStore(STORE));
                tx.oncomplete = function () { db.close(); resolve(result); };
                tx.onerror = function () { db.close(); reject(tx.error); };
            });
        });
    }

    function refreshFromOffice() {
        if (!navigator.onLine) {
            return drawSaves();
        }
        if (officeRefreshInProgress) {
            return officeRefreshPromise || Promise.resolve();
        }
        officeRefreshInProgress = true;
        officeRefreshPromise = fetchWithTimeout("/field/api/bootstrap", { credentials: "same-origin", cache: "no-store" }, 20000).then(function (res) {
            if (!res.ok) {
                throw new Error("boot");
            }
            return res.json();
        }).then(function (data) {
            var reviews = data.reviews || [];
            return importLegacySubmissions(reviews).then(function () { return allEntries(); }).then(function (rows) {
                var chain = Promise.resolve();
                rows.forEach(function (row) {
                    var found = resultFor(reviews, row.client_id);
                    if (found && (found.review_status === "approved" || found.review_status === "rejected")) {
                        chain = chain.then(function () {
                            row.review_status = found.review_status;
                            row.sync_error = "";
                            if (found.review_status === "rejected") {
                                row.send_status = "sent";
                                (row.photos || []).forEach(function (photo) { photo.blob = null; });
                            } else if (row.send_status !== "failed") {
                                row.send_status = "sent";
                            }
                            return putEntry(row);
                        });
                    } else if (found && found.review_status === "pending" && !row.server_received) {
                        chain = chain.then(function () {
                            // Existence alone does not acknowledge newer local edits or photos.
                            row.server_received = true;
                            return putEntry(row);
                        });
                    } else if (!found && (row.visit_synced === true || row.send_status === "sent")) {
                        // A sent visit absent from the server has been deleted in the admin app.
                        chain = chain.then(function () {
                            row.review_status = "rejected";
                            row.deleted_from_office = true;
                            row.sync_error = "";
                            row.send_status = "sent";
                            (row.photos || []).forEach(function (photo) { photo.blob = null; });
                            return putEntry(row);
                        });
                    }
                });
                return chain;
            });
        }).then(function () {
            return drawSaves();
        }).catch(function () {
            return drawSaves();
        }).then(function () {
            officeRefreshInProgress = false;
            officeRefreshPromise = null;
        });
    }

    // Handles refresh history if visible.
    function refreshHistoryIfVisible() {
        if (!document.getElementById("saves") || document.visibilityState === "hidden") return;
        if (navigator.onLine) sendPending(false);
    }

    // Checks whether accepted.
    function isAccepted(row) {
        return !!isClearedFromLog(row);
    }

    // Handles status words.
    function statusWords(row) {
        if (row.review_status === "approved") {
            return "Approved";
        }
        if (row.review_status === "rejected") {
            return "Rejected";
        }
        if (row.send_status === "sent") {
            return "Synced to office. Waiting for review.";
        }
        if (row.send_status === "failed") {
            return (row.visit_synced === true ? "Visit synced to office. " : "")
                + (row.sync_error || "Waiting to sync. Your visit is still saved on this phone.");
        }
        if (row.visit_synced === true) {
            return (row.photos || []).some(function (photo) { return photo.uploaded !== true; })
                ? "Visit synced to office. Photos waiting to upload."
                : "Synced to office. Waiting for review.";
        }
        if (row.server_received === true) {
            return "Office has this visit. Local changes are waiting to sync.";
        }
        return "Saved on this phone";
    }

    // Handles place line.
    function placeLine(row) {
        var project = String(row.project_name || "").trim();
        var place = String(row.place_name || "").trim();
        if (project && place) {
            return project + " / " + place;
        }
        return project || place;
    }

    // Refreshes the saved-entry list shown in the field app.
    function drawSaves() {
        var root = document.getElementById("saves");
        if (!root) {
            return;
        }
        return allEntries().then(function (rows) {
            rows.sort(function (a, b) {
                return String(b.saved_at || b.entry_date || "").localeCompare(String(a.saved_at || a.entry_date || ""));
            });
            rows = rows.slice(0, 10);
            if (!rows.length) {
                root.innerHTML = "<p class=\"fl-empty\">No saves yet.</p>";
                return;
            }
            root.innerHTML = "";
            rows.forEach(function (row) {
                var card = document.createElement("div");
                var p;
                var where;
                var edit;
                card.className = "fl-save";
                p = document.createElement("p");
                p.textContent = row.entry_date === todayStr() ? "Today" : (row.entry_date || "");
                card.appendChild(p);
                where = placeLine(row);
                if (where) {
                    p = document.createElement("p");
                    p.textContent = where;
                    card.appendChild(p);
                }
                p = document.createElement("p");
                p.textContent = statusWords(row);
                card.appendChild(p);
                var photoCount = (row.photos || []).length;
                if (photoCount) {
                    var uploadedCount = (row.photos || []).filter(function (photo) {
                        return photo.uploaded === true || (photo.uploaded == null && row.send_status === "sent");
                    }).length;
                    p = document.createElement("p");
                    p.textContent = photoCount + (photoCount === 1 ? " photo " : " photos ")
                        + (uploadedCount === photoCount ? "uploaded" : (row.review_status === "rejected" ? "not uploaded" : "waiting to upload"));
                    card.appendChild(p);
                }
                if (!isAccepted(row) && row.client_id) {
                    edit = document.createElement("a");
                    edit.className = "fl-btn";
                    edit.href = "/field/record?id=" + encodeURIComponent(row.client_id);
                    edit.textContent = "Edit";
                    card.appendChild(edit);
                }
                root.appendChild(card);
            });
        }).catch(function () {
            root.innerHTML = "<p class=\"fl-empty\">Could not load saves.</p>";
        });
    }

    // Resize and encode photos on the device to keep offline storage and uploads smaller.
    // Scale the image and lower JPEG quality before saving it to reduce upload and storage size.
    function compressPhoto(file, done) {
        var img = new Image();
        var url = URL.createObjectURL(file);
        var finished = false;
        // Handles finish.
        function finish(blob) {
            if (finished) return;
            finished = true;
            URL.revokeObjectURL(url);
            done(blob || null);
        }
        img.onload = function () {
            try {
                var w = img.width;
                var h = img.height;
                var canvas;
                var ctx;
                if (w > 1600) {
                    h = Math.round(h * 1600 / w);
                    w = 1600;
                }
                canvas = document.createElement("canvas");
                canvas.width = w;
                canvas.height = h;
                ctx = canvas.getContext("2d");
                if (!ctx || !w || !h) {
                    finish(null);
                    return;
                }
                ctx.drawImage(img, 0, 0, w, h);
                canvas.toBlob(function (blob) {
                    if (blob && blob.size <= MAX_PHOTO_BYTES) {
                        finish(blob);
                        return;
                    }
                    try {
                        canvas.toBlob(function (small) {
                            finish(small && small.size <= MAX_PHOTO_BYTES ? small : null);
                        }, "image/jpeg", 0.45);
                    } catch (err2) {
                        finish(null);
                    }
                }, "image/jpeg", 0.8);
            } catch (err) {
                finish(null);
            }
        };
        img.onerror = function () {
            finish(null);
        };
        img.src = url;
    }

    // Reads one value from the current page URL.
    function queryValue(name) {
        var params = new URLSearchParams(window.location.search);
        return params.get(name) || "";
    }

    // Sets num field.
    function setNumField(input, value) {
        if (!input) {
            return;
        }
        if (value === null || value === undefined || value === "") {
            return;
        }
        input.value = String(value);
    }

    // Checks whether coord.
    function hasCoord(value) {
        return value !== null && value !== undefined && value !== "" && !isNaN(Number(value));
    }

    // Handles next photo order.
    function nextPhotoOrder() {
        var max = 0;
        var i;
        var n;
        for (i = 0; i < keptPhotos.length; i += 1) {
            n = Number(keptPhotos[i].photo_order) || 0;
            if (n > max) {
                max = n;
            }
        }
        for (i = 0; i < photosDraft.length; i += 1) {
            n = Number(photosDraft[i].photo_order) || 0;
            if (n > max) {
                max = n;
            }
        }
        return max + 1;
    }

    // Shows the consent confirmation when the required photo-consent choices are complete.
    function updateConsentConfirmation() {
        var wrap = document.getElementById("photo-consent-confirm-wrap");
        var check = document.getElementById("photo-consent-confirm");
        var peoplePhotos = photosDraft.filter(function (photo) {
            return photo.peopleInPhotoInput.checked;
        });
        if (!wrap || !check) return;
        wrap.hidden = peoplePhotos.length === 0;
        if (!peoplePhotos.length) {
            check.checked = false;
        } else {
            check.checked = peoplePhotos.every(function (photo) {
                return photo.consentFormsConfirmed && photo.consentRecords.length > 0;
            });
        }
    }

    // Handles same label.
    function sameLabel(a, b) {
        return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
    }

    // Handles catalog id.
    function catalogId(catalog, typed, previousName, previousId) {
        var matched = matchCatalog(catalog, typed);
        if (matched) {
            return matched;
        }
        if (loadedEntry && sameLabel(typed, previousName)) {
            return previousId == null ? null : previousId;
        }
        return null;
    }

    // Handles fill entry.
    function fillEntry(form, row) {
        var dateField = document.getElementById("entry_date");
        var moneyBox = document.getElementById("money_collected");
        var moneyWrap = document.querySelector(".fl-money");
        var locStatus = document.getElementById("location-status");
        var photos;
        var i;
        loadedEntry = row;
        if (form.project_name) {
            form.project_name.value = row.project_name || "";
        }
        if (form.place_name) {
            form.place_name.value = row.place_name || "";
        }
        if (dateField && row.entry_date) {
            dateField.value = row.entry_date;
        }
        setNumField(form.people_served, row.people_served);
        setNumField(form.hours_worked, row.hours_worked);
        if (moneyBox && row.monthly_revenue !== null && row.monthly_revenue !== undefined && row.monthly_revenue !== "") {
            moneyBox.checked = true;
            if (moneyWrap) {
                moneyWrap.className = "fl-money is-open";
            }
            setNumField(form.monthly_revenue, row.monthly_revenue);
        }
        if (form.note) {
            form.note.value = row.note || "";
        }
        if (hasCoord(row.latitude) && hasCoord(row.longitude)) {
            geo.latitude = Number(row.latitude);
            geo.longitude = Number(row.longitude);
            geoSelected = true;
            gpsPlaceName = String(row.place_name || "").trim() || null;
            if (locStatus) {
                locStatus.textContent = "Location saved for this visit.";
            }
        }
        photos = row.photos || [];
        for (i = 0; i < photos.length; i += 1) {
            if (photos[i] && photos[i].blob) {
                addPhotoCard(photos[i].blob, photos[i]);
            } else if (photos[i]) {
                keptPhotos.push(photos[i]);
            }
        }
    }

    // Disables record fields when the entry cannot be edited in its current state.
    function lockRecord(form) {
        var note = document.createElement("p");
        var fields;
        var i;
        formLocked = true;
        note.className = "fl-err";
        note.id = "record-locked";
        note.textContent = "Accepted. This log cannot be edited.";
        form.insertBefore(note, form.firstChild);
        fields = form.querySelectorAll("input, textarea, select, button");
        for (i = 0; i < fields.length; i += 1) {
            fields[i].disabled = true;
        }
    }

    // Build a photo preview and keep its consent fields with the local draft.
    function addPhotoCard(blob, saved) {
        var list = document.getElementById("photo-list");
        var card = document.createElement("div");
        var img = document.createElement("img");
        var peopleWrap = document.createElement("p");
        var peopleLabel = document.createElement("label");
        var peopleInPhotoInput = document.createElement("input");
        var consentDetails = document.createElement("div");
        var recordsBox = document.createElement("div");
        var recordsList = document.createElement("ul");
        var addConsentButton = document.createElement("button");
        var removePhotoButton = document.createElement("button");
        var dialog = document.createElement("dialog");
        var dialogHeading = document.createElement("h2");
        var dialogHint = document.createElement("p");
        var personLabel = document.createElement("label");
        var personInput = document.createElement("input");
        var minorLabel = document.createElement("label");
        var minorInput = document.createElement("input");
        var guardWrap = document.createElement("div");
        var guardLabel = document.createElement("label");
        var guardInput = document.createElement("input");
        var order = nextPhotoOrder();
        var consentDateLabel = document.createElement("label");
        var consentDateInput = document.createElement("input");
        var error = document.createElement("p");
        var dialogActions = document.createElement("div");
        var saveConsentButton = document.createElement("button");
        var cancelConsentButton = document.createElement("button");
        var consentRecords = [];
        var preview;
        var photoItem;
        var i;
        if (saved && saved.photo_order !== null && saved.photo_order !== undefined && saved.photo_order !== "") {
            order = Number(saved.photo_order);
        }
        preview = URL.createObjectURL(blob);

        card.className = "fl-photo";
        img.src = preview;
        img.alt = "Photo";
        peopleWrap.className = "fl-check fl-photo-people";
        peopleLabel.htmlFor = "people-in-photo-" + order;
        peopleInPhotoInput.id = peopleLabel.htmlFor;
        peopleInPhotoInput.type = "checkbox";
        peopleInPhotoInput.checked = saved ? saved.has_people !== false : true;
        peopleLabel.appendChild(peopleInPhotoInput);
        peopleLabel.appendChild(document.createTextNode("Are there people in the photo?"));
        peopleWrap.appendChild(peopleLabel);
        consentDetails.className = "fl-photo-consent-details";
        consentDetails.hidden = !peopleInPhotoInput.checked;
        recordsBox.className = "fl-consent-records";
        recordsBox.setAttribute("aria-live", "polite");
        addConsentButton.type = "button";
        addConsentButton.className = "fl-btn fl-btn-consent";
        addConsentButton.textContent = "Add a new consent form";
        removePhotoButton.type = "button";
        removePhotoButton.className = "fl-btn fl-btn-remove-photo";
        removePhotoButton.textContent = "Remove photo";

        dialog.className = "fl-consent-dialog";
        dialog.setAttribute("aria-labelledby", "photo-consent-title-" + order);
        dialogHeading.id = "photo-consent-title-" + order;
        dialogHeading.textContent = "Photo consent form";
        dialogHint.className = "fl-hint";
        dialogHint.textContent = "Record one form for each person shown in this photo.";
        personLabel.htmlFor = "person-name-" + order;
        personLabel.textContent = "Name of person in the photo";
        personInput.id = personLabel.htmlFor;
        personInput.type = "text";
        personInput.autocomplete = "name";
        personInput.maxLength = 80;
        minorLabel.className = "fl-minor-check";
        minorInput.id = "person-minor-" + order;
        minorInput.type = "checkbox";
        minorLabel.htmlFor = minorInput.id;
        minorLabel.appendChild(minorInput);
        minorLabel.appendChild(document.createTextNode("This person is a minor"));
        consentDateLabel.textContent = "Date consent was given";
        consentDateLabel.htmlFor = "consent-date-" + order;
        consentDateInput.id = consentDateLabel.htmlFor;
        consentDateInput.type = "date";
        consentDateInput.max = todayStr();
        consentDateInput.value = todayStr();
        guardWrap.hidden = true;
        guardLabel.textContent = "Name of parent or guardian";
        guardLabel.htmlFor = "guardian-name-" + order;
        guardInput.id = guardLabel.htmlFor;
        guardInput.type = "text";
        guardInput.autocomplete = "name";
        guardInput.maxLength = 80;
        error.className = "fl-err";
        error.setAttribute("role", "alert");
        error.hidden = true;
        dialogActions.className = "fl-consent-actions";
        saveConsentButton.type = "button";
        saveConsentButton.className = "fl-btn fl-btn-main";
        saveConsentButton.textContent = "Save consent form";
        cancelConsentButton.type = "button";
        cancelConsentButton.className = "fl-btn";
        cancelConsentButton.textContent = "Cancel";

        card.appendChild(img);
        card.appendChild(peopleWrap);
        consentDetails.appendChild(recordsBox);
        consentDetails.appendChild(addConsentButton);
        card.appendChild(consentDetails);
        card.appendChild(removePhotoButton);
        guardWrap.appendChild(guardLabel);
        guardWrap.appendChild(guardInput);
        dialog.appendChild(dialogHeading);
        dialog.appendChild(dialogHint);
        dialog.appendChild(personLabel);
        dialog.appendChild(personInput);
        dialog.appendChild(minorLabel);
        dialog.appendChild(guardWrap);
        dialog.appendChild(consentDateLabel);
        dialog.appendChild(consentDateInput);
        dialog.appendChild(error);
        dialogActions.appendChild(saveConsentButton);
        dialogActions.appendChild(cancelConsentButton);
        dialog.appendChild(dialogActions);
        card.appendChild(dialog);
        list.appendChild(card);
        dialog.addEventListener("keydown", function (event) {
            if (event.key === "Enter" && [personInput, guardInput, consentDateInput].indexOf(event.target) !== -1) {
                event.preventDefault();
                saveConsentButton.click();
            }
        });

        if (saved && Array.isArray(saved.consent_records)) {
            consentRecords = saved.consent_records.map(function (record) {
                return {
                    person_first_name: String(record.person_first_name || "").trim(),
                    consent_date: record.consent_date || "",
                    is_child: record.is_child === true,
                    guardian_first_name: String(record.guardian_first_name || "").trim()
                };
            });
        } else if (saved && (saved.consent_ok || saved.consent_recorded) && saved.person_first_name) {
            consentRecords.push({
                person_first_name: String(saved.person_first_name).trim(),
                consent_date: saved.consent_date || "",
                is_child: saved.is_child === true,
                guardian_first_name: String(saved.guardian_first_name || "").trim()
            });
        }

        // Builds the consent list and controls for people shown in entry photos.
        function renderConsentRecords() {
            recordsBox.innerHTML = "";
            if (!consentRecords.length) {
                recordsBox.textContent = "No consent forms added yet.";
                return;
            }
            recordsList.innerHTML = "";
            consentRecords.forEach(function (record, index) {
                var row = document.createElement("li");
                var summary = document.createElement("span");
                var removeRecordButton = document.createElement("button");
                summary.textContent = record.person_first_name + (record.is_child ? " (minor; guardian: " + record.guardian_first_name + ")" : "") + " · consent " + record.consent_date;
                removeRecordButton.type = "button";
                removeRecordButton.textContent = "Remove";
                removeRecordButton.setAttribute("aria-label", "Remove consent form for " + record.person_first_name);
                removeRecordButton.addEventListener("click", function () {
                    consentRecords.splice(index, 1);
                    photoItem.consentFormsConfirmed = false;
                    var finalConfirm = document.getElementById("photo-consent-confirm");
                    if (finalConfirm) finalConfirm.checked = false;
                    renderConsentRecords();
                    updateConsentConfirmation();
                });
                row.appendChild(summary);
                row.appendChild(removeRecordButton);
                recordsList.appendChild(row);
            });
            recordsBox.appendChild(recordsList);
        }

        renderConsentRecords();
        addConsentButton.addEventListener("click", function () {
            error.hidden = true;
            personInput.value = "";
            minorInput.checked = false;
            guardInput.value = "";
            guardWrap.hidden = true;
            consentDateInput.value = todayStr();
            if (typeof dialog.showModal === "function") {
                dialog.showModal();
            } else {
                dialog.setAttribute("open", "open");
            }
            personInput.focus();
        });
        minorInput.addEventListener("change", function () {
            guardWrap.hidden = !minorInput.checked;
        });
        cancelConsentButton.addEventListener("click", function () {
            if (typeof dialog.close === "function") dialog.close();
            else dialog.removeAttribute("open");
        });
        saveConsentButton.addEventListener("click", function () {
            var personName = personInput.value.trim();
            var guardianName = guardInput.value.trim();
            if (!personName || personName.length > 80 || !consentDateInput.value || consentDateInput.value > todayStr()) {
                error.textContent = "Enter the person's name and the date consent was given.";
                error.hidden = false;
                return;
            }
            if (minorInput.checked && (!guardianName || guardianName.length > 80)) {
                error.textContent = "Enter the name of the parent or guardian who gave consent.";
                error.hidden = false;
                return;
            }
            consentRecords.push({
                person_first_name: personName,
                consent_date: consentDateInput.value,
                is_child: minorInput.checked,
                guardian_first_name: minorInput.checked ? guardianName : ""
            });
            photoItem.consentFormsConfirmed = false;
            var finalConfirm = document.getElementById("photo-consent-confirm");
            if (finalConfirm) finalConfirm.checked = false;
            renderConsentRecords();
            updateConsentConfirmation();
            if (typeof dialog.close === "function") dialog.close();
            else dialog.removeAttribute("open");
        });

        photoItem = {
            photo_order: order,
            blob: blob,
            mime: "image/jpeg",
            card: card,
            peopleInPhotoInput: peopleInPhotoInput,
            consentRecords: consentRecords,
            consentFormsConfirmed: !!(saved && (saved.consent_forms_confirmed === true || saved.consent_ok === true || saved.consent_recorded === true))
        };
        photosDraft.push(photoItem);
        peopleInPhotoInput.addEventListener("change", function () {
            consentDetails.hidden = !peopleInPhotoInput.checked;
            if (!peopleInPhotoInput.checked) {
                consentRecords.length = 0;
                photoItem.consentFormsConfirmed = false;
                renderConsentRecords();
            }
            updateConsentConfirmation();
        });
        removePhotoButton.addEventListener("click", function () {
            var photoIndex = photosDraft.indexOf(photoItem);
            if (photoIndex !== -1) photosDraft.splice(photoIndex, 1);
            URL.revokeObjectURL(preview);
            card.remove();
            updateConsentConfirmation();
        });
        updateConsentConfirmation();
    }

    // Connects the field record form to saving, photo, consent, and location behavior.
    function setupRecord() {
        var form = document.getElementById("record-form");
        var dateField = document.getElementById("entry_date");
        var add = document.getElementById("add-photo");
        var placeInput = document.getElementById("place_name");
        var locBtn = document.getElementById("use-location");
        var locStatus = document.getElementById("location-status");
        var photoStatus = document.getElementById("photo-status");
        var formStatus = document.getElementById("record-status");
        var saveBtn = form.querySelector("button[type=\"submit\"]");
        var finalConsentConfirm = document.getElementById("photo-consent-confirm");
        var projects;
        var places;
        if (!form) {
            return;
        }
        projects = setupCombo("project_name", "project-catalog", "project-suggest");
        places = setupCombo("place_name", "place-catalog", "place-suggest");
        if (finalConsentConfirm) {
            finalConsentConfirm.addEventListener("change", function () {
                photosDraft.forEach(function (photo) {
                    photo.consentFormsConfirmed = finalConsentConfirm.checked
                        && photo.peopleInPhotoInput.checked
                        && photo.consentRecords.length > 0;
                });
            });
        }
        if (placeInput) {
            placeInput.addEventListener("input", function () {
                if (geoSelected && !sameLabel(placeInput.value, gpsPlaceName)) {
                    geo.latitude = null;
                    geo.longitude = null;
                    geoSelected = false;
                    gpsPlaceName = null;
                    if (locStatus) locStatus.textContent = "Map pin will use the selected place.";
                } else if (!geoSelected && placeInput.value.trim() && locStatus) {
                    locStatus.textContent = "Map pin will use this place's saved location, when available.";
                }
            });
        }
        editingId = queryValue("id");
        if (dateField) {
            if (!editingId && !dateField.value) {
                dateField.value = todayStr();
            }
            dateField.max = todayStr();
        }
        var moneyBox = document.getElementById("money_collected");
        var moneyWrap = document.querySelector(".fl-money");
        if (moneyBox && moneyWrap) {
            moneyBox.addEventListener("change", function () {
                if (moneyBox.checked) {
                    moneyWrap.className = "fl-money is-open";
                } else {
                    moneyWrap.className = "fl-money";
                }
            });
        }
        if (locBtn) {
            locBtn.addEventListener("click", function () {
                if (window.isSecureContext === false) {
                    if (locStatus) locStatus.textContent = "Location needs a secure HTTPS connection. You can still choose or type a place.";
                    return;
                }
                if (!navigator.geolocation || !navigator.geolocation.getCurrentPosition) {
                    if (locStatus) {
                        locStatus.textContent = "Location is unavailable on this device. Choose a place from the list.";
                    }
                    return;
                }
                locBtn.disabled = true;
                if (locStatus) locStatus.textContent = "Finding your location…";
                try {
                    navigator.geolocation.getCurrentPosition(function (pos) {
                        geo.latitude = pos.coords.latitude;
                        geo.longitude = pos.coords.longitude;
                        geoSelected = true;
                        if (locStatus) locStatus.textContent = "Location found. Looking up the city…";
                        reverseGeocodeCity(geo.latitude, geo.longitude).then(function (city) {
                            gpsPlaceName = city;
                            if (placeInput) placeInput.value = city;
                            if (locStatus) locStatus.textContent = "Place set to " + city + ". Location pin saved.";
                        }).catch(function () {
                            var closest = nearestPlace(places, geo.latitude, geo.longitude, Infinity);
                            gpsPlaceName = closest ? closest.name : null;
                            if (closest && placeInput) placeInput.value = closest.name;
                            if (locStatus) {
                                locStatus.textContent = closest
                                    ? "Location pin saved. City lookup was unavailable; using closest listed place: " + closest.name + "."
                                    : "Location pin saved, but the city name could not be found. Type the city name to continue.";
                            }
                        }).then(function () {
                            locBtn.disabled = false;
                        });
                    }, function (err) {
                        var message = "Could not get location. Choose a place from the list or try again.";
                        if (err && err.code === 1) {
                            message = "Location permission is off. Allow location in iPhone Settings for this site, then try again.";
                        } else if (err && err.code === 2) {
                            message = "The phone could not find a location. Check Location Services and try again.";
                        } else if (err && err.code === 3) {
                            message = "Location took too long. Try again or choose a place from the list.";
                        }
                        if (locStatus) locStatus.textContent = message;
                        locBtn.disabled = false;
                    }, {
                        enableHighAccuracy: false,
                        timeout: 20000,
                        maximumAge: 30000
                    });
                } catch (err) {
                    if (locStatus) locStatus.textContent = "Could not start location. Allow location for this site in iPhone Settings, then try again.";
                    locBtn.disabled = false;
                }
            });
        }
        if (add) {
            add.addEventListener("change", function () {
                var file = add.files && add.files[0];
                add.value = "";
                if (!file) {
                    return;
                }
                photoProcessing += 1;
                if (saveBtn) saveBtn.disabled = true;
                if (photoStatus) photoStatus.textContent = "Preparing photo… Keep this page open.";
                compressPhoto(file, function (blob) {
                    photoProcessing = Math.max(0, photoProcessing - 1);
                    if (blob) {
                        try {
                            addPhotoCard(blob);
                            if (photoStatus) photoStatus.textContent = "Photo ready. It will upload when you save and sync the visit.";
                        } catch (err) {
                            if (photoStatus) photoStatus.textContent = "Could not add that photo. Try another photo.";
                        }
                        if (saveBtn && !formLocked && photoProcessing === 0) saveBtn.disabled = false;
                        return;
                    }
                    if (photoStatus) photoStatus.textContent = "That photo could not be prepared. Try another photo.";
                    if (saveBtn && !formLocked && photoProcessing === 0) saveBtn.disabled = false;
                });
            });
        }
        form.addEventListener("submit", function (event) {
            event.preventDefault();
            var photos = [];
            var blocked = false;
            var peopleInAnyPhoto = false;
            var finalConsentConfirm = document.getElementById("photo-consent-confirm");
            var i;
            if (formLocked) {
                return;
            }
            if (photoProcessing > 0) {
                if (formStatus) formStatus.textContent = "Wait for the photo to finish preparing, then save again.";
                return;
            }
            for (i = 0; i < keptPhotos.length; i += 1) {
                photos.push(keptPhotos[i]);
            }
            // Photos without people need no person consent forms; people in a photo do.
            photosDraft.forEach(function (item) {
                var hasPeople = item.peopleInPhotoInput.checked;
                if (hasPeople) {
                    peopleInAnyPhoto = true;
                }
                if (hasPeople && !item.consentRecords.length) {
                    blocked = true;
                    return;
                }
                photos.push({
                    photo_order: item.photo_order,
                    blob: item.blob,
                    mime: item.mime,
                    has_people: hasPeople,
                    consent_forms_confirmed: hasPeople && !!(finalConsentConfirm && finalConsentConfirm.checked),
                    consent_recorded: hasPeople && !!(finalConsentConfirm && finalConsentConfirm.checked),
                    consent_records: hasPeople ? item.consentRecords.map(function (record) {
                        return {
                            person_first_name: record.person_first_name,
                            consent_date: record.consent_date,
                            is_child: record.is_child,
                            guardian_first_name: record.guardian_first_name
                        };
                    }) : []
                });
            });
            if (peopleInAnyPhoto && !(finalConsentConfirm && finalConsentConfirm.checked)) {
                blocked = true;
            }
            if (blocked) {
                if (formStatus) formStatus.textContent = "Add a consent form for each person shown, then confirm the forms are filled out before saving.";
                return;
            }
            var projectName = form.project_name.value.trim();
            var placeName = form.place_name.value.trim();
            var entry = {
                client_id: editingId || newId(),
                saved_at: new Date().toISOString(),
                project_name: projectName,
                place_name: placeName,
                project_id: catalogId(projects, projectName, loadedEntry && loadedEntry.project_name, loadedEntry && loadedEntry.project_id),
                community_id: catalogId(places, placeName, loadedEntry && loadedEntry.place_name, loadedEntry && loadedEntry.community_id),
                entry_date: dateField.value || todayStr(),
                people_served: numOrNull(form.people_served.value),
                employees: loadedEntry ? loadedEntry.employees : null,
                hours_worked: numOrNull(form.hours_worked.value),
                monthly_revenue: form.money_collected && form.money_collected.checked
                    ? numOrNull(form.monthly_revenue.value)
                    : null,
                currency: form.money_collected && form.money_collected.checked ? "SBD" : null,
                note: form.note.value.trim(),
                latitude: geo.latitude,
                longitude: geo.longitude,
                send_status: "saved",
                photos: photos
            };
            // Persist locally, then upload immediately before navigation can cancel the request.
            formLocked = true;
            if (saveBtn) {
                saveBtn.disabled = true;
                saveBtn.textContent = "Saving…";
            }
            if (formStatus) formStatus.textContent = "Saving this visit on the phone…";
            putEntry(entry).then(function () {
                if (navigator.onLine) {
                    if (saveBtn) saveBtn.textContent = "Syncing…";
                    if (formStatus) formStatus.textContent = "Saved on this phone. Sending to the office…";
                    return sendPending(false);
                }
            }).then(function () {
                location.assign("/field");
            }).catch(function () {
                formLocked = false;
                if (saveBtn) {
                    saveBtn.disabled = false;
                    saveBtn.textContent = "Save";
                }
                if (formStatus) formStatus.textContent = "Could not save on this phone. Check storage space and try again.";
            });
        });
        if (!editingId) {
            return;
        }
        if (saveBtn) {
            saveBtn.disabled = true;
        }
        getEntry(editingId).then(function (row) {
            if (!row) {
                if (dateField && !dateField.value) {
                    dateField.value = todayStr();
                }
                if (saveBtn) {
                    saveBtn.disabled = false;
                }
                return;
            }
            fillEntry(form, row);
            if (isAccepted(row)) {
                lockRecord(form);
                return;
            }
            if (saveBtn) {
                saveBtn.disabled = false;
            }
        }).catch(function () {
            if (dateField && !dateField.value) {
                dateField.value = todayStr();
            }
            if (saveBtn) {
                saveBtn.disabled = false;
            }
        });
    }

    // Checks whether field phone.
    function isFieldPhone() {
        var ua = navigator.userAgent || "";
        if (/iPhone|iPod|Android.+Mobile|webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua)) {
            return true;
        }
        if (/iPad|Tablet|Android/i.test(ua)) {
            return true;
        }
        if (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) {
            return true;
        }
        return false;
    }

    // Checks whether standalone app.
    function isStandaloneApp() {
        return (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
            navigator.standalone === true;
    }

    // Show installation instructions when the field interface runs in a supported browser.
    function setupInstallHelp() {
        var help = document.getElementById("install-help");
        var ok;
        var ios;
        if (!help) {
            return;
        }
        if (!isFieldPhone() || isStandaloneApp()) {
            return;
        }
        try {
            if (window.localStorage && localStorage.getItem("src-field-help") === "1") {
                return;
            }
        } catch (err) {}
        ios = /iPhone|iPad|iPod/i.test(navigator.userAgent || "") ||
            (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
        help.className = "fl-help " + (ios ? "is-ios" : "is-android");
        ok = document.getElementById("install-help-ok");
        if (ok) {
            ok.addEventListener("click", function () {
                try {
                    localStorage.setItem("src-field-help", "1");
                } catch (err2) {}
                if (typeof help.close === "function") {
                    help.close();
                } else {
                    help.hidden = true;
                }
            });
        }
        if (typeof help.showModal === "function") {
            help.showModal();
        }
    }

    if ("serviceWorker" in navigator) {
        navigator.serviceWorker.register("/field/sw.js", {
            scope: "/field",
            updateViaCache: "none"
        }).then(function (registration) {
            return registration.update();
        }).catch(function () {});
    }

    drawSaves();
    setupRecord();
    setupInstallHelp();

    var syncBtn = document.getElementById("sync-now");
    if (syncBtn) {
        updateConnectionUi();
        syncBtn.addEventListener("click", function () {
            sendPending(true);
        });
    }

    // Retries pending field data sync when the device reconnects.
    function syncWhenConnected() {
        updateConnectionUi();
        if (navigator.onLine && !document.getElementById("record-form")) return sendPending(false);
    }

    window.addEventListener("online", syncWhenConnected);
    window.addEventListener("offline", updateConnectionUi);

    if (document.getElementById("saves")) {
        syncWhenConnected();
        window.addEventListener("focus", refreshHistoryIfVisible);
        document.addEventListener("visibilitychange", refreshHistoryIfVisible);
        window.setInterval(refreshHistoryIfVisible, 15000);
        window.setInterval(function () {
            if (document.visibilityState === "hidden" || syncing) return;
            if (navigator.onLine) {
                allEntries().then(function (rows) {
                    if (rows.some(needsSync)) sendPending(false);
                }).catch(function () {});
            }
        }, 5000);
        // Warm the record page for offline use without prefetching on slow links.
        if (!isSlowLink()) {
            fetch("/field/record", { credentials: "same-origin" }).catch(function () {});
        }
    }
})();
