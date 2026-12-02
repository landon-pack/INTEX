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
            date: row.dataset.date,
            description: row.dataset.description,
            story: row.dataset.story,
            photoUrl: row.dataset.photoUrl,
            photoCaption: row.dataset.photoCaption,
            cardId: row.dataset.cardId
        };
    }).filter(function (entry) {
        return Number.isFinite(entry.latitude) && Number.isFinite(entry.longitude);
    });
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

function makeInfoWindowContent(entry) {
    // Use textContent so names and stories are displayed as text, never as HTML.
    let content = document.createElement("div");
    content.className = "impact-info-window";
    if (entry.photoUrl) {
        let image = document.createElement("img");
        image.src = entry.photoUrl;
        image.alt = entry.photoCaption || ("Approved field photo for " + entry.title);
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
    location.textContent = entry.location + " · " + entry.date;
    content.appendChild(location);

    let descriptionText = entry.story || entry.description;
    if (descriptionText) {
        let description = document.createElement("p");
        description.textContent = descriptionText;
        content.appendChild(description);
    }

    let detailsLink = document.createElement("a");
    detailsLink.href = "#" + entry.cardId;
    detailsLink.textContent = "View visit details";
    content.appendChild(detailsLink);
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

        entries.forEach(function (entry) {
            let pin = document.createElement("div");
            pin.className = "impact-google-marker";
            pin.textContent = entry.number;
            let marker = new AdvancedMarkerElement({
                map: map,
                position: { lat: entry.latitude, lng: entry.longitude },
                title: entry.title + " — " + entry.kind,
                content: pin
            });
            marker.addEventListener("gmp-click", function () {
                infoWindow.setContent(makeInfoWindowContent(entry));
                infoWindow.open({ map: map, anchor: marker });
            });
            bounds.extend({ lat: entry.latitude, lng: entry.longitude });
        });

        if (entries.length > 1) map.fitBounds(bounds, 36);
        else if (entries.length === 1) map.setCenter({ lat: entries[0].latitude, lng: entries[0].longitude });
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

showGoogleImpactMap();
