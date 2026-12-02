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

let DEFAULT_MODEL = "gemini-2.0-flash";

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

function extractText(data) {
    let candidate = (((data || {}).candidates || [])[0] || {});
    let parts = ((candidate.content || {}).parts || []);
    return parts.map(function (part) { return part && part.text ? part.text : ""; }).filter(Boolean).join("\n");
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
    let body = {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3 }
    };
    if (withSearch) body.tools = [{ google_search: {} }];
    return body;
}

async function postGemini(fetchImpl, url, prompt, withSearch) {
    return fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(requestBody(prompt, withSearch))
    });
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
    let url = "https://generativelanguage.googleapis.com/v1beta/models/"
        + encodeURIComponent(model)
        + ":generateContent?key="
        + encodeURIComponent(apiKey);
    let res = await postGemini(fetchImpl, url, prompt, true);
    if (!res.ok) res = await postGemini(fetchImpl, url, prompt, false);
    if (!res.ok) {
        let err = new Error("gemini_http");
        err.code = "gemini_http";
        err.status = res.status;
        throw err;
    }
    let data = await res.json();
    let partners = parsePartnersJson(extractText(data));
    if (!partners.length) {
        let err = new Error("empty_partners");
        err.code = "empty_partners";
        throw err;
    }
    return partners;
}

module.exports = {
    OUR_MISSION,
    DEFAULT_MODEL,
    parsePartnersJson,
    extractText,
    buildPrompt,
    suggestPartners
};
