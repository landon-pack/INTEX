// Tracks the sections staff edit and sends them to the server when they save a draft.
(function () {
    let dataEl = document.getElementById("builder-data");
    let mediaEl = document.getElementById("media-data");
    let canvas = document.getElementById("builder-canvas");
    let inspector = document.getElementById("builder-inspector");
    let jsonInput = document.getElementById("blocks-json");
    let form = document.getElementById("builder-form");
    let mediaGrid = document.getElementById("media-grid");
    let mediaForm = document.getElementById("media-upload");
    let mediaStatus = document.getElementById("media-status");
    if (!canvas || !jsonInput || !dataEl) return;

    let canEditPhotoLayout = form && form.dataset.photoLayout === "editable";
    let PHOTO_TYPES = { hero: true, pillar: true };
    let MAX_FILE_BYTES = 5 * 1024 * 1024;
    let PHOTO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    let TYPE_LABEL = {
        kicker: "Small label",
        hero: "Page title",
        heading: "Heading",
        body: "Text",
        pillar: "Photo card",
        stat: "Number",
        cta: "Button"
    };

    // Reads the builder's JSON data safely and uses a fallback when it is missing or invalid.
    function parseJson(el, fallback) {
        try {
            return JSON.parse(el.textContent || "");
        } catch {
            return fallback;
        }
    }

    let blocks = parseJson(dataEl, []);
    if (!Array.isArray(blocks)) blocks = [];
    let media = parseJson(mediaEl, []);
    if (!Array.isArray(media)) media = [];
    let selected = 0;
    let dragKind = "";
    let dragType = "";
    let dragIndex = -1;
    let dragMedia = "";

    // Creates a new page block with the fields required for its selected type.
    function emptyBlock(type) {
        return {
            block_type: type,
            heading: "",
            text: "",
            photo_file: "",
            caption: "",
            button_label: "",
            button_link: "",
            extra_link: ""
        };
    }

    // Handles preview text.
    function previewText(block) {
        return block.heading || block.text || block.button_label || "Empty";
    }

    // Handles accepts photo.
    function acceptsPhoto(block) {
        return !!(block && PHOTO_TYPES[block.block_type]);
    }

    // Keep the hidden draft field in sync so Save draft submits the current canvas.
    function serialize() {
        jsonInput.value = JSON.stringify(blocks);
    }

    // Shows media status.
    function showMediaStatus(text) {
        if (!mediaStatus) return;
        mediaStatus.hidden = !text;
        mediaStatus.textContent = text || "";
    }

    // Show saved uploads as both drag sources and clickable choices for the selected block.
    function renderMedia() {
        if (!mediaGrid) return;
        mediaGrid.innerHTML = "";
        media.forEach(function (item) {
            let li = document.createElement("li");
            let btn = document.createElement("button");
            btn.type = "button";
            btn.draggable = true;
            btn.setAttribute("data-media-key", item.file_key);
            btn.setAttribute("aria-label", item.original_name || "Photo");
            let img = document.createElement("img");
            img.src = item.file_key;
            img.alt = "";
            img.width = 160;
            img.height = 90;
            img.loading = "lazy";
            img.draggable = false;
            btn.appendChild(img);
            btn.addEventListener("dragstart", function (event) {
                dragKind = "media";
                dragMedia = item.file_key;
                event.dataTransfer.effectAllowed = "copy";
                event.dataTransfer.setData("text/plain", item.file_key);
                event.dataTransfer.setData("application/x-src-media-key", item.file_key);
            });
            btn.addEventListener("dragend", function () {
                if (dragKind === "media") dragKind = "";
                dragMedia = "";
            });
            btn.addEventListener("click", function () {
                attachPhoto(item.file_key, blocks[selected]);
            });
            li.appendChild(btn);
            mediaGrid.appendChild(li);
        });
    }

    // Handles default photo layout.
    function defaultPhotoLayout(block) {
        return { width: 100, align: "center", position: block.block_type === "hero" ? "below" : "above" };
    }

    // Handles style photo preview.
    function stylePhotoPreview(image, layout) {
        if (!layout) return;
        image.classList.add("sf-photo-layout-preview");
        image.style.width = layout.width + "%";
        image.dataset.align = layout.align;
    }

    // Update the live editor preview and the saved draft fields together.
    function renderPhotoLayoutControls(block, image) {
        let layout = Object.assign(defaultPhotoLayout(block), block.photo_layout);
        let settings = document.createElement("fieldset");
        settings.className = "sf-photo-layout";
        let legend = document.createElement("legend");
        legend.textContent = "Photo layout";
        settings.appendChild(legend);

        // Updates.
        function update() {
            block.photo_layout = layout;
            stylePhotoPreview(image, layout);
            serialize();
            refreshCard(selected);
        }

        // Handles control.
        function control(name, labelText, input) {
            let row = document.createElement("div");
            let label = document.createElement("label");
            input.id = "insp-photo-" + name;
            label.htmlFor = input.id;
            label.textContent = labelText;
            row.append(label, input);
            settings.appendChild(row);
            return label;
        }

        let width = document.createElement("input");
        width.type = "range";
        width.min = "25";
        width.max = "100";
        width.value = layout.width;
        let widthLabel = control("width", "Photo width (" + layout.width + "%)", width);
        width.addEventListener("input", function () {
            layout.width = Number(width.value);
            widthLabel.textContent = "Photo width (" + layout.width + "%)";
            update();
        });

        // Handles select.
        function select(property, label, choices) {
            let input = document.createElement("select");
            choices.forEach(function (choice) {
                input.add(new Option(choice[1], choice[0]));
            });
            input.value = layout[property];
            input.addEventListener("change", function () {
                layout[property] = input.value;
                update();
            });
            control(property, label, input);
        }

        select("align", "Alignment", [["left", "Left"], ["center", "Center"], ["right", "Right"]]);
        select("position", "Position", [["above", "Above text"], ["below", "Below text"]]);
        inspector.appendChild(settings);
    }

    // Show only the properties the selected component can use.
    function renderInspector() {
        inspector.innerHTML = "";
        let block = blocks[selected];
        if (!block) {
            inspector.innerHTML = "<p class=\"sf-meta\">Select a component on the canvas.</p>";
            return;
        }
        // Defines the label, type, and validation settings for one form field.
        function field(name, label, multiline) {
            let wrap = document.createElement("p");
            let lab = document.createElement("label");
            lab.setAttribute("for", "insp-" + name);
            lab.textContent = label;
            let input = document.createElement(multiline ? "textarea" : "input");
            if (!multiline) input.type = "text";
            input.id = "insp-" + name;
            input.value = block[name] || "";
            input.addEventListener("input", function () {
                block[name] = input.value;
                serialize();
                refreshCard(selected);
            });
            wrap.appendChild(lab);
            wrap.appendChild(input);
            inspector.appendChild(wrap);
        }
        let type = block.block_type;
        if (type === "kicker" || type === "heading") field("heading", "Heading");
        if (type === "hero") {
            field("heading", "Heading");
            field("text", "Text", true);
        }
        if (type === "body") field("text", "Text", true);
        if (type === "stat") {
            field("heading", "Number");
            field("text", "Label", true);
        }
        if (type === "cta") {
            field("button_label", "Button label");
            field("button_link", "Button link");
        }
        if (type === "pillar") {
            field("heading", "Heading");
            field("text", "Text", true);
            field("button_label", "Button label");
            field("button_link", "Button link");
            field("extra_link", "Extra link (optional)");
        }
        if (acceptsPhoto(block)) {
            let photoPreview;
            let slot = document.createElement("div");
            slot.className = "sf-photo-slot";
            slot.setAttribute("data-photo-drop", "1");
            if (block.photo_file) {
                let img = document.createElement("img");
                img.src = block.photo_file;
                img.alt = block.caption || "";
                if (canEditPhotoLayout) stylePhotoPreview(img, block.photo_layout || defaultPhotoLayout(block));
                photoPreview = img;
                slot.appendChild(img);
            } else {
                let hint = document.createElement("p");
                hint.className = "sf-meta";
                hint.textContent = "Drop a photo here, or choose one from Photos.";
                slot.appendChild(hint);
            }
            let clear = document.createElement("button");
            clear.type = "button";
            clear.className = "sf-btn";
            clear.textContent = "Clear photo";
            clear.addEventListener("click", function () {
                block.photo_file = "";
                block.photo_layout = null;
                serialize();
                render();
            });
            let picker = document.createElement("input");
            picker.type = "file";
            picker.id = "card-photo-file";
            picker.accept = PHOTO_MIME_TYPES.join(",");
            picker.hidden = true;
            picker.addEventListener("change", function () {
                handleFiles(picker.files, block);
                picker.value = "";
            });
            let choose = document.createElement("button");
            choose.type = "button";
            choose.className = "sf-btn";
            choose.textContent = block.photo_file ? "Replace photo" : "Choose photo";
            choose.addEventListener("click", function () { picker.click(); });
            inspector.appendChild(slot);
            inspector.appendChild(picker);
            inspector.appendChild(choose);
            if (block.photo_file) inspector.appendChild(clear);
            field("caption", "Caption");
            if (canEditPhotoLayout && photoPreview) renderPhotoLayoutControls(block, photoPreview);
        }
    }

    // Put the thumbnail before or after the text to reflect the selected position.
    function fillCardPreview(preview, block) {
        preview.textContent = previewText(block);
        if (!block.photo_file) return;
        let img = document.createElement("img");
        img.src = block.photo_file;
        img.alt = "";
        let layout = canEditPhotoLayout ? block.photo_layout || defaultPhotoLayout(block) : null;
        stylePhotoPreview(img, layout);
        if (layout && layout.position === "above") {
            preview.prepend(img);
        } else {
            preview.appendChild(img);
        }
    }

    // Handles refresh card.
    function refreshCard(index) {
        let card = canvas.querySelector('[data-index="' + index + '"]');
        if (!card) {
            renderCanvas();
            return;
        }
        let preview = card.querySelector(".sf-block-preview");
        if (preview) fillCardPreview(preview, blocks[index]);
    }

    // Creates card.
    function makeCard(block, index) {
        let card = document.createElement("article");
        card.className = "sf-block";
        card.draggable = true;
        card.setAttribute("data-index", String(index));
        card.setAttribute("data-block-type", block.block_type);
        card.setAttribute("aria-selected", index === selected ? "true" : "false");
        let type = document.createElement("span");
        type.className = "sf-block-type";
        type.textContent = TYPE_LABEL[block.block_type] || block.block_type;
        let preview = document.createElement("p");
        preview.className = "sf-block-preview";
        fillCardPreview(preview, block);
        let actions = document.createElement("div");
        actions.className = "sf-block-actions";
        // Handles action.
        function action(label, fn) {
            let btn = document.createElement("button");
            btn.type = "button";
            btn.textContent = label;
            btn.addEventListener("click", function (event) {
                event.stopPropagation();
                fn();
            });
            actions.appendChild(btn);
        }
        action("Up", function () { moveBlock(index, -1); });
        action("Down", function () { moveBlock(index, 1); });
        action("Remove", function () { removeBlock(index); });
        card.appendChild(type);
        card.appendChild(preview);
        card.appendChild(actions);
        card.addEventListener("click", function () {
            selected = index;
            render();
        });
        card.addEventListener("dragstart", function (event) {
            dragKind = "move";
            dragIndex = index;
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", String(index));
            event.dataTransfer.setData("application/x-src-block-index", String(index));
        });
        return card;
    }

    // Group consecutive photo cards into rows in the same order the public page uses.
    function renderCanvas() {
        canvas.innerHTML = "";
        if (!blocks.length) {
            let empty = document.createElement("p");
            empty.className = "sf-canvas-empty";
            empty.textContent = "Drag a component here.";
            canvas.appendChild(empty);
            renderInspector();
            serialize();
            return;
        }
        let i = 0;
        while (i < blocks.length) {
            if (blocks[i].block_type === "pillar") {
                let row = document.createElement("div");
                row.className = "sf-canvas-row";
                while (i < blocks.length && blocks[i].block_type === "pillar") {
                    row.appendChild(makeCard(blocks[i], i));
                    i += 1;
                }
                canvas.appendChild(row);
            } else {
                canvas.appendChild(makeCard(blocks[i], i));
                i += 1;
            }
        }
        renderInspector();
        serialize();
    }

    // Renders the record form with the current values and any validation message.
    function render() {
        renderCanvas();
        renderMedia();
    }

    // Inserts block.
    function insertBlock(type, at) {
        if (!TYPE_LABEL[type]) return;
        if (blocks.length >= 40) return;
        let next = emptyBlock(type);
        if (at == null || at < 0 || at > blocks.length) at = blocks.length;
        blocks.splice(at, 0, next);
        selected = at;
        render();
    }

    // Handles move block.
    function moveBlock(from, delta) {
        let to = from + delta;
        if (to < 0 || to >= blocks.length) return;
        let item = blocks.splice(from, 1)[0];
        blocks.splice(to, 0, item);
        selected = to;
        render();
    }

    // Removes block.
    function removeBlock(index) {
        blocks.splice(index, 1);
        selected = Math.min(index, Math.max(0, blocks.length - 1));
        render();
    }

    // Use the top or bottom half of the target card to decide where to insert a component.
    function dropIndex(event) {
        let card = event.target.closest(".sf-block");
        if (!card || !canvas.contains(card)) return blocks.length;
        let index = Number(card.getAttribute("data-index"));
        let box = card.getBoundingClientRect();
        if (event.clientY > box.top + box.height / 2) return index + 1;
        return index;
    }

    // Look up the block again after upload in case the editor reordered or removed it while waiting.
    function attachPhoto(fileKey, block) {
        let i = blocks.indexOf(block);
        if (i === -1 || !acceptsPhoto(block)) {
            showMediaStatus("Select a photo card or page title to add this photo.");
            return;
        }
        block.photo_file = fileKey;
        block.extra_link = "";
        selected = i;
        render();
        showMediaStatus("Photo added to the selected component. Save the draft to keep it.");
    }

    // Check that the intended destination supports photos before uploading a file for it.
    function handleFiles(files, block) {
        if (!files || !files[0]) return;
        if (!acceptsPhoto(block)) {
            showMediaStatus("Select a photo card or page title to upload a photo there.");
            return;
        }
        uploadFile(files[0], function (item) {
            if (item) attachPhoto(item.file_key, block);
        });
    }

    // Checks whether a drag event contains files that can be handled as photos.
    function isPhotoDrop(event) {
        return dragKind === "media" || Array.from(event.dataTransfer.types).some(function (type) {
            return type === "Files" || type === "application/x-src-media-key";
        });
    }

    // Store the upload in the library, then let the caller attach it to a block if needed.
    function uploadFile(file, done) {
        if (!file || !PHOTO_MIME_TYPES.includes(file.type)) {
            showMediaStatus("Choose a JPEG, PNG, WebP, or GIF under 5 MB.");
            return;
        }
        if (file.size > MAX_FILE_BYTES) {
            showMediaStatus("That photo is larger than 5 MB.");
            return;
        }
        let body = new FormData();
        body.append("file", file);
        showMediaStatus("Uploading…");
        fetch("/admin/media", { method: "POST", body: body, credentials: "same-origin" })
            .then(function (res) {
                if (res.status === 413) throw new Error("That photo is larger than 5 MB.");
                if (!res.ok) throw new Error("The photo could not be uploaded.");
                return res.json();
            })
            .then(function (data) {
                if (!data || !data.file_key) throw new Error("The photo could not be uploaded.");
                media.unshift({ file_key: data.file_key, original_name: data.original_name || file.name });
                showMediaStatus("Photo uploaded. Drag it onto a photo card or page title.");
                renderMedia();
                if (done) done(data);
            })
            .catch(function (err) {
                showMediaStatus(err.message || "The photo could not be uploaded.");
                if (done) done(null);
            });
    }

    document.querySelectorAll(".sf-palette-item").forEach(function (btn) {
        btn.addEventListener("click", function () {
            insertBlock(btn.getAttribute("data-block-type"));
        });
        btn.addEventListener("dragstart", function (event) {
            dragKind = "new";
            dragType = btn.getAttribute("data-block-type");
            event.dataTransfer.effectAllowed = "copy";
            event.dataTransfer.setData("text/plain", dragType);
            event.dataTransfer.setData("application/x-src-block-type", dragType);
        });
    });

    canvas.addEventListener("dragover", function (event) {
        event.preventDefault();
        canvas.classList.add("is-over");
        let card = event.target.closest(".sf-block");
        if (isPhotoDrop(event)) event.dataTransfer.dropEffect = "copy";
        canvas.querySelectorAll(".is-drop").forEach(function (node) {
            node.classList.remove("is-drop");
        });
        if (card) card.classList.add("is-drop");
    });
    canvas.addEventListener("dragleave", function (event) {
        if (!canvas.contains(event.relatedTarget)) canvas.classList.remove("is-over");
    });
    canvas.addEventListener("drop", function (event) {
        event.preventDefault();
        canvas.classList.remove("is-over");
        canvas.querySelectorAll(".is-drop").forEach(function (node) {
            node.classList.remove("is-drop");
        });
        let targetCard = event.target.closest(".sf-block");
        let targetIndex = targetCard ? Number(targetCard.getAttribute("data-index")) : selected;
        let targetBlock = blocks[targetIndex];
        let files = event.dataTransfer.files;
        if (files && files.length) {
            handleFiles(files, targetBlock);
            return;
        }
        let mediaKey = event.dataTransfer.getData("application/x-src-media-key") || (dragKind === "media" ? dragMedia : "");
        if (mediaKey) {
            attachPhoto(mediaKey, targetBlock);
            dragKind = "";
            return;
        }
        let type = event.dataTransfer.getData("application/x-src-block-type") || (dragKind === "new" ? dragType : "");
        if (type) {
            insertBlock(type, dropIndex(event));
            dragKind = "";
            return;
        }
        let fromRaw = event.dataTransfer.getData("application/x-src-block-index");
        let from = fromRaw !== "" ? Number(fromRaw) : dragIndex;
        if (dragKind === "move" && from >= 0) {
            let to = dropIndex(event);
            if (from < to) to -= 1;
            let item = blocks.splice(from, 1)[0];
            blocks.splice(to, 0, item);
            selected = to;
            render();
        }
        dragKind = "";
        dragIndex = -1;
    });

    inspector.addEventListener("dragover", function (event) {
        if (!event.target.closest("[data-photo-drop]") || !isPhotoDrop(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        event.target.closest("[data-photo-drop]").classList.add("is-over");
    });
    inspector.addEventListener("dragleave", function (event) {
        let slot = event.target.closest("[data-photo-drop]");
        if (slot) slot.classList.remove("is-over");
    });
    inspector.addEventListener("drop", function (event) {
        let slot = event.target.closest("[data-photo-drop]");
        if (!slot) return;
        event.preventDefault();
        slot.classList.remove("is-over");
        if (event.dataTransfer.files && event.dataTransfer.files.length) {
            handleFiles(event.dataTransfer.files, blocks[selected]);
            return;
        }
        let mediaKey = event.dataTransfer.getData("application/x-src-media-key") || (dragKind === "media" ? dragMedia : "");
        if (mediaKey) attachPhoto(mediaKey, blocks[selected]);
    });

    if (mediaForm) {
        mediaForm.addEventListener("submit", function (event) {
            event.preventDefault();
            let input = document.getElementById("media-file");
            if (!input || !input.files || !input.files[0]) {
                showMediaStatus("Choose a photo first.");
                return;
            }
            let block = blocks[selected];
            if (acceptsPhoto(block)) {
                handleFiles(input.files, block);
            } else {
                uploadFile(input.files[0]);
            }
            input.value = "";
        });
    }

    if (form) {
        form.addEventListener("submit", function () {
            serialize();
        });
    }

    render();
})();
