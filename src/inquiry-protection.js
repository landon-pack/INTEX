// Normalizes inquiry identifiers and maintains database-backed daily request counters.
const crypto = require("crypto");

const RATE_LIMIT_TABLE = "inquiry_rate_limit";

// Normalizes email.
function normalizeEmail(email) {
    return String(email || "").trim().toLowerCase();
}

// Normalizes ip.
function normalizeIp(ip) {
    let value = String(ip || "").trim().split(",")[0].trim().toLowerCase();
    if (value.indexOf("::ffff:") === 0) {
        value = value.slice(7);
    }
    return value;
}

// Store a one-way fingerprint instead of the visitor's raw IP address.
function hashClientIp(ip, secret) {
    let normalized = normalizeIp(ip) || "unknown";
    let key = secret || process.env.INQUIRY_RATE_LIMIT_SECRET || process.env.SESSION_SECRET;
    if (key) {
        return crypto.createHmac("sha256", String(key)).update(normalized).digest("hex");
    }
    return crypto.createHash("sha256").update(normalized).digest("hex");
}

// Handles utc day key.
function utcDayKey(date) {
    let value = date instanceof Date ? date : new Date(date || Date.now());
    if (isNaN(value.getTime())) {
        throw new Error("A valid date is required for inquiry rate limiting.");
    }
    return value.toISOString().slice(0, 10);
}

// Atomically reserves one of the daily slots for a form submission. Repeated
// messages still count toward the cap even though they merge into one inquiry.
async function reserveDailySlot(db, ip, date, limit) {
    let cap = Number.isInteger(limit) && limit > 0 ? limit : 5;
    let day = utcDayKey(date);
    let ipHash = hashClientIp(ip);

    return db.transaction(async function (trx) {
        // Insert an empty counter if this is the first visit from the IP today.
        await trx(RATE_LIMIT_TABLE).insert({
            ip_hash: ipHash,
            submission_day: day,
            accepted_count: 0
        }).onConflict(["ip_hash", "submission_day"]).ignore();

        // Lock the day's counter so simultaneous requests cannot all pass the cap.
        let counter = await trx(RATE_LIMIT_TABLE)
            .where({ ip_hash: ipHash, submission_day: day })
            .forUpdate()
            .first();
        let count = Number(counter && counter.accepted_count) || 0;
        if (count >= cap) {
            return { allowed: false, count: count, limit: cap, day: day };
        }

        await trx(RATE_LIMIT_TABLE)
            .where({ ip_hash: ipHash, submission_day: day })
            .increment("accepted_count", 1);
        return { allowed: true, count: count + 1, limit: cap, day: day };
    });
}

// Keep every person's submitted message on the one inquiry record. The staff
// record view can then show the original note and each later follow-up in order.
function appendSubmission(existingMessage, newMessage, submittedAt) {
    let previous = String(existingMessage || "").trim();
    let latest = String(newMessage || "").trim();
    if (!latest) return previous;
    if (!previous) return latest;

    let date = submittedAt instanceof Date ? submittedAt : new Date(submittedAt || Date.now());
    let label = isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
    return previous + "\n\n--- Follow-up submitted " + label + " ---\n" + latest;
}

// Remove old counters periodically so the privacy-preserving rate table stays small.
async function removeExpiredCounters(db, daysToKeep, today) {
    let days = Number.isInteger(daysToKeep) && daysToKeep > 0 ? daysToKeep : 30;
    let cutoff = new Date(utcDayKey(today));
    cutoff.setUTCDate(cutoff.getUTCDate() - days);
    return db(RATE_LIMIT_TABLE).where("submission_day", "<", cutoff.toISOString().slice(0, 10)).del();
}

module.exports = {
    RATE_LIMIT_TABLE,
    normalizeEmail,
    hashClientIp,
    utcDayKey,
    reserveDailySlot,
    appendSubmission,
    removeExpiredCounters
};
