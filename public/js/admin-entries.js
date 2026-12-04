// Refresh the Entries list when a field worker syncs a new matching record.
(function () {
    var watch = document.querySelector("[data-entry-watch]");
    if (!watch) return;

    var total = Number(watch.getAttribute("data-total")) || 0;
    var latestEntryId = Number(watch.getAttribute("data-latest-entry-id")) || 0;

    var checking = false;
    var changed = false;

    // Checks for entries.
    function checkForEntries() {
        if (document.visibilityState === "hidden" || checking) return;
        if (changed) { window.location.reload(); return; }
        checking = true;
        var url = new URL(window.location.href);
        url.searchParams.set("check", "1");
        fetch(url.toString(), {
            credentials: "same-origin",
            cache: "no-store",
            headers: { Accept: "application/json" }
        }).then(function (response) {
            if (!response.ok || response.redirected) throw new Error("entry check failed");
            return response.json();
        }).then(function (data) {
            if (Number(data.total) !== total || Number(data.latest_entry_id) !== latestEntryId) {
                window.location.reload();
            }
        }).catch(function () {
            // A temporary network problem should not interrupt staff work.
        }).then(function () { checking = false; });
    }

    if (window.EventSource) {
        var events = new EventSource("/admin/entries/events");
        events.addEventListener("entries", function () {
            changed = true;
            checkForEntries();
        });
        events.addEventListener("ready", checkForEntries);
        window.addEventListener("pagehide", function () { events.close(); });
    }
    // Also detects writes handled by another server or a proxy without streaming.
    window.setInterval(checkForEntries, 1000);
    document.addEventListener("visibilitychange", checkForEntries);
    window.addEventListener("online", checkForEntries);
    checkForEntries();
    window.addEventListener("focus", checkForEntries);
})();
