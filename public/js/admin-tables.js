// Keep every staff table to ten visible records and provide local page controls.
(function () {
    var PAGE_SIZE = 10;

    // Handles paginate.
    function paginate(table, tableIndex) {
        var body = table.tBodies && table.tBodies[0];
        if (!body) return;
        var rows = Array.prototype.slice.call(body.rows);
        if (rows.length <= PAGE_SIZE) return;

        var page = 1;
        var pages = Math.ceil(rows.length / PAGE_SIZE);
        var nav = document.createElement("nav");
        nav.className = "sf-toolbar sf-table-pagination";
        nav.setAttribute("aria-label", "Table pages");

        var previous = document.createElement("button");
        previous.type = "button";
        previous.className = "sf-btn";
        previous.textContent = "Previous";

        var status = document.createElement("span");
        status.className = "sf-meta";
        status.setAttribute("aria-live", "polite");

        var next = document.createElement("button");
        next.type = "button";
        next.className = "sf-btn";
        next.textContent = "Next";

        // Renders the record form with the current values and any validation message.
        function render() {
            rows.forEach(function (row, index) {
                row.hidden = index < (page - 1) * PAGE_SIZE || index >= page * PAGE_SIZE;
            });
            previous.disabled = page === 1;
            next.disabled = page === pages;
            status.textContent = "Page " + page + " of " + pages;
        }

        previous.addEventListener("click", function () {
            if (page > 1) page -= 1;
            render();
        });
        next.addEventListener("click", function () {
            if (page < pages) page += 1;
            render();
        });

        nav.appendChild(previous);
        nav.appendChild(status);
        nav.appendChild(next);
        var wrap = table.closest(".sf-table-wrap") || table;
        wrap.insertAdjacentElement("afterend", nav);
        table.setAttribute("data-table-pages", String(pages));
        table.setAttribute("data-table-index", String(tableIndex));
        render();
    }

    // Creates the temporary database and application instance needed by a test.
    function setup() {
        Array.prototype.forEach.call(document.querySelectorAll("table.sf-grid"), paginate);
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", setup);
    } else {
        setup();
    }
})();
