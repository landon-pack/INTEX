(function () {
    document.documentElement.classList.add("has-js");

    var menu = document.getElementById("staff-menu");
    var toggle = document.getElementById("staff-menu-toggle");
    if (menu && toggle) {
        var closeButtons = menu.querySelectorAll("[data-menu-close]");
        var previousFocus = null;

        // Handles open menu.
        function openMenu() {
            previousFocus = document.activeElement;
            if (typeof menu.showModal === "function") {
                menu.showModal();
            } else {
                menu.setAttribute("open", "open");
                menu.classList.add("is-open");
            }
            toggle.setAttribute("aria-expanded", "true");
            var firstLink = menu.querySelector(".sf-drawer-nav a");
            if (firstLink) firstLink.focus();
        }

        // Closes menu.
        function closeMenu() {
            if (typeof menu.close === "function" && menu.open) {
                menu.close();
            } else {
                menu.removeAttribute("open");
                menu.classList.remove("is-open");
                toggle.setAttribute("aria-expanded", "false");
                if (previousFocus && typeof previousFocus.focus === "function") previousFocus.focus();
            }
        }

        toggle.addEventListener("click", openMenu);
        closeButtons.forEach(function (button) {
            button.addEventListener("click", closeMenu);
        });
        menu.addEventListener("close", function () {
            toggle.setAttribute("aria-expanded", "false");
            if (previousFocus && typeof previousFocus.focus === "function") previousFocus.focus();
        });
        menu.addEventListener("click", function (event) {
            if (event.target === menu) closeMenu();
        });
    }

    // Add visible field labels before responsive table rows become cards.
    document.querySelectorAll("table.sf-grid").forEach(function (table) {
        var headings = Array.prototype.map.call(table.querySelectorAll("thead th"), function (heading) {
            return String(heading.textContent || "").trim();
        });
        table.querySelectorAll("tbody tr").forEach(function (row) {
            var cells = row.querySelectorAll("td");
            if (cells.length === 1 && cells[0].hasAttribute("colspan")) {
                row.classList.add("sf-grid-empty-row");
                return;
            }
            Array.prototype.forEach.call(cells, function (cell, index) {
                if (headings[index]) cell.setAttribute("data-label", headings[index]);
            });
        });
    });
})();
