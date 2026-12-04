// Builds a draft Impact highlight through Gemini and validates the returned text for staff review.
// Gemini drafts two donor-facing sentences from a field visit. Network stays on the server.

let partners = require("./partners");

let DEFAULT_MODEL = partners.DEFAULT_MODEL || "gemini-3.5-flash-lite";
let FALLBACK_MODEL = partners.FALLBACK_MODEL || "gemini-3.1-flash-lite";
let FETCH_TIMEOUT_MS = 20000;
let RETRY_WAIT_MS = 2000;

// Formats one approved report detail as a labeled line, skipping blank values.
function factLine(label, value) {
    let text = String(value == null ? "" : value).trim();
    if (!text) return "";
    return label + ": " + text;
}

// Handles kind label.
function kindLabel(kind) {
    return kind === "business" ? "Local business" : "Community project";
}

// Builds highlight prompt.
function buildHighlightPrompt(entry) {
    entry = entry || {};
    let facts = [
        factLine("Project name", entry.project_name),
        factLine("Kind", kindLabel(entry.project_kind)),
        factLine("Place", entry.place),
        factLine("People served", entry.people_served),
        factLine("Local employees", entry.employees),
        factLine("Hours worked", entry.hours_worked),
        factLine("Monthly revenue", entry.monthly_revenue),
        factLine("Field note", entry.note),
        factLine("Internal story", entry.story_text)
    ].filter(Boolean);
    return [
        "You write a public highlight for the Solomon Rise & Care impact map.",
        "Our mission:",
        partners.OUR_MISSION,
        "Write two short sentences in a warm, plain, human voice for donors.",
        "Use only the facts below. Do not invent programs, numbers, dates, places, or results.",
        "Do not use personal names. Do not include medical, school, or family details that would identify someone.",
        "Do not copy the field note verbatim. Turn the visit into a public summary.",
        "If the facts are thin, still write two honest sentences from the project name, place, and any numbers given.",
        "Do not use markdown.",
        "Respond with JSON only, no markdown, in this shape:",
        '{"highlight":""}',
        "Facts:",
        facts.join("\n") || "No extra facts."
    ].join("\n");
}

// Parses highlight json.
function parseHighlightJson(text) {
    if (!text) return { highlight: "" };
    let raw = String(text).trim();
    let fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fence) raw = fence[1].trim();
    let start = raw.indexOf("{");
    let end = raw.lastIndexOf("}");
    if (start !== -1 && end > start) raw = raw.slice(start, end + 1);
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        return { highlight: raw.slice(0, 800) };
    }
    if (!parsed || typeof parsed !== "object") return { highlight: "" };
    let highlight = String(parsed.highlight || parsed.text || parsed.body || parsed.summary || "").trim().slice(0, 800);
    return { highlight: highlight };
}

// Handles model url.
function modelUrl(model, apiKey) {
    return "https://generativelanguage.googleapis.com/v1beta/models/"
        + encodeURIComponent(model)
        + ":generateContent?key="
        + encodeURIComponent(apiKey);
}

// Requests body.
function requestBody(prompt) {
    return {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
            responseMimeType: "application/json"
        }
    };
}

// Waits for.
function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

// Sends gemini.
async function postGemini(fetchImpl, url, prompt) {
    let controller = new AbortController();
    let timer = setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS);
    try {
        return await fetchImpl(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(requestBody(prompt)),
            signal: controller.signal
        });
    } finally {
        clearTimeout(timer);
    }
}

// Handles http error.
async function httpError(res) {
    let err = new Error("gemini_http");
    err.code = "gemini_http";
    err.status = res && res.status;
    try {
        err.detail = String(await res.text()).slice(0, 400);
    } catch (readErr) {
        err.detail = "";
    }
    return err;
}

// Handles empty error.
function emptyError() {
    let err = new Error("empty_highlight");
    err.code = "empty_highlight";
    return err;
}

// Handles missing key error.
function missingKeyError() {
    let err = new Error("missing_key");
    err.code = "missing_key";
    throw err;
}

// Checks whether fallback.
function shouldFallback(res, modelName, allowFallback) {
    let status = res && res.status;
    return Boolean(
        allowFallback
        && (status === 404 || status === 400)
        && modelName !== FALLBACK_MODEL
        && DEFAULT_MODEL !== FALLBACK_MODEL
    );
}

// Handles highlight from response.
async function highlightFromResponse(res) {
    try {
        let data = await res.json();
        return parseHighlightJson(partners.extractText(data));
    } catch (err) {
        return { highlight: "" };
    }
}

// Requests highlight.
async function requestHighlight(fetchImpl, modelName, apiKey, prompt, allowFallback, allowRetry, retryWaitMs) {
    let url = modelUrl(modelName, apiKey);
    let res = await postGemini(fetchImpl, url, prompt);
    if (res && res.status === 429 && allowRetry) {
        await wait(retryWaitMs);
        return requestHighlight(fetchImpl, modelName, apiKey, prompt, allowFallback, false, retryWaitMs);
    }
    if (shouldFallback(res, modelName, allowFallback)) {
        return requestHighlight(fetchImpl, FALLBACK_MODEL, apiKey, prompt, false, true, retryWaitMs);
    }
    if (!res || !res.ok) throw await httpError(res);
    let drafted = await highlightFromResponse(res);
    if (!drafted.highlight) throw emptyError();
    return drafted;
}

// Requests a short impact highlight from an approved field entry and handles model fallback.
async function draftImpactHighlight(options) {
    options = options || {};
    let apiKey = options.apiKey || process.env.GEMINI_API_KEY;
    if (!apiKey) missingKeyError();
    let model = options.model || process.env.GEMINI_MODEL || DEFAULT_MODEL;
    let fetchImpl = options.fetchImpl || fetch;
    let prompt = buildHighlightPrompt(options.entry);
    let retryWaitMs = options.retryWaitMs;
    if (retryWaitMs == null) retryWaitMs = RETRY_WAIT_MS;
    return requestHighlight(fetchImpl, model, apiKey, prompt, true, true, retryWaitMs);
}

module.exports = {
    DEFAULT_MODEL,
    FALLBACK_MODEL,
    buildHighlightPrompt,
    parseHighlightJson,
    draftImpactHighlight
};
