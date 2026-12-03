(function () {
    var DB_NAME = "src-field";
    var STORE = "entries";
    var photosDraft = [];
    var keptPhotos = [];
    var geo = { latitude: null, longitude: null };
    var syncing = false;
    var editingId = "";
    var formLocked = false;
    var loadedEntry = null;
    var MAX_PHOTO_BYTES = 3 * 1024 * 1024;

    // Assign the visit ID before going online so a retry can refer to the same visit.
    function newId() {
        if (typeof crypto !== "undefined" && crypto.randomUUID) {
            return crypto.randomUUID();
        }
        return "id-" + Date.now() + "-" + Math.random().toString(16).slice(2);
    }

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
    function openDb() {
        return new Promise(function (resolve, reject) {
            var req = indexedDB.open(DB_NAME, 1);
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

    function withStore(mode, fn) {
        return openDb().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE, mode);
                var store = tx.objectStore(STORE);
                var result = fn(store);
                tx.oncomplete = function () {
                    resolve(result);
                };
                tx.onerror = function () {
                    reject(tx.error);
                };
            });
        });
    }

    function putEntry(entry) {
        return withStore("readwrite", function (store) {
            store.put(entry);
        });
    }

    function deleteEntry(clientId) {
        return withStore("readwrite", function (store) {
            store.delete(clientId);
        });
    }

    function isClearedFromLog(row) {
        var status = row && row.review_status;
        return status === "approved" || status === "rejected" || (row && row.send_status === "locked");
    }

    function allEntries() {
        return openDb().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE, "readonly");
                var req = tx.objectStore(STORE).getAll();
                req.onsuccess = function () {
                    resolve(req.result || []);
                };
                req.onerror = function () {
                    reject(req.error);
                };
            });
        });
    }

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
                name: String(rows[i].textContent || "").trim()
            });
        }
        return items;
    }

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

    function setupCombo(inputId, catalogId, suggestId) {
        var input = document.getElementById(inputId);
        var suggest = document.getElementById(suggestId);
        var catalog = readCatalog(catalogId);
        function hide() {
            if (!suggest) {
                return;
            }
            suggest.hidden = true;
            suggest.innerHTML = "";
        }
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

    function setSyncStatus(message) {
        var el = document.getElementById("sync-status");
        if (el) {
            el.textContent = message || "";
        }
    }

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
                    crop_x: p.crop_x == null ? 50 : p.crop_x,
                    crop_y: p.crop_y == null ? 50 : p.crop_y,
                    mime: p.mime,
                    consent_ok: p.consent_ok,
                    is_child: p.is_child,
                    person_first_name: p.person_first_name,
                    guardian_first_name: p.guardian_first_name
                };
            })
        };
    }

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

    function needsSync(row) {
        if (!row) {
            return false;
        }
        if (row.send_status === "sent" || row.send_status === "locked") {
            return false;
        }
        if (row.review_status === "approved") {
            return false;
        }
        return true;
    }

    // Upload photos one at a time after sync has created the visit they belong to.
    function sendPhotos(entry) {
        var list = entry.photos || [];
        var chain = Promise.resolve();
        list.forEach(function (photo) {
            chain = chain.then(function () {
                if (!photo.blob || !photo.consent_ok) {
                    return;
                }
                var body = new FormData();
                body.append("client_id", entry.client_id);
                body.append("photo_order", String(photo.photo_order));
                body.append("crop_x", String(photo.crop_x == null ? 50 : photo.crop_x));
                body.append("crop_y", String(photo.crop_y == null ? 50 : photo.crop_y));
                body.append("file", photo.blob, "photo.jpg");
                return fetch("/field/api/photos", {
                    method: "POST",
                    body: body,
                    credentials: "same-origin"
                }).then(function (res) {
                    if (!res.ok) {
                        throw new Error("photo");
                    }
                });
            });
        });
        return chain;
    }

    // The Sync button and the connection event share this queue. A guard prevents
    // two sends from this page running at the same time.
    function sendPending(fromButton) {
        if (!navigator.onLine) {
            if (fromButton) {
                setSyncStatus("Could not sync. Wait for a signal, then press Sync.");
            }
            return Promise.resolve();
        }
        if (syncing) {
            return Promise.resolve();
        }
        syncing = true;
        if (fromButton) {
            setSyncStatus("Syncing…");
        }
        return allEntries().then(function (rows) {
            var pending = rows.filter(needsSync);
            if (!pending.length) {
                if (fromButton) {
                    setSyncStatus("Nothing to sync.");
                }
                return refreshFromOffice();
            }
            return fetch("/field/api/sync", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "same-origin",
                body: JSON.stringify({ entries: pending.map(entryForSync) })
            }).then(function (res) {
                if (!res.ok) {
                    throw new Error("sync");
                }
                return res.json().catch(function () {
                    return {};
                });
            }).then(function (data) {
                var details = resultList(data);
                var next = Promise.resolve();
                pending.forEach(function (row) {
                    next = next.then(function () {
                        var found = resultFor(details, row.client_id);
                        var status = found ? (found.status || found.send_status || "") : "";
                        var review = found ? (found.review_status || "") : "";
                        var ok = details.length === 0 || status === "saved" || status === "sent" || status === "ok" || status === "conflict";
                        if (status === "locked" || review === "approved" || review === "rejected") {
                            row.review_status = review || "approved";
                            return sendPhotos(row).catch(function () {
                                return null;
                            }).then(function () {
                                return deleteEntry(row.client_id);
                            });
                        }
                        if (!ok) {
                            row.send_status = "failed";
                            return putEntry(row);
                        }
                        // Keep a visit eligible for retry if its photo upload fails.
                        return sendPhotos(row).then(function () {
                            row.send_status = "sent";
                            return putEntry(row);
                        }).catch(function () {
                            row.send_status = "failed";
                            return putEntry(row);
                        });
                    });
                });
                return next;
            }).catch(function () {
                var fails = Promise.resolve();
                pending.forEach(function (row) {
                    fails = fails.then(function () {
                        row.send_status = "failed";
                        return putEntry(row);
                    });
                });
                if (fromButton) {
                    setSyncStatus("Could not sync. Wait for a signal, then press Sync.");
                }
                return fails.then(function () {
                    return { failed: true };
                });
            }).then(function (result) {
                return refreshFromOffice().then(function () {
                    if (fromButton && !(result && result.failed)) {
                        setSyncStatus("Sync finished.");
                    }
                    return result;
                });
            });
        }).catch(function () {
            if (fromButton) {
                setSyncStatus("Could not sync. Wait for a signal, then press Sync.");
            }
        }).then(function () {
            syncing = false;
        });
    }

    function refreshFromOffice() {
        if (!navigator.onLine) {
            return drawSaves();
        }
        return fetch("/field/api/bootstrap", { credentials: "same-origin" }).then(function (res) {
            if (!res.ok) {
                throw new Error("boot");
            }
            return res.json();
        }).then(function (data) {
            var reviews = data.reviews || [];
            return allEntries().then(function (rows) {
                var chain = Promise.resolve();
                rows.forEach(function (row) {
                    var found = resultFor(reviews, row.client_id);
                    if (found && (found.review_status === "approved" || found.review_status === "rejected")) {
                        chain = chain.then(function () {
                            return deleteEntry(row.client_id);
                        });
                    }
                });
                return chain;
            });
        }).then(function () {
            return drawSaves();
        }).catch(function () {
            return drawSaves();
        });
    }

    function isAccepted(row) {
        return !!(row && (row.review_status === "approved" || row.send_status === "locked"));
    }

    function statusWords(row) {
        if (isAccepted(row)) {
            return "Accepted";
        }
        if (row.send_status === "sent") {
            return "Synced. Waiting for office.";
        }
        if (row.send_status === "failed") {
            return "Could not sync. Tap Sync to try again.";
        }
        return "Saved on this phone";
    }

    function placeLine(row) {
        var project = String(row.project_name || "").trim();
        var place = String(row.place_name || "").trim();
        if (project && place) {
            return project + " / " + place;
        }
        return project || place;
    }

    function drawSaves() {
        var root = document.getElementById("saves");
        if (!root) {
            return;
        }
        allEntries().then(function (rows) {
            var keep = [];
            var chain = Promise.resolve();
            rows.forEach(function (row) {
                if (isClearedFromLog(row)) {
                    chain = chain.then(function () {
                        return deleteEntry(row.client_id);
                    });
                } else {
                    keep.push(row);
                }
            });
            return chain.then(function () {
                return keep;
            });
        }).then(function (rows) {
            rows.sort(function (a, b) {
                if (a.entry_date === b.entry_date) {
                    return 0;
                }
                return a.entry_date > b.entry_date ? -1 : 1;
            });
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
    function compressPhoto(file, done) {
        var img = new Image();
        var url = URL.createObjectURL(file);
        img.onload = function () {
            var w = img.width;
            var h = img.height;
            var canvas;
            var ctx;
            if (w > 1280) {
                h = Math.round(h * 1280 / w);
                w = 1280;
            }
            canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            ctx = canvas.getContext("2d");
            ctx.drawImage(img, 0, 0, w, h);
            canvas.toBlob(function (blob) {
                URL.revokeObjectURL(url);
                if (blob && blob.size <= MAX_PHOTO_BYTES) {
                    done(blob);
                    return;
                }
                canvas.toBlob(function (small) {
                    done(small && small.size <= MAX_PHOTO_BYTES ? small : null);
                }, "image/jpeg", 0.5);
            }, "image/jpeg", 0.7);
        };
        img.onerror = function () {
            URL.revokeObjectURL(url);
            done(null);
        };
        img.src = url;
    }

    function radioGroup(name, legend) {
        var wrap = document.createElement("div");
        var title = document.createElement("p");
        var row = document.createElement("div");
        var yesId = name + "-yes";
        var noId = name + "-no";
        title.className = "fl-label";
        title.textContent = legend;
        row.className = "fl-yesno";
        row.innerHTML =
            "<label for=\"" + yesId + "\"><input type=\"radio\" id=\"" + yesId + "\" name=\"" + name + "\" value=\"yes\"> Yes</label>" +
            "<label for=\"" + noId + "\"><input type=\"radio\" id=\"" + noId + "\" name=\"" + name + "\" value=\"no\"> No</label>";
        wrap.appendChild(title);
        wrap.appendChild(row);
        return wrap;
    }

    function queryValue(name) {
        var params = new URLSearchParams(window.location.search);
        return params.get(name) || "";
    }

    function setNumField(input, value) {
        if (!input) {
            return;
        }
        if (value === null || value === undefined || value === "") {
            return;
        }
        input.value = String(value);
    }

    function hasCoord(value) {
        return value !== null && value !== undefined && value !== "" && !isNaN(Number(value));
    }

    function setRadio(name, value) {
        var el = document.querySelector("input[name=\"" + name + "\"][value=\"" + value + "\"]");
        if (el) {
            el.checked = true;
        }
    }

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

    function sameLabel(a, b) {
        return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
    }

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
            if (locStatus) {
                locStatus.textContent = "Got it. " + geo.latitude.toFixed(4) + ", " + geo.longitude.toFixed(4);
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

    function addPhotoCard(blob, saved) {
        var list = document.getElementById("photo-list");
        var card = document.createElement("div");
        var cropEditor = document.createElement("div");
        var cropFrame = document.createElement("div");
        var img = document.createElement("img");
        var cropHint = document.createElement("p");
        var cropControls = document.createElement("div");
        var cropXLabel = document.createElement("label");
        var cropXSlider = document.createElement("input");
        var cropYLabel = document.createElement("label");
        var cropYSlider = document.createElement("input");
        var nameLabel = document.createElement("label");
        var nameInput = document.createElement("input");
        var guardWrap = document.createElement("div");
        var guardLabel = document.createElement("label");
        var guardInput = document.createElement("input");
        var order = nextPhotoOrder();
        var consentName;
        var childName;
        var preview;
        var cropX = saved && saved.crop_x != null ? Number(saved.crop_x) : 50;
        var cropY = saved && saved.crop_y != null ? Number(saved.crop_y) : 50;
        var photoDraft;
        if (isNaN(cropX)) cropX = 50;
        if (isNaN(cropY)) cropY = 50;
        cropX = Math.max(0, Math.min(100, Math.round(cropX)));
        cropY = Math.max(0, Math.min(100, Math.round(cropY)));
        if (saved && saved.photo_order !== null && saved.photo_order !== undefined && saved.photo_order !== "") {
            order = Number(saved.photo_order);
        }
        consentName = "consent_" + order;
        childName = "child_" + order;
        preview = URL.createObjectURL(blob);

        card.className = "fl-photo";
        cropEditor.className = "photo-crop-editor";
        cropEditor.setAttribute("data-photo-crop", "true");
        cropEditor.dataset.cropX = String(cropX);
        cropEditor.dataset.cropY = String(cropY);
        cropFrame.className = "photo-crop-frame";
        img.className = "photo-crop-image";
        img.src = preview;
        img.alt = "Photo";
        cropHint.className = "photo-crop-hint";
        cropHint.textContent = "Drag the photo, or use the sliders, to choose what appears in the 16:9 map preview.";
        cropControls.className = "photo-crop-controls";
        cropXLabel.className = "photo-crop-axis-label";
        cropXLabel.textContent = "Move left or right";
        cropXSlider.className = "photo-crop-axis";
        cropXSlider.type = "range";
        cropXSlider.min = "0";
        cropXSlider.max = "100";
        cropXSlider.value = String(cropX);
        cropXSlider.setAttribute("data-crop-axis", "x");
        cropXLabel.appendChild(cropXSlider);
        cropYLabel.className = "photo-crop-axis-label";
        cropYLabel.textContent = "Move up or down";
        cropYSlider.className = "photo-crop-axis";
        cropYSlider.type = "range";
        cropYSlider.min = "0";
        cropYSlider.max = "100";
        cropYSlider.value = String(cropY);
        cropYSlider.setAttribute("data-crop-axis", "y");
        cropYLabel.appendChild(cropYSlider);
        cropControls.appendChild(cropXLabel);
        cropControls.appendChild(cropYLabel);
        nameLabel.textContent = "Name";
        nameLabel.setAttribute("for", "person_" + order);
        nameInput.id = "person_" + order;
        nameInput.type = "text";
        nameInput.autocomplete = "given-name";
        guardWrap.hidden = true;
        guardLabel.textContent = "Guardian name";
        guardLabel.setAttribute("for", "guard_" + order);
        guardInput.id = "guard_" + order;
        guardInput.type = "text";

        cropFrame.appendChild(img);
        cropEditor.appendChild(cropFrame);
        cropEditor.appendChild(cropHint);
        cropEditor.appendChild(cropControls);
        card.appendChild(cropEditor);
        card.appendChild(nameLabel);
        card.appendChild(nameInput);
        card.appendChild(radioGroup(consentName, "OK to use photo?"));
        card.appendChild(radioGroup(childName, "Is this person a child?"));
        guardWrap.appendChild(guardLabel);
        guardWrap.appendChild(guardInput);
        card.appendChild(guardWrap);
        list.appendChild(card);
        if (window.setupPhotoCrop) {
            try {
                window.setupPhotoCrop(cropEditor);
            } catch (err) {
                // Keep the selected image visible even if a device browser cannot start crop controls.
                cropHint.textContent = "Photo added. You can adjust its map framing later from the admin page.";
            }
        }

        var childInputs = card.querySelectorAll("input[name=\"" + childName + "\"]");
        var i;
        for (i = 0; i < childInputs.length; i += 1) {
            childInputs[i].addEventListener("change", function () {
                guardWrap.hidden = this.value !== "yes";
            });
        }

        if (saved) {
            nameInput.value = saved.person_first_name || "";
            if (saved.consent_ok) {
                setRadio(consentName, "yes");
            }
            if (saved.is_child) {
                setRadio(childName, "yes");
                guardWrap.hidden = false;
                guardInput.value = saved.guardian_first_name || "";
            } else {
                setRadio(childName, "no");
            }
        }

        photoDraft = {
            photo_order: order,
            blob: blob,
            mime: "image/jpeg",
            crop_x: cropX,
            crop_y: cropY,
            card: card,
            nameInput: nameInput,
            guardInput: guardInput,
            consentName: consentName,
            childName: childName
        };
        cropEditor.addEventListener("photo-crop-change", function (event) {
            photoDraft.crop_x = event.detail.x;
            photoDraft.crop_y = event.detail.y;
        });
        photosDraft.push(photoDraft);
    }

    function radioValue(name) {
        var el = document.querySelector("input[name=\"" + name + "\"]:checked");
        return el ? el.value : "";
    }

    function setupRecord() {
        var form = document.getElementById("record-form");
        var dateField = document.getElementById("entry_date");
        var add = document.getElementById("add-photo");
        var projects;
        var places;
        if (!form) {
            return;
        }
        projects = setupCombo("project_name", "project-catalog", "project-suggest");
        places = setupCombo("place_name", "place-catalog", "place-suggest");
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
        var locBtn = document.getElementById("use-location");
        var locStatus = document.getElementById("location-status");
        if (locBtn) {
            locBtn.addEventListener("click", function () {
                if (!navigator.geolocation) {
                    if (locStatus) {
                        locStatus.textContent = "Could not get location. Try again.";
                    }
                    return;
                }
                navigator.geolocation.getCurrentPosition(function (pos) {
                    geo.latitude = pos.coords.latitude;
                    geo.longitude = pos.coords.longitude;
                    if (locStatus) {
                        locStatus.textContent = "Got it. " + pos.coords.latitude.toFixed(4) + ", " + pos.coords.longitude.toFixed(4);
                    }
                }, function () {
                    if (locStatus) {
                        locStatus.textContent = "Could not get location. Try again.";
                    }
                }, {
                    enableHighAccuracy: false,
                    timeout: 8000,
                    maximumAge: 300000
                });
            });
        }
        if (add) {
            add.addEventListener("change", function () {
                var file = add.files && add.files[0];
                add.value = "";
                if (!file) {
                    return;
                }
                compressPhoto(file, function (blob) {
                    if (blob) {
                        addPhotoCard(blob);
                        return;
                    }
                    window.alert("That photo could not be added. Use a JPEG up to 3 MB.");
                });
            });
        }
        form.addEventListener("submit", function (event) {
            event.preventDefault();
            var photos = [];
            var blocked = false;
            var i;
            if (formLocked) {
                return;
            }
            for (i = 0; i < keptPhotos.length; i += 1) {
                photos.push(keptPhotos[i]);
            }
            // Only include newly staged photos with recorded consent and guardian details when needed.
            photosDraft.forEach(function (item) {
                var consent = radioValue(item.consentName);
                var child = radioValue(item.childName) === "yes";
                var name = item.nameInput.value.trim();
                var guardian = child ? item.guardInput.value.trim() : "";
                if (consent !== "yes") {
                    return;
                }
                if (!name || radioValue(item.childName) === "" || (child && !guardian)) {
                    blocked = true;
                    return;
                }
                photos.push({
                    photo_order: item.photo_order,
                    blob: item.blob,
                    mime: item.mime,
                    crop_x: item.crop_x,
                    crop_y: item.crop_y,
                    consent_ok: true,
                    is_child: child,
                    person_first_name: name,
                    guardian_first_name: guardian
                });
            });
            if (blocked) {
                window.alert("For each photo, add a name. If the person is a child, add a guardian name.");
                return;
            }
            var projectName = form.project_name.value.trim();
            var placeName = form.place_name.value.trim();
            var entry = {
                client_id: editingId || newId(),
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
            // Wait for the local write before leaving the form. Sync can happen later.
            putEntry(entry).then(function () {
                location.href = "/field";
            });
        });
        if (!editingId) {
            return;
        }
        var saveBtn = form.querySelector("button[type=\"submit\"]");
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

    function isStandaloneApp() {
        return (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
            navigator.standalone === true;
    }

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
        navigator.serviceWorker.register("/field/sw.js", { scope: "/field" });
    }

    drawSaves();
    setupRecord();
    setupInstallHelp();

    var syncBtn = document.getElementById("sync-now");
    if (syncBtn) {
        syncBtn.addEventListener("click", function () {
            sendPending(true);
        });
    }

    if (document.getElementById("saves")) {
        sendPending(false);
        window.addEventListener("online", function () {
            sendPending(false);
        });
        // Warm the record page for offline use without prefetching on slow links.
        if (!isSlowLink()) {
            fetch("/field/record", { credentials: "same-origin" }).catch(function () {});
        }
    } else if (document.getElementById("record-form") && !editingId) {
        sendPending(false);
        window.addEventListener("online", function () {
            sendPending(false);
        });
    }
})();
