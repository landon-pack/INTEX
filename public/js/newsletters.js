// Adds browser controls to the staff newsletter screen.
(function () {
    var closePreviewButton = document.getElementById("close-newsletter-preview");
    if (closePreviewButton) {
        closePreviewButton.addEventListener("click", function () {
            var preview = document.querySelector(".newsletter-modal-backdrop");
            if (preview) {
                preview.style.display = "none";
            }
        });
    }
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
