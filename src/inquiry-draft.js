// Builds a draft reply from inquiry information. Sending the reply is handled separately.
// Gemini drafts a follow-up email from a CRM inquiry. Network stays on the server.

let partners = require("./partners");

let DEFAULT_MODEL = partners.DEFAULT_MODEL || "gemini-3.5-flash-lite";
let FALLBACK_MODEL = partners.FALLBACK_MODEL || "gemini-3.1-flash-lite";
let FETCH_TIMEOUT_MS = 20000;
let RETRY_WAIT_MS = 2000;

// Formats one inquiry detail as a labeled line, skipping blank values.
function factLine(label, value) {
    let text = String(value == null ? "" : value).trim();
    if (!text) return "";
    return label + ": " + text;
}

// Builds draft prompt.
function buildDraftPrompt(inquiry) {
    inquiry = inquiry || {};
    let notes = Array.isArray(inquiry.notes) ? inquiry.notes : [];
    let noteLines = notes.filter(Boolean).slice(0, 8).map(function (note) {
        return "- " + String(note).trim();
    });
    let facts = [
        factLine("First name", inquiry.first_name),
        factLine("Last name", inquiry.last_name),
        factLine("Email", inquiry.email),
        factLine("Country", inquiry.country),
        factLine("Organization", inquiry.organization),
        factLine("Inquiry type", inquiry.inquiry_type),
        factLine("Pillars they care about", inquiry.pillars),
        factLine("How they want to support", inquiry.supports),
        factLine("Giving range", inquiry.giving_range),
        factLine("Estimated amount", inquiry.amount),
        factLine("University program", inquiry.university_program),
        factLine("Source page", inquiry.source_page),
        factLine("Their message", inquiry.message)
    ].filter(Boolean);
    let staffName = String(inquiry.staff_first_name || "").trim();
    let lines = [
        "You write a short follow-up email for Solomon Rise & Care staff to send to someone who filled in the public inquiry form.",
        "Our mission:",
        partners.OUR_MISSION,
        "Write in a warm, plain, human voice. Use only the facts below. Do not invent programs, dates, dollar amounts, or promises.",
        "Thank them by first name when you have it. Name the pillar or support type they chose if it is listed.",
        "If they want to give money or funding, thank them and say a team member will be in touch about next steps.",
        "If they want mentoring, volunteering, a university project, or a partnership, invite a time to talk and say we would like to learn more.",
        "Keep the body under 180 words. Do not use markdown. Sign as Solomon Rise & Care" + (staffName ? ", with " + staffName + " in the signature." : "."),
        "Respond with JSON only, no markdown, in this shape:",
        '{"subject":"","body":""}',
        "Facts:",
        facts.join("\n") || "No extra facts."
    ];
    if (noteLines.length) {
        lines.push("Staff notes:");
        lines.push(noteLines.join("\n"));
    }
    return lines.join("\n");
}

// Parses draft json.
function parseDraftJson(text) {
    if (!text) return { subject: "", body: "" };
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
        return { subject: "", body: raw };
    }
    if (!parsed || typeof parsed !== "object") return { subject: "", body: "" };
    let subject = String(parsed.subject || parsed.title || "").trim().slice(0, 200);
    let body = String(parsed.body || parsed.message || parsed.email || "").trim().slice(0, 8000);
    return { subject: subject, body: body };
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
    let err = new Error("empty_draft");
    err.code = "empty_draft";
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

// Handles draft from response.
async function draftFromResponse(res) {
    try {
        let data = await res.json();
        return parseDraftJson(partners.extractText(data));
    } catch (err) {
        return { subject: "", body: "" };
    }
}

// Requests draft.
async function requestDraft(fetchImpl, modelName, apiKey, prompt, allowFallback, allowRetry, retryWaitMs) {
    let url = modelUrl(modelName, apiKey);
    let res;
    try {
        res = await postGemini(fetchImpl, url, prompt);
    } catch (err) {
        // Fetch rejects on connection failures and when our timeout aborts it.
        if (allowRetry && (err.name === "AbortError" || err instanceof TypeError)) {
            await wait(retryWaitMs);
            return requestDraft(fetchImpl, modelName, apiKey, prompt, allowFallback, false, retryWaitMs);
        }
        if (err.name === "AbortError") err.code = "draft_timeout";
        else if (err instanceof TypeError) err.code = "draft_network";
        throw err;
    }
    if (res && [429, 500, 502, 503, 504].includes(res.status) && allowRetry) {
        await wait(retryWaitMs);
        return requestDraft(fetchImpl, modelName, apiKey, prompt, allowFallback, false, retryWaitMs);
    }
    if (shouldFallback(res, modelName, allowFallback)) {
        return requestDraft(fetchImpl, FALLBACK_MODEL, apiKey, prompt, false, true, retryWaitMs);
    }
    if (!res || !res.ok) throw await httpError(res);
    let draft = await draftFromResponse(res);
    if (!draft.body) throw emptyError();
    if (!draft.subject) draft.subject = "Following up from Solomon Rise & Care";
    return draft;
}

// Requests and validates an AI draft for the staff member's prospect email.
async function draftInquiryEmail(options) {
    options = options || {};
    let apiKey = options.apiKey || process.env.GEMINI_API_KEY;
    if (!apiKey) missingKeyError();
    let model = options.model || process.env.GEMINI_MODEL || DEFAULT_MODEL;
    let fetchImpl = options.fetchImpl || fetch;
    let prompt = buildDraftPrompt(options.inquiry);
    let retryWaitMs = options.retryWaitMs;
    if (retryWaitMs == null) retryWaitMs = RETRY_WAIT_MS;
    return requestDraft(fetchImpl, model, apiKey, prompt, true, true, retryWaitMs);
}

// Give staff an actionable explanation without exposing provider response details.
function draftErrorCode(err) {
    if (err && err.status === 429) return "draft_rate_limit";
    if (err && (err.status === 401 || err.status === 403)) return "draft_access";
    if (err && (err.status >= 500 || err.code === "draft_network")) return "draft_unavailable";
    if (err && err.code === "draft_timeout") return "draft_timeout";
    if (err && err.code === "empty_draft") return "draft_empty";
    return "draft";
}

module.exports = {
    draftErrorCode,
    DEFAULT_MODEL,
    FALLBACK_MODEL,
    buildDraftPrompt,
    parseDraftJson,
    draftInquiryEmail
};
