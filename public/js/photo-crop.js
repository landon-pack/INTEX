(function () {
    function between(value, min, max) {
        return Math.max(min, Math.min(max, value));
    }

    function numberOr(value, fallback) {
        var number = Number(value);
        return !isNaN(number) && isFinite(number) ? between(Math.round(number), 0, 100) : fallback;
    }

    function setPosition(editor, x, y) {
        var image = editor.querySelector(".photo-crop-image");
        var xSlider = editor.querySelector('[data-crop-axis="x"]');
        var ySlider = editor.querySelector('[data-crop-axis="y"]');
        var xInput = editor.querySelector('input[name="crop_x"]');
        var yInput = editor.querySelector('input[name="crop_y"]');
        x = between(Math.round(x), 0, 100);
        y = between(Math.round(y), 0, 100);
        editor.dataset.cropX = String(x);
        editor.dataset.cropY = String(y);
        if (image) image.style.objectPosition = x + "% " + y + "%";
        if (xSlider) xSlider.value = String(x);
        if (ySlider) ySlider.value = String(y);
        if (xInput) xInput.value = String(x);
        if (yInput) yInput.value = String(y);
        var positionEvent;
        if (typeof window.CustomEvent === "function") {
            positionEvent = new window.CustomEvent("photo-crop-change", {
                bubbles: true,
                detail: { x: x, y: y }
            });
        } else {
            positionEvent = document.createEvent("CustomEvent");
            positionEvent.initCustomEvent("photo-crop-change", true, false, { x: x, y: y });
        }
        editor.dispatchEvent(positionEvent);
    }

    function setupPhotoCrop(editor) {
        var frame;
        var image;
        var xSlider;
        var ySlider;
        var x;
        var y;
        var drag = null;
        if (!editor || editor.dataset.cropReady === "true") return;
        frame = editor.querySelector(".photo-crop-frame");
        image = editor.querySelector(".photo-crop-image");
        xSlider = editor.querySelector('[data-crop-axis="x"]');
        ySlider = editor.querySelector('[data-crop-axis="y"]');
        if (!frame || !image) return;
        editor.dataset.cropReady = "true";
        x = numberOr(editor.dataset.cropX, 50);
        y = numberOr(editor.dataset.cropY, 50);
        setPosition(editor, x, y);

        if (xSlider) {
            xSlider.addEventListener("input", function () {
                setPosition(editor, Number(xSlider.value), Number(editor.dataset.cropY));
            });
        }
        if (ySlider) {
            ySlider.addEventListener("input", function () {
                setPosition(editor, Number(editor.dataset.cropX), Number(ySlider.value));
            });
        }

        frame.addEventListener("pointerdown", function (event) {
            if (event.button !== 0) return;
            drag = {
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                cropX: Number(editor.dataset.cropX),
                cropY: Number(editor.dataset.cropY)
            };
            if (frame.setPointerCapture) frame.setPointerCapture(event.pointerId);
            event.preventDefault();
        });
        frame.addEventListener("pointermove", function (event) {
            var frameWidth;
            var frameHeight;
            var scale;
            var overflowX;
            var overflowY;
            if (!drag || event.pointerId !== drag.pointerId || !image.naturalWidth || !image.naturalHeight) return;
            frameWidth = frame.clientWidth;
            frameHeight = frame.clientHeight;
            scale = Math.max(frameWidth / image.naturalWidth, frameHeight / image.naturalHeight);
            overflowX = image.naturalWidth * scale - frameWidth;
            overflowY = image.naturalHeight * scale - frameHeight;
            setPosition(
                editor,
                overflowX > 0 ? drag.cropX - ((event.clientX - drag.startX) / overflowX) * 100 : drag.cropX,
                overflowY > 0 ? drag.cropY - ((event.clientY - drag.startY) / overflowY) * 100 : drag.cropY
            );
            event.preventDefault();
        });
        function endDrag(event) {
            if (!drag || event.pointerId !== drag.pointerId) return;
            drag = null;
        }
        frame.addEventListener("pointerup", endDrag);
        frame.addEventListener("pointercancel", endDrag);
    }

    window.setupPhotoCrop = setupPhotoCrop;
    document.querySelectorAll("[data-photo-crop]").forEach(setupPhotoCrop);
})();
