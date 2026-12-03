// The server provides only approved, consent-checked map details in these elements.
let mapElement = document.getElementById("impact-google-map");
let staticMap = document.getElementById("impact-static-map");
let mapCaption = document.querySelector(".impact-map-caption");
let mapRows = Array.from(document.querySelectorAll(".impact-map-entry"));

function mapEntries() {
    return mapRows.map(function (row) {
        return {
            latitude: Number(row.dataset.latitude),
            longitude: Number(row.dataset.longitude),
            number: row.dataset.number,
            title: row.dataset.title,
            kind: row.dataset.kind,
            location: row.dataset.location,
            description: row.dataset.description,
            story: row.dataset.story,
            photoUrl: row.dataset.photoUrl,
            photoCaption: row.dataset.photoCaption,
            photoCropX: Number(row.dataset.photoCropX) || 0,
            photoCropY: Number(row.dataset.photoCropY) || 0,
            cardId: row.dataset.cardId
        };
    }).filter(function (entry) {
        return Number.isFinite(entry.latitude) && Number.isFinite(entry.longitude);
    });
}

// Visits saved at the same map position share one marker and can be browsed in its card.
function groupMapEntries(entries) {
    let groups = [];
    entries.forEach(function (entry) {
        let locationKey = entry.latitude.toFixed(5) + "," + entry.longitude.toFixed(5);
        let group = groups.find(function (pinGroup) { return pinGroup.locationKey === locationKey; });
        if (!group) {
            group = { locationKey: locationKey, entries: [] };
            groups.push(group);
        }
        group.entries.push(entry);
    });
    return groups;
}

// At the current zoom, combine pins that would draw almost on top of each other.
function clusterMapEntries(entries, zoom) {
    let groups = [];
    let mapScale = 256 * Math.pow(2, zoom || 6);
    entries.forEach(function (entry) {
        let latitudeRadians = entry.latitude * Math.PI / 180;
        let worldX = ((entry.longitude + 180) / 360) * mapScale;
        let worldY = (0.5 - Math.log((1 + Math.sin(latitudeRadians)) /
            (1 - Math.sin(latitudeRadians))) / (4 * Math.PI)) * mapScale;
        let group = groups.find(function (pinGroup) {
            return Math.hypot(worldX - pinGroup.centerX, worldY - pinGroup.centerY) < 44;
        });

        if (!group) {
            groups.push({ entries: [entry], centerX: worldX, centerY: worldY });
            return;
        }

        group.entries.push(entry);
        group.centerX = group.entries.reduce(function (total, item) {
            let itemX = ((item.longitude + 180) / 360) * mapScale;
            return total + itemX;
        }, 0) / group.entries.length;
        group.centerY = group.entries.reduce(function (total, item) {
            let itemRadians = item.latitude * Math.PI / 180;
            let itemY = (0.5 - Math.log((1 + Math.sin(itemRadians)) /
                (1 - Math.sin(itemRadians))) / (4 * Math.PI)) * mapScale;
            return total + itemY;
        }, 0) / group.entries.length;
    });
    return groups;
}

// Load Google Maps only when this page has a key, map ID, and mapped visits.
function loadGoogleMaps(apiKey) {
    return new Promise(function (resolve, reject) {
        window.impactGoogleMapsReady = resolve;
        let script = document.createElement("script");
        let url = new URL("https://maps.googleapis.com/maps/api/js");
        url.searchParams.set("key", apiKey);
        url.searchParams.set("loading", "async");
        url.searchParams.set("libraries", "marker");
        url.searchParams.set("v", "weekly");
        url.searchParams.set("callback", "impactGoogleMapsReady");
        script.src = url.toString();
        script.async = true;
        script.onerror = reject;
        document.head.appendChild(script);
    });
}

function makeProjectDetails(entry) {
    // Use textContent so names and stories are displayed as text, never as HTML.
    let content = document.createElement("div");
    content.className = "impact-info-window";
    if (entry.photoUrl) {
        let image = document.createElement("img");
        image.src = entry.photoUrl;
        image.alt = entry.photoCaption || ("Approved field photo for " + entry.title);
        image.style.objectPosition = entry.photoCropX + "% " + entry.photoCropY + "%";
        content.appendChild(image);
    }

    let kind = document.createElement("p");
    kind.className = "impact-kind";
    kind.textContent = entry.kind;
    content.appendChild(kind);

    let title = document.createElement("h3");
    title.textContent = entry.title;
    content.appendChild(title);

    let location = document.createElement("p");
    location.textContent = entry.location;
    content.appendChild(location);

    let descriptionText = entry.story || entry.description;
    if (descriptionText) {
        let description = document.createElement("p");
        description.textContent = descriptionText;
        content.appendChild(description);
    }

    if (entry.cardId) {
        let detailsLink = document.createElement("a");
        detailsLink.href = "#" + entry.cardId;
        detailsLink.textContent = "View project details";
        content.appendChild(detailsLink);
    }
    return content;
}

// Keep the project highlight thumbnails focused on the same part admins selected.
document.querySelectorAll(".impact-project-photo").forEach(function (image) {
    let x = Number(image.dataset.photoCropX);
    let y = Number(image.dataset.photoCropY);
    image.style.objectPosition = (Number.isFinite(x) ? x : 50) + "% " + (Number.isFinite(y) ? y : 50) + "%";
});

function makeInfoWindowContent(projectEntries, startIndex) {
    let content = document.createElement("div");
    content.className = "impact-info-window";
    let selectedIndex = Math.max(0, Math.min(Number(startIndex) || 0, projectEntries.length - 1));
    let details = document.createElement("div");
    let navigation = null;
    let previous = null;
    let next = null;
    let status = null;

    if (projectEntries.length > 1) {
        navigation = document.createElement("div");
        navigation.className = "impact-info-navigation";
        previous = document.createElement("button");
        previous.type = "button";
        previous.textContent = "‹ Previous";
        previous.setAttribute("aria-label", "Previous project");
        status = document.createElement("span");
        status.setAttribute("aria-live", "polite");
        next = document.createElement("button");
        next.type = "button";
        next.textContent = "Next ›";
        next.setAttribute("aria-label", "Next project");
        navigation.append(previous, status, next);
        content.appendChild(navigation);
    }

    content.appendChild(details);

    function showSelectedProject() {
        details.replaceChildren(makeProjectDetails(projectEntries[selectedIndex]));
        if (status) {
            status.textContent = "Project " + (selectedIndex + 1) + " of " + projectEntries.length;
            previous.disabled = selectedIndex === 0;
            next.disabled = selectedIndex === projectEntries.length - 1;
        }
    }

    if (previous && next) {
        previous.addEventListener("click", function () {
            if (selectedIndex > 0) selectedIndex -= 1;
            showSelectedProject();
        });
        next.addEventListener("click", function () {
            if (selectedIndex < projectEntries.length - 1) selectedIndex += 1;
            showSelectedProject();
        });
    }

    showSelectedProject();
    return content;
}

async function showGoogleImpactMap() {
    if (!mapElement || !staticMap || !mapElement.dataset.apiKey ||
        !mapElement.dataset.mapId) return;

    let entries = mapEntries();

    try {
        await loadGoogleMaps(mapElement.dataset.apiKey);
        let libraries = await Promise.all([
            google.maps.importLibrary("maps"),
            google.maps.importLibrary("marker")
        ]);
        let Map = libraries[0].Map;
        let InfoWindow = libraries[0].InfoWindow;
        let AdvancedMarkerElement = libraries[1].AdvancedMarkerElement;
        let map = new Map(mapElement, {
            center: { lat: -9.6, lng: 160.2 },
            zoom: 6,
            maxZoom: 8,
            mapId: mapElement.dataset.mapId,
            mapTypeControl: false,
            streetViewControl: false
        });
        let infoWindow = new InfoWindow();
        let bounds = new google.maps.LatLngBounds();

        let activeMarkers = [];

        function showMapClusters() {
            infoWindow.close();
            activeMarkers.forEach(function (marker) { marker.map = null; });
            activeMarkers = [];

            clusterMapEntries(entries, map.getZoom()).forEach(function (pinGroup) {
                let entry = pinGroup.entries[0];
                let pin = document.createElement("div");
                pin.className = "impact-google-marker";
                pin.textContent = String(pinGroup.entries.length);
                let marker = new AdvancedMarkerElement({
                    map: map,
                    position: { lat: entry.latitude, lng: entry.longitude },
                    title: pinGroup.entries.length > 1
                        ? pinGroup.entries.length + " project entries grouped here"
                        : entry.title + " — " + entry.kind,
                    gmpClickable: true,
                    content: pin
                });
                marker.addEventListener("gmp-click", function () {
                    infoWindow.setContent(makeInfoWindowContent(pinGroup.entries));
                    infoWindow.open({ map: map, anchor: marker });
                });
                activeMarkers.push(marker);
            });
        }

        entries.forEach(function (entry) {
            bounds.extend({ lat: entry.latitude, lng: entry.longitude });
        });

        if (entries.length > 1) map.fitBounds(bounds, 36);
        else if (entries.length === 1) map.setCenter({ lat: entries[0].latitude, lng: entries[0].longitude });
        showMapClusters();
        map.addListener("idle", showMapClusters);
        mapElement.hidden = false;
        staticMap.hidden = true;
        if (mapCaption) {
            mapCaption.textContent = entries.length
                ? "Markers use approved field app coordinates. Select a marker for visit details."
                : "No approved field visits with map coordinates yet. The map will update as entries are approved.";
        }
    } catch (error) {
        // Keep the illustrated map and the visit list if the external map cannot load.
        console.error("Google map could not be loaded.", error);
    }
}

// The illustrated fallback map uses the same data to show a small detail card.
let staticPopup = document.getElementById("impact-static-popup");
let staticPopupContent = document.getElementById("impact-static-popup-content");
let closeStaticPopup = document.getElementById("impact-static-popup-close");
document.querySelectorAll(".impact-map-marker").forEach(function (marker) {
    marker.addEventListener("click", function (event) {
        let entries = mapEntries();
        let pinGroup = groupMapEntries(entries)[Number(marker.dataset.mapGroupIndex)];
        if (!pinGroup || !staticPopup || !staticPopupContent) return;
        event.preventDefault();
        staticPopupContent.replaceChildren(makeInfoWindowContent(entries, Number(pinGroup.entries[0].number) - 1));
        staticPopup.hidden = false;
    });
});

if (closeStaticPopup && staticPopup) {
    closeStaticPopup.addEventListener("click", function () { staticPopup.hidden = true; });
    document.addEventListener("keydown", function (event) {
        if (event.key === "Escape") staticPopup.hidden = true;
    });
}

showGoogleImpactMap();
