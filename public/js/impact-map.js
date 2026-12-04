// Links each map pin to the approved field visit it represents.
// The server provides only approved, consent-checked map details in these elements.
let mapElement = document.getElementById("impact-google-map");
let staticMap = document.getElementById("impact-static-map");
let mapCaption = document.querySelector(".impact-map-caption");
let mapRows = Array.from(document.querySelectorAll(".impact-map-entry"));

// Handles map entries.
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
            cropX: row.dataset.cropX,
            cropY: row.dataset.cropY,
            cropZoom: row.dataset.cropZoom,
            photoCaption: row.dataset.photoCaption,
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

// Creates project details.
function makeProjectDetails(entry) {
    // Use textContent so names and stories are displayed as text, never as HTML.
    let content = document.createElement("div");
    content.className = "impact-info-window";
    if (entry.photoUrl) {
        let frame = document.createElement("div");
        frame.className = "field-photo-frame";
        frame.style.setProperty("--crop-x", entry.cropX + "%");
        frame.style.setProperty("--crop-y", entry.cropY + "%");
        frame.style.setProperty("--crop-scale", entry.cropZoom / 100);
        let image = document.createElement("img");
        image.src = entry.photoUrl;
        image.alt = entry.photoCaption || ("Approved field photo for " + entry.title);
        frame.appendChild(image);
        content.appendChild(frame);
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

// Creates the marker popup with navigation when several visits share one location.
function makeInfoWindowContent(projectEntries) {
    let content = document.createElement("div");
    content.className = "impact-info-window";
    let selectedIndex = 0;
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

    // Updates the open map popup to the selected project in its location group.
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

// Shows google impact map.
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
        let AdvancedMarkerElement = libraries[1].AdvancedMarkerElement;
        mapElement.hidden = false;
        let map = new Map(mapElement, {
            center: { lat: -9.6, lng: 160.2 },
            zoom: 6,
            maxZoom: 8,
            mapId: mapElement.dataset.mapId,
            mapTypeControl: false,
            streetViewControl: false
        });
        let bounds = new google.maps.LatLngBounds();

        let activeMarkers = [];
        let lastClusterZoom;

        // Shows map clusters.
        function showMapClusters() {
            let zoom = map.getZoom();
            // Panning doesn't change which pins are close enough to group.
            if (zoom == null || zoom === lastClusterZoom) return;
            lastClusterZoom = zoom;
            activeMarkers.forEach(function (marker) { marker.map = null; });
            activeMarkers = [];

            clusterMapEntries(entries, zoom).forEach(function (pinGroup) {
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
                    openProjectCard(pinGroup.entries, marker);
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
        // The card belongs to the map controls, so redrawing pins cannot dismiss it.
        let cardControl = document.createElement("div");
        cardControl.className = "impact-card-control";
        map.controls[google.maps.ControlPosition.TOP_RIGHT].push(cardControl);
        google.maps.OverlayView.preventMapHitsAndGesturesFrom(cardControl);
        cardControl.appendChild(projectCard);
        staticMap.hidden = true;
        if (mapCaption) mapCaption.textContent = "";
    } catch (error) {
        // Keep the illustrated map and the visit list if the external map cannot load.
        mapElement.hidden = true;
        staticMap.hidden = false;
        staticMap.appendChild(projectCard);
        console.error("Google map could not be loaded.", error);
    }
}

let projectCard = document.getElementById("impact-static-popup");
let cardContent = document.getElementById("impact-static-popup-content");
let closeCard = document.getElementById("impact-static-popup-close");
let selectedMarker;

// Opens the project detail card for the selected marker or cluster.
function openProjectCard(entries, marker) {
    selectedMarker = marker;
    cardContent.replaceChildren(makeInfoWindowContent(entries));
    projectCard.hidden = false;
    projectCard.scrollTop = 0;
    closeCard.focus({ preventScroll: true });
}

// Closes the selected project detail card and restores map focus.
function closeProjectCard() {
    projectCard.hidden = true;
    if (selectedMarker && selectedMarker.isConnected) selectedMarker.focus({ preventScroll: true });
}

document.querySelectorAll(".impact-map-marker").forEach(function (marker) {
    marker.addEventListener("click", function (event) {
        let entries = mapEntries();
        let pinGroup = groupMapEntries(entries)[Number(marker.dataset.mapGroupIndex)];
        if (!pinGroup) return;
        event.preventDefault();
        openProjectCard(pinGroup.entries, marker);
    });
});

if (closeCard && projectCard) {
    closeCard.addEventListener("click", closeProjectCard);
    document.addEventListener("keydown", function (event) {
        if (event.key === "Escape" && !projectCard.hidden) closeProjectCard();
    });
}

showGoogleImpactMap();
