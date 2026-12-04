// Lets staff copy the authenticator setup key, with a fallback for browsers without clipboard access.
(function () {
    var button = document.getElementById("copy-mfa-key");
    var status = document.getElementById("mfa-copy-status");
    if (!button) return;

    // Handles fallback copy.
    function fallbackCopy(value) {
        var field = document.createElement("textarea");
        var copied = false;
        field.value = value;
        field.setAttribute("readonly", "readonly");
        field.style.position = "fixed";
        field.style.left = "-10000px";
        document.body.appendChild(field);
        field.focus();
        field.select();
        field.setSelectionRange(0, field.value.length);
        try {
            copied = document.execCommand("copy");
        } catch (err) {}
        document.body.removeChild(field);
        return copied;
    }

    button.addEventListener("click", function () {
        var value = button.getAttribute("data-secret") || "";
        // Handles copied.
        var copied = function () {
            if (status) status.textContent = "Setup key copied. Paste it into your authenticator app.";
        };
        // Handles failed.
        var failed = function () {
            if (status) status.textContent = "Copy was blocked. Press and hold the setup key above to copy it.";
        };
        if (navigator.clipboard && window.isSecureContext !== false) {
            navigator.clipboard.writeText(value).then(copied).catch(function () {
                if (fallbackCopy(value)) copied();
                else failed();
            });
            return;
        }
        if (fallbackCopy(value)) copied();
        else failed();
    });
})();
