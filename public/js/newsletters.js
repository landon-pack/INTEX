(function () {
    var sendForms = document.querySelectorAll(".newsletter-send-form");
    sendForms.forEach(function (form) {
        form.addEventListener("submit", function (event) {
            var count = Number(form.dataset.recipientCount) || 0;
            var message = "Send this newsletter to " + count + " opted-in subscriber" + (count === 1 ? "" : "s") + "?";
            if (!window.confirm(message)) {
                event.preventDefault();
                return;
            }
            var button = form.querySelector("button[type=submit]");
            if (button) {
                button.disabled = true;
                button.textContent = "Sending…";
            }
        });
    });
})();
