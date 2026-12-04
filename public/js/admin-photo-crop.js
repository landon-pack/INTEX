// Shows staff the chosen photo framing and includes it when they submit the report edit.
document.querySelectorAll('.photo-crop-editor').forEach(function (editor) {
    const frame = editor.querySelector('.field-photo-frame');
    const image = frame.querySelector('img');
    const x = editor.querySelector('[data-control="crop_x"]');
    const y = editor.querySelector('[data-control="crop_y"]');
    const zoom = editor.querySelector('[data-control="crop_zoom"]');
    // Handles preview.
    function preview() {
        frame.style.setProperty('--crop-x', x.value + '%');
        frame.style.setProperty('--crop-y', y.value + '%');
        frame.style.setProperty('--crop-scale', zoom.value / 100);
    }
    editor.addEventListener('input', preview);
    preview();

    let drag;
    frame.addEventListener('pointerdown', function (event) {
        if (event.button !== 0 || !event.isPrimary || !image.naturalWidth) return;
        const box = frame.getBoundingClientRect();
        // Cover first fills the frame. Zoom then increases how much image is outside it.
        const scale = Math.max(box.width / image.naturalWidth, box.height / image.naturalHeight) * zoom.value / 100;
        drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY,
            x: Number(x.value), y: Number(y.value),
            spareX: image.naturalWidth * scale - box.width,
            spareY: image.naturalHeight * scale - box.height };
        frame.setPointerCapture(event.pointerId);
    });
    frame.addEventListener('pointermove', function (event) {
        if (!drag || event.pointerId !== drag.id) return;
        // Range inputs clamp the position to 0–100, keeping the entire frame filled.
        if (drag.spareX >= 1) x.value = drag.x - (event.clientX - drag.startX) * 100 / drag.spareX;
        if (drag.spareY >= 1) y.value = drag.y - (event.clientY - drag.startY) * 100 / drag.spareY;
        preview();
    });
    frame.addEventListener('lostpointercapture', function () { drag = null; });
});
