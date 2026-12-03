// Gemini-backed nonprofit prospecting for Solomon Rise & Care.
// Network calls stay on the server. Admin pages do not load client JS for this.

let OUR_MISSION = [
    "Solomon Rise & Care Association is a non-profit charitable association in Honiara, Solomon Islands,",
    "registered as CT 134 of 2026 under the Charitable Trust Act. A local team in Honiara runs the programs.",
    "Primary beneficiaries are members of The Church of Jesus Christ of Latter-day Saints.",
    "Help also reaches others in the community when Church leaders direct it.",
    "The vision is to uplift families by bridging the gap between need and opportunity, with dignity, faith, and self-reliance.",
    "Three pillars: Education (school fees and supplies so children can stay in school);",
    "Basic human needs (clean water, sanitation, and safer housing);",
    "Job creation (small businesses that give local workers experience they can use to run businesses of their own)."
].join(" ");

let DEFAULT_MODEL = "gemini-2.5-flash";
let FALLBACK_MODEL = "gemini-2.0-flash";
let FETCH_TIMEOUT_MS = 20000;

function normalizePartner(row) {
    if (!row || typeof row !== "object") return { name: "" };
    let website = String(row.website || row.url || "").trim();
    if (website && !/^https?:\/\//i.test(website)) website = "https://" + website.replace(/^\/+/, "");
    return {
        name: String(row.name || row.organization_name || "").trim().slice(0, 200),
        website: website.slice(0, 300),
        location: String(row.location || "").trim().slice(0, 200),
        mission: String(row.mission || row.mission_summary || "").trim().slice(0, 2000),
        alignment: String(row.alignment || row.alignment_reason || "").trim().slice(0, 2000),
        partnership_idea: String(row.partnership_idea || row.idea || "").trim().slice(0, 2000),
        contact_hint: String(row.contact_hint || row.suggested_contact || "").trim().slice(0, 400)
    };
}

function parsePartnersJson(text) {
    if (!text) return [];
    let raw = String(text).trim();
    let fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fence) raw = fence[1].trim();
    let start = raw.indexOf("{");
    let arrayStart = raw.indexOf("[");
    if (arrayStart !== -1 && (start === -1 || arrayStart < start)) {
        let end = raw.lastIndexOf("]");
        if (end > arrayStart) raw = raw.slice(arrayStart, end + 1);
    } else if (start !== -1) {
        let end = raw.lastIndexOf("}");
        if (end > start) raw = raw.slice(start, end + 1);
    }
    let parsed = JSON.parse(raw);
    let list = Array.isArray(parsed) ? parsed : (parsed.partners || parsed.organizations || []);
    if (!Array.isArray(list)) return [];
    return list.map(normalizePartner).filter(function (row) { return row.name; });
}

function textsFromParts(parts) {
    if (!Array.isArray(parts)) return [];
    return parts.map(function (part) {
        return part && part.text ? String(part.text) : "";
    }).filter(Boolean);
}

function extractText(data) {
    let chunks = [];
    function addParts(parts) {
        let texts = textsFromParts(parts);
        texts.forEach(function (text) { chunks.push(text); });
        return texts.length;
    }
    let root = data || {};
    addParts(root.parts);
    let candidates = Array.isArray(root.candidates) ? root.candidates : [];
    candidates.forEach(function (candidate) {
        if (!candidate || typeof candidate !== "object") return;
        addParts(candidate.parts);
        let content = candidate.content;
        let blocks = Array.isArray(content) ? content : (content ? [content] : []);
        blocks.forEach(function (block) {
            if (!block || typeof block !== "object") return;
            let found = addParts(block.parts);
            if (!found && typeof block.text === "string" && block.text) chunks.push(block.text);
        });
    });
    return chunks.join("\n");
}

function buildPrompt(focus) {
    let extra = String(focus || "").trim();
    let lines = [
        "You are helping Solomon Rise & Care staff find real nonprofit organizations they could partner with.",
        "Our mission:",
        OUR_MISSION,
        "Suggest 6 to 8 real nonprofits whose missions align with ours.",
        "Prefer groups that already work in the Solomon Islands, wider Pacific, WASH, education access, livelihoods, or faith-based community development.",
        "Do not invent organizations. If you are not confident an organization exists, omit it.",
        "Do not suggest Solomon Rise & Care itself.",
        "Respond with JSON only, no markdown, in this shape:",
        '{"partners":[{"name":"","website":"","location":"","mission":"","alignment":"","partnership_idea":"","contact_hint":""}]}',
        "alignment should explain why their mission fits ours.",
        "partnership_idea should be a practical first collaboration.",
        "contact_hint may name a public partnerships or programs page, not a private email you guessed."
    ];
    if (extra) {
        lines.push("Staff asked to focus on: " + extra);
    }
    return lines.join("\n");
}

function requestBody(prompt, withSearch) {
    let generationConfig = { temperature: 0.3 };
    if (!withSearch) generationConfig.responseMimeType = "application/json";
    let body = {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: generationConfig
    };
    if (withSearch) body.tools = [{ google_search: {} }];
    return body;
}

async function postGemini(fetchImpl, url, prompt, withSearch) {
    let controller = new AbortController();
    let timer = setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS);
    try {
        return await fetchImpl(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(requestBody(prompt, withSearch)),
            signal: controller.signal
        });
    } finally {
        clearTimeout(timer);
    }
}

async function partnersFromResponse(res) {
    try {
        let data = await res.json();
        return parsePartnersJson(extractText(data));
    } catch (err) {
        return [];
    }
}

function modelUrl(model, apiKey) {
    return "https://generativelanguage.googleapis.com/v1beta/models/"
        + encodeURIComponent(model)
        + ":generateContent?key="
        + encodeURIComponent(apiKey);
}

function httpError(res) {
    let err = new Error("gemini_http");
    err.code = "gemini_http";
    err.status = res && res.status;
    return err;
}

function emptyError() {
    let err = new Error("empty_partners");
    err.code = "empty_partners";
    return err;
}

async function suggestPartners(options) {
    options = options || {};
    let apiKey = options.apiKey || process.env.GEMINI_API_KEY;
    if (!apiKey) {
        let err = new Error("missing_key");
        err.code = "missing_key";
        throw err;
    }
    let model = options.model || process.env.GEMINI_MODEL || DEFAULT_MODEL;
    let fetchImpl = options.fetchImpl || fetch;
    let prompt = buildPrompt(options.focus);
    return requestModel(fetchImpl, model, apiKey, prompt, true);
}

async function requestModel(fetchImpl, modelName, apiKey, prompt, allowFallback) {
    let url = modelUrl(modelName, apiKey);
    let searched = await postGemini(fetchImpl, url, prompt, true);
    if (shouldFallback(searched, modelName, allowFallback)) {
        return requestModel(fetchImpl, FALLBACK_MODEL, apiKey, prompt, false);
    }
    let partners = [];
    if (searched && searched.ok) partners = await partnersFromResponse(searched);
    if (searched && searched.ok && partners.length) return partners;
    let plain = await postGemini(fetchImpl, url, prompt, false);
    if (shouldFallback(plain, modelName, allowFallback)) {
        return requestModel(fetchImpl, FALLBACK_MODEL, apiKey, prompt, false);
    }
    if (!plain || !plain.ok) throw httpError(plain);
    partners = await partnersFromResponse(plain);
    if (!partners.length) throw emptyError();
    return partners;
}

function shouldFallback(res, modelName, allowFallback) {
    return Boolean(allowFallback && res && res.status === 404 && modelName === DEFAULT_MODEL && DEFAULT_MODEL !== FALLBACK_MODEL);
}

module.exports = {
    OUR_MISSION,
    DEFAULT_MODEL,
    parsePartnersJson,
    extractText,
    buildPrompt,
    suggestPartners
};
