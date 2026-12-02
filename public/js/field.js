(function () {
    var DB_NAME = "src-field";
    var STORE = "entries";
    var photosDraft = [];
    var geo = { latitude: null, longitude: null };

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

    function matchListId(listId, typed) {
        var list = document.getElementById(listId);
        var name = String(typed || "").trim().toLowerCase();
        var opts;
        var i;
        var opt;
        if (!list || !name) {
            return null;
        }
        opts = list.querySelectorAll("option");
        for (i = 0; i < opts.length; i += 1) {
            opt = opts[i];
            if (String(opt.value || "").trim().toLowerCase() === name) {
                return numOrNull(opt.getAttribute("data-id"));
            }
        }
        return null;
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

    function resultStatus(list, clientId) {
        var i;
        var row;
        for (i = 0; i < list.length; i += 1) {
            row = list[i];
            if (row && String(row.client_id) === String(clientId)) {
                return row.status || row.send_status || "";
            }
        }
        return "";
    }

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

    function sendPending() {
        if (!navigator.onLine) {
            return Promise.resolve();
        }
        return allEntries().then(function (rows) {
            var pending = rows.filter(function (row) {
                return row.send_status !== "sent";
            });
            if (!pending.length) {
                return;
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
                        var status = resultStatus(details, row.client_id);
                        var ok = details.length === 0 || status === "saved" || status === "sent" || status === "ok" || status === "conflict";
                        if (!ok) {
                            row.send_status = "failed";
                            return putEntry(row);
                        }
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
                return fails;
            }).then(function () {
                drawSaves();
            });
        }).catch(function () {
            return;
        });
    }

    function statusWords(row) {
        if (row.send_status === "sent") {
            return "Sent";
        }
        if (row.send_status === "failed") {
            return "Not sent yet. Will try again.";
        }
        return "Saved on this phone";
    }

    function drawSaves() {
        var root = document.getElementById("saves");
        if (!root) {
            return;
        }
        allEntries().then(function (rows) {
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
                var btn;
                card.className = "fl-save";
                p = document.createElement("p");
                p.textContent = row.entry_date === todayStr() ? "Today" : row.entry_date;
                card.appendChild(p);
                p = document.createElement("p");
                p.textContent = statusWords(row);
                card.appendChild(p);
                if (row.send_status === "failed") {
                    btn = document.createElement("button");
                    btn.type = "button";
                    btn.className = "fl-btn fl-btn-main";
                    btn.textContent = "Try again";
                    btn.addEventListener("click", function () {
                        sendPending();
                    });
                    card.appendChild(btn);
                }
                root.appendChild(card);
            });
        }).catch(function () {
            root.innerHTML = "<p class=\"fl-empty\">Could not load saves.</p>";
        });
    }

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
                if (blob && blob.size <= 1000000) {
                    done(blob);
                    return;
                }
                canvas.toBlob(function (small) {
                    done(small && small.size <= 1000000 ? small : null);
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

    function addPhotoCard(blob) {
        var list = document.getElementById("photo-list");
        var card = document.createElement("div");
        var img = document.createElement("img");
        var nameLabel = document.createElement("label");
        var nameInput = document.createElement("input");
        var guardWrap = document.createElement("div");
        var guardLabel = document.createElement("label");
        var guardInput = document.createElement("input");
        var order = photosDraft.length + 1;
        var consentName = "consent_" + order;
        var childName = "child_" + order;
        var preview = URL.createObjectURL(blob);

        card.className = "fl-photo";
        img.src = preview;
        img.alt = "Photo";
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

        card.appendChild(img);
        card.appendChild(nameLabel);
        card.appendChild(nameInput);
        card.appendChild(radioGroup(consentName, "OK to use photo?"));
        card.appendChild(radioGroup(childName, "Is this person a child?"));
        guardWrap.appendChild(guardLabel);
        guardWrap.appendChild(guardInput);
        card.appendChild(guardWrap);
        list.appendChild(card);

        var childInputs = card.querySelectorAll("input[name=\"" + childName + "\"]");
        var i;
        for (i = 0; i < childInputs.length; i += 1) {
            childInputs[i].addEventListener("change", function () {
                guardWrap.hidden = this.value !== "yes";
            });
        }

        photosDraft.push({
            photo_order: order,
            blob: blob,
            mime: "image/jpeg",
            card: card,
            nameInput: nameInput,
            guardInput: guardInput,
            consentName: consentName,
            childName: childName
        });
    }

    function radioValue(name) {
        var el = document.querySelector("input[name=\"" + name + "\"]:checked");
        return el ? el.value : "";
    }

    function setupRecord() {
        var form = document.getElementById("record-form");
        var dateField = document.getElementById("entry_date");
        var add = document.getElementById("add-photo");
        if (!form) {
            return;
        }
        if (dateField) {
            if (!dateField.value) {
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
                    }
                });
            });
        }
        form.addEventListener("submit", function (event) {
            event.preventDefault();
            var photos = [];
            var blocked = false;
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
                client_id: newId(),
                project_name: projectName,
                place_name: placeName,
                project_id: matchListId("project-names", projectName),
                community_id: matchListId("place-names", placeName),
                entry_date: dateField.value || todayStr(),
                people_served: numOrNull(form.people_served.value),
                employees: null,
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
            putEntry(entry).then(function () {
                location.href = "/field";
            });
        });
    }

    if ("serviceWorker" in navigator) {
        navigator.serviceWorker.register("/field/sw.js", { scope: "/field" });
    }

    drawSaves();
    setupRecord();

    if (document.getElementById("saves") || document.getElementById("record-form")) {
        sendPending();
        window.addEventListener("online", function () {
            sendPending();
        });
        fetch("/field/record", { credentials: "same-origin" }).catch(function () {});
    }
})();
