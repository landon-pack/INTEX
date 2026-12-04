// Defines starter page layouts and groups saved components for the public page templates.
const BLOCK_TYPES = ["kicker", "hero", "heading", "body", "pillar", "cta", "stat"];
const PALETTE_TYPES = ["hero", "heading", "body", "pillar", "cta", "stat"];

const TEMPLATES = [
    { id: "blank", label: "Blank", blurb: "A page title and a text block. Add the rest from the palette.", wire: "blank" },
    { id: "columns", label: "Two columns", blurb: "A title, intro text, and two photo cards side by side.", wire: "columns" },
    { id: "story", label: "Story", blurb: "A title, story text, photo cards, and two buttons.", wire: "story" },
    { id: "programs", label: "Programs", blurb: "A title and three photo cards.", wire: "programs" },
    { id: "impact", label: "Impact", blurb: "A title, three numbers, and a short explanation.", wire: "impact" },
    { id: "landing", label: "Landing", blurb: "A title, two buttons, then three photo cards.", wire: "landing" }
];

// Handles block.
function block(type, fields) {
    return Object.assign({
        block_type: type,
        heading: "",
        text: "",
        photo_file: "",
        caption: "",
        button_label: "",
        button_link: "",
        extra_link: ""
    }, fields || {});
}

// Handles blocks for template.
function blocksForTemplate(id, page) {
    let name = (page && page.name) || "New page";
    if (id === "columns") {
        return [
            block("hero", { heading: name, text: "One or two sentences that introduce this page." }),
            block("body", { text: "Add a short introduction. The two photo cards below sit side by side on a wide screen." }),
            block("pillar", { heading: "Left", text: "Add a photo and a short caption." }),
            block("pillar", { heading: "Right", text: "Add a photo and a short caption." }),
            block("cta", { button_label: "Get involved", button_link: "/get-involved" })
        ];
    }
    if (id === "story") {
        return [
            block("hero", { heading: name, text: "Introduce the people and the work in one or two sentences." }),
            block("heading", { heading: "Section title" }),
            block("body", { text: "Write the first part of the story here." }),
            block("body", { text: "" }),
            block("pillar", { heading: "A person or place", text: "Add a photo and a short caption." }),
            block("heading", { heading: "What happened next" }),
            block("pillar", { heading: "Detail", text: "" }),
            block("pillar", { heading: "Detail", text: "" }),
            block("cta", { button_label: "Get involved", button_link: "/get-involved" }),
            block("cta", { button_label: "Contact", button_link: "/contact" })
        ];
    }
    if (id === "programs") {
        return [
            block("hero", { heading: name, text: "Summarize the programs this page covers." }),
            block("heading", { heading: "Programs" }),
            block("pillar", { heading: "Education", text: "Describe this program." }),
            block("pillar", { heading: "Homes and water", text: "Describe this program." }),
            block("pillar", { heading: "Jobs", text: "Describe this program." }),
            block("heading", { heading: "How to help" }),
            block("body", { text: "" }),
            block("cta", { button_label: "Get involved", button_link: "/get-involved" }),
            block("cta", { button_label: "Contact", button_link: "/contact" })
        ];
    }
    if (id === "impact") {
        return [
            block("hero", { heading: name, text: "Share figures staff can stand behind." }),
            block("heading", { heading: "At a glance" }),
            block("stat", { heading: "0", text: "Label this number" }),
            block("stat", { heading: "0", text: "Label this number" }),
            block("stat", { heading: "0", text: "Label this number" }),
            block("body", { text: "Add context so a visitor understands the numbers." }),
            block("cta", { button_label: "See our work", button_link: "/work" })
        ];
    }
    if (id === "landing") {
        return [
            block("hero", { heading: name, text: "One sentence on what you want the visitor to do next." }),
            block("body", { text: "" }),
            block("cta", { button_label: "Primary action", button_link: "/contact" }),
            block("cta", { button_label: "Secondary action", button_link: "/about" }),
            block("heading", { heading: "Highlights" }),
            block("pillar", { heading: "Highlight", text: "" }),
            block("pillar", { heading: "Highlight", text: "" }),
            block("pillar", { heading: "Highlight", text: "" }),
            block("cta", { button_label: "Contact", button_link: "/contact" })
        ];
    }
    return [
        block("hero", { heading: name, text: "" }),
        block("body", { text: "" })
    ];
}

// Keep adjacent photo cards together while leaving other component types in their original order.
function groupBlocks(blocks) {
    let groups = [];
    let list = Array.isArray(blocks) ? blocks : [];
    for (let i = 0; i < list.length; i += 1) {
        let item = list[i];
        if (item && item.block_type === "pillar") {
            let cards = [item];
            while (i + 1 < list.length && list[i + 1] && list[i + 1].block_type === "pillar") {
                i += 1;
                cards.push(list[i]);
            }
            groups.push({ kind: "pillars", blocks: cards });
        } else {
            groups.push({ kind: "block", block: item });
        }
    }
    return groups;
}

// Checks whether block type.
function isBlockType(type) {
    return BLOCK_TYPES.indexOf(type) !== -1;
}

// Handles slug from name.
function slugFromName(name) {
    let slug = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (slug.length > 80) slug = slug.slice(0, 80).replace(/-+$/g, "");
    return slug || "page";
}

// Escapes html.
function escapeHtml(value) {
    return String(value == null ? "" : value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

// Handles menu anchor html.
function menuAnchorHtml(pages, currentPath) {
    let html = "";
    (pages || []).forEach(function (item) {
        let current = item.path === currentPath ? " aria-current=\"page\"" : "";
        html += "<a href=\"" + escapeHtml(item.path) + "\"" + current + ">" + escapeHtml(item.name) + "</a>";
    });
    return html;
}

// Applies public chrome.
function applyPublicChrome(html, menuPages, currentPath, previewSlug) {
    if (!html || typeof html !== "string") return html;
    let extra = menuAnchorHtml(menuPages, currentPath);
    if (extra) {
        html = html.replace(/>Contact<\/a><\/nav>/g, ">Contact</a>" + extra + "</nav>");
        html = html.replace(/>Contact<\/a><a href="\/donate"/g, ">Contact</a>" + extra + "<a href=\"/donate\"");
    }
    if (previewSlug) {
        let bar = "<p class=\"note\">Draft. Not live yet. <a href=\"/admin/pages/" + escapeHtml(previewSlug) + "\">Back to editor</a></p>";
        if (/<p class="note">/.test(html)) {
            html = html.replace(/<p class="note">[\s\S]*?<\/p>/, bar);
        } else if (html.indexOf("home-skip") !== -1) {
            html = html.replace(/<a class="home-skip"/, bar + "<a class=\"home-skip\"");
        } else {
            html = html.replace(/<header class="home-header">/, bar + "<header class=\"home-header\">");
        }
    }
    return html;
}

// Normalize either stored JSON or a draft object to the width, alignment, and position the view supports.
function photoLayout(value, blockType) {
    if (!["hero", "pillar"].includes(blockType)) return null;
    if (typeof value === "string") {
        try {
            value = JSON.parse(value);
        } catch {
            return null;
        }
    }
    if (!value || typeof value !== "object") return null;
    return {
        width: Number.isInteger(value.width) && value.width >= 25 && value.width <= 100 ? value.width : 100,
        align: ["left", "center", "right"].includes(value.align) ? value.align : "center",
        position: ["above", "below"].includes(value.position) ? value.position : (blockType === "hero" ? "below" : "above")
    };
}

module.exports = {
    photoLayout,
    BLOCK_TYPES,
    PALETTE_TYPES,
    TEMPLATES,
    blocksForTemplate,
    groupBlocks,
    isBlockType,
    slugFromName,
    escapeHtml,
    menuAnchorHtml,
    applyPublicChrome
};
