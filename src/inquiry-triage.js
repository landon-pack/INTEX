// Helps staff sort incoming inquiries. It checks suggested owners against the staff list
// and uses built-in rules if Gemini is unavailable.
// Gemini classifies a CRM inquiry. Network stays on the server.

let partners = require("./partners");

let DEFAULT_MODEL = partners.DEFAULT_MODEL || "gemini-3.5-flash-lite";
let FALLBACK_MODEL = partners.FALLBACK_MODEL || "gemini-3.1-flash-lite";
let FETCH_TIMEOUT_MS = 20000;
let RETRY_WAIT_MS = 2000;
let INQUIRY_TYPES = ["donor", "funder", "university", "business", "volunteer", "other"];
let PILLARS = ["Education", "Basic human needs", "Job creation"];
let VALUE_LEVELS = ["low", "medium", "high"];

// Formats one inquiry detail as a labeled line, skipping blank values.
function factLine(label, value) {
    let text = String(value == null ? "" : value).trim();
    if (!text) return "";
    return label + ": " + text;
}

// Handles clamp type.
function clampType(value, fallback) {
    let raw = String(value == null ? "" : value).trim().toLowerCase();
    if (INQUIRY_TYPES.indexOf(raw) !== -1) return raw;
    return fallback || "other";
}

// Handles clamp pillar.
function clampPillar(value, fallback) {
    let raw = String(value == null ? "" : value).trim();
    if (PILLARS.indexOf(raw) !== -1) return raw;
    let lower = raw.toLowerCase();
    if (lower === "education") return "Education";
    if (lower === "basic human needs" || lower === "basic-needs" || lower === "needs") return "Basic human needs";
    if (lower === "job creation" || lower === "job-creation" || lower === "jobs") return "Job creation";
    return fallback || "Education";
}

// Handles clamp value.
function clampValue(value, fallback) {
    let raw = String(value == null ? "" : value).trim().toLowerCase();
    if (VALUE_LEVELS.indexOf(raw) !== -1) return raw;
    return fallback || "medium";
}

// Converts boolean.
function asBoolean(value) {
    if (value === true || value === 1 || value === "1") return true;
    if (typeof value === "string" && value.trim().toLowerCase() === "true") return true;
    if (typeof value === "string" && value.trim().toLowerCase() === "yes") return true;
    return false;
}

// Handles owner id from roster.
function ownerIdFromRoster(value, staff) {
    let wanted = String(value == null ? "" : value).trim();
    if (!wanted) return null;
    let list = Array.isArray(staff) ? staff : [];
    for (let i = 0; i < list.length; i += 1) {
        if (String(list[i].staff_id) === wanted) return Number(list[i].staff_id);
    }
    return null;
}

// Use the rules result for invalid or missing values and accept only recognized staff suggestions.
function parseTriageJson(text, fallback) {
    fallback = fallback || {};
    let empty = {
        inquiry_type: clampType(fallback.inquiry_type, "other"),
        pillar: clampPillar(fallback.pillar, "Education"),
        likely_value: clampValue(fallback.likely_value, "medium"),
        is_spam: false,
        owner_staff_id: fallback.owner_staff_id || null,
        reason: ""
    };
    if (!text) return empty;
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
        return empty;
    }
    if (!parsed || typeof parsed !== "object") return empty;
    return {
        inquiry_type: clampType(parsed.inquiry_type || parsed.type, empty.inquiry_type),
        pillar: clampPillar(parsed.pillar || parsed.pillar_name, empty.pillar),
        likely_value: clampValue(parsed.likely_value || parsed.value, empty.likely_value),
        is_spam: asBoolean(parsed.is_spam || parsed.spam),
        owner_staff_id: parsed.owner_staff_id == null ? empty.owner_staff_id : parsed.owner_staff_id,
        reason: String(parsed.reason || parsed.rationale || "").trim().slice(0, 500)
    };
}

// Handles message text.
function messageText(inquiry) {
    return String((inquiry && inquiry.message) || "").trim();
}

// Handles looks like spam.
function looksLikeSpam(inquiry) {
    let message = messageText(inquiry).toLowerCase();
    if (!message || message === "no message provided.") return true;
    return strongSpamSignals(inquiry);
}

// Handles strong spam signals.
function strongSpamSignals(inquiry) {
    let message = messageText(inquiry).toLowerCase();
    let spamWords = ["crypto", "bitcoin", "viagra", "casino", "seo specialist", "click here", "make money fast"];
    for (let i = 0; i < spamWords.length; i += 1) {
        if (message.indexOf(spamWords[i]) !== -1) return true;
    }
    let urls = message.match(/https?:\/\//g);
    if (urls && urls.length >= 3) return true;
    let letters = message.replace(/[^a-z]/g, "");
    if (letters.length >= 20) {
        let vowels = (letters.match(/[aeiou]/g) || []).length;
        if (vowels / letters.length < 0.15) return true;
    }
    return false;
}

// Handles spam guess.
function spamGuess(inquiry, isSpam) {
    if (!isSpam) return null;
    if (strongSpamSignals(inquiry)) return "likely";
    return "potential";
}

// Handles spam hint label.
function spamHintLabel(guess, isSpam) {
    if (guess === "likely") return "spam likely";
    if (guess === "potential" || isSpam) return "potential spam";
    return "";
}

// Handles type from keywords.
function typeFromKeywords(inquiry) {
    let submitted = String((inquiry && inquiry.inquiry_type) || "").trim().toLowerCase();
    if (INQUIRY_TYPES.indexOf(submitted) !== -1) return submitted;
    let blob = [
        inquiry && inquiry.organization,
        inquiry && inquiry.university_program,
        inquiry && inquiry.message
    ].join(" ").toLowerCase();
    if (/\buniversity\b|\bstudent team\b|\bcapstone\b/.test(blob)) return "university";
    if (/\bfoundation\b|\bfunder\b|\bgrant\b/.test(blob)) return "funder";
    if (/\bvolunteer\b|\bmentor\b/.test(blob)) return "volunteer";
    if (/\bbusiness\b|\bcompany\b|\bcorp\b/.test(blob)) return "business";
    if (/\bdonor\b|\bdonat\b|\bgiv(e|ing)\b|\bfund(ing)?\b/.test(blob)) return "donor";
    return "other";
}

// Handles pillar from keywords.
function pillarFromKeywords(inquiry) {
    let selected = String((inquiry && inquiry.pillars) || "").split(",")[0];
    if (PILLARS.indexOf(selected.trim()) !== -1) return selected.trim();
    let blob = [inquiry && inquiry.pillars, inquiry && inquiry.message, inquiry && inquiry.university_program].join(" ").toLowerCase();
    if (/\bschool\b|\btuition\b|\beducation\b|\bstudent\b/.test(blob)) return "Education";
    if (/\bwater\b|\bhous(e|ing)\b|\bshelter\b|\bsanitation\b|\bwash\b/.test(blob)) return "Basic human needs";
    if (/\bjob\b|\bbusiness\b|\blivelihood\b|\bshop\b/.test(blob)) return "Job creation";
    return "Education";
}

// Handles value from facts.
function valueFromFacts(inquiry) {
    let amount = Number(inquiry && inquiry.amount);
    if (!Number.isFinite(amount)) {
        let raw = String((inquiry && inquiry.amount) || "").replace(/[^0-9.]/g, "");
        amount = Number(raw);
    }
    let type = clampType(inquiry && inquiry.inquiry_type, "other");
    let range = String((inquiry && inquiry.giving_range) || "").toLowerCase();
    if (type === "funder" || (Number.isFinite(amount) && amount >= 5000) || /[1-9]\d{3,}/.test(range)) return "high";
    if (type === "volunteer" || type === "other") return "low";
    if (type === "donor" || type === "business" || type === "university") return "medium";
    return "medium";
}

// Handles sort by load.
function sortByLoad(list) {
    list.sort(function (a, b) {
        let loadA = Number(a.open_count || 0);
        let loadB = Number(b.open_count || 0);
        if (loadA !== loadB) return loadA - loadB;
        return Number(a.staff_id) - Number(b.staff_id);
    });
    return list;
}

// Handles least loaded owner.
function leastLoadedOwner(staff) {
    let all = Array.isArray(staff) ? staff.filter(function (row) {
        return row && row.staff_id;
    }) : [];
    let editors = all.filter(function (row) {
        let role = String(row.role || "");
        return role === "admin" || role === "editor";
    });
    let list = sortByLoad(editors.length ? editors.slice() : all.slice());
    if (!list.length) return null;
    return Number(list[0].staff_id);
}

// Handles owner name from roster.
function ownerNameFromRoster(staffId, staff) {
    let list = Array.isArray(staff) ? staff : [];
    for (let i = 0; i < list.length; i += 1) {
        if (String(list[i].staff_id) === String(staffId)) return list[i].name || "Staff";
    }
    return "";
}

// Produce a baseline classification even when the external service cannot respond.
function classifyByRules(inquiry, staff) {
    inquiry = inquiry || {};
    let inquiryType = typeFromKeywords(inquiry);
    let spam = looksLikeSpam(inquiry);
    return {
        inquiry_type: inquiryType,
        pillar: pillarFromKeywords(inquiry),
        likely_value: spam ? "low" : valueFromFacts(Object.assign({}, inquiry, { inquiry_type: inquiryType })),
        is_spam: spam,
        spam_guess: spamGuess(inquiry, spam),
        owner_staff_id: leastLoadedOwner(staff),
        reason: spam ? "Rule classifier flagged this as possible spam." : "Rule classifier used the form type, message keywords, and staff load.",
        model_name: "rules"
    };
}

// Builds triage prompt.
function buildTriagePrompt(inquiry, staff) {
    inquiry = inquiry || {};
    let roster = Array.isArray(staff) ? staff : [];
    let staffLines = roster.filter(function (row) {
        let role = String(row && row.role || "");
        return role === "admin" || role === "editor";
    }).map(function (row) {
        return "- staff_id " + row.staff_id + ": " + (row.name || "Staff") + " (" + row.role + "), open inquiries " + Number(row.open_count || 0);
    });
    let facts = [
        factLine("First name", inquiry.first_name),
        factLine("Last name", inquiry.last_name),
        factLine("Email", inquiry.email),
        factLine("Country", inquiry.country),
        factLine("Organization", inquiry.organization),
        factLine("Submitted inquiry type", inquiry.inquiry_type),
        factLine("Pillars they chose", inquiry.pillars),
        factLine("How they want to support", inquiry.supports),
        factLine("Giving range", inquiry.giving_range),
        factLine("Estimated amount", inquiry.amount),
        factLine("University program", inquiry.university_program),
        factLine("Source page", inquiry.source_page),
        factLine("Their message", inquiry.message)
    ].filter(Boolean);
    return [
        "You triage inbound inquiries for Solomon Rise & Care, a charitable association in Honiara, Solomon Islands.",
        "Mission:",
        partners.OUR_MISSION,
        "Classify this inquiry. Use only the facts. Do not invent contact details.",
        "inquiry_type must be one of: donor, funder, university, business, volunteer, other.",
        "pillar must be one of: Education, Basic human needs, Job creation.",
        "likely_value must be one of: low, medium, high. High means a likely substantial gift or institutional funder. Low means volunteer, spam, or no giving signal.",
        "is_spam is true when the message looks like an ad, scam, crypto pitch, SEO pitch, or empty gibberish. This is only a guess until staff checks.",
        "owner_staff_id must be one of the staff ids listed, even if is_spam is true. Prefer the person with the fewest open inquiries unless the message clearly matches a role. Never leave owner_staff_id empty when staff are listed.",
        "reason is one short sentence.",
        "Respond with JSON only, no markdown, in this shape:",
        '{"inquiry_type":"donor","pillar":"Education","likely_value":"medium","is_spam":false,"owner_staff_id":1,"reason":""}',
        "Facts:",
        facts.join("\n") || "No extra facts.",
        "Staff who can own inquiries:",
        staffLines.join("\n") || "None listed."
    ].join("\n");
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

// Handles classify from response.
async function classifyFromResponse(res, fallback) {
    let data = await res.json();
    return parseTriageJson(partners.extractText(data), fallback);
}

// Requests triage.
async function requestTriage(fetchImpl, modelName, apiKey, prompt, fallback, staff, allowFallback, allowRetry, retryWaitMs) {
    let url = modelUrl(modelName, apiKey);
    let res = await postGemini(fetchImpl, url, prompt);
    if (res && res.status === 429 && allowRetry) {
        await wait(retryWaitMs);
        return requestTriage(fetchImpl, modelName, apiKey, prompt, fallback, staff, allowFallback, false, retryWaitMs);
    }
    if (shouldFallback(res, modelName, allowFallback)) {
        return requestTriage(fetchImpl, FALLBACK_MODEL, apiKey, prompt, fallback, staff, false, true, retryWaitMs);
    }
    if (!res || !res.ok) throw new Error("gemini_http");
    let result = await classifyFromResponse(res, fallback);
    result.owner_staff_id = ownerIdFromRoster(result.owner_staff_id, staff);
    if (!result.owner_staff_id) result.owner_staff_id = leastLoadedOwner(staff);
    result.model_name = modelName;
    if (!result.reason) result.reason = "Gemini classified this inquiry.";
    return result;
}

// Handles classify inquiry.
async function classifyInquiry(options) {
    options = options || {};
    let inquiry = options.inquiry || {};
    let staff = options.staff || [];
    let rules = classifyByRules(inquiry, staff);
    let apiKey = options.apiKey || process.env.GEMINI_API_KEY;
    if (!apiKey) return rules;
    let model = options.model || process.env.GEMINI_MODEL || DEFAULT_MODEL;
    let fetchImpl = options.fetchImpl || fetch;
    let prompt = buildTriagePrompt(inquiry, staff);
    let retryWaitMs = options.retryWaitMs;
    if (retryWaitMs == null) retryWaitMs = RETRY_WAIT_MS;
    try {
        let result = await requestTriage(fetchImpl, model, apiKey, prompt, rules, staff, true, true, retryWaitMs);
        result.spam_guess = spamGuess(inquiry, result.is_spam);
        return result;
    } catch (err) {
        return rules;
    }
}

module.exports = {
    DEFAULT_MODEL,
    FALLBACK_MODEL,
    INQUIRY_TYPES,
    PILLARS,
    VALUE_LEVELS,
    parseTriageJson,
    classifyByRules,
    classifyInquiry,
    buildTriagePrompt,
    spamGuess,
    spamHintLabel,
    leastLoadedOwner,
    ownerNameFromRoster
};
