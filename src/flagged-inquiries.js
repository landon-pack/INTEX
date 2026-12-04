// Finds assigned inquiries that still need a first response after the configured waiting period.
// Return assigned inquiry records that have waited too long for a first email.
async function listFlaggedInquiries(db, options) {
    options = options || {};
    let now = options.now instanceof Date ? options.now : new Date();
    let thresholdDays = Number(options.thresholdDays);
    if (!Number.isFinite(thresholdDays) || thresholdDays < 1) thresholdDays = 5;
    thresholdDays = Math.floor(thresholdDays);
    let cutoff = new Date(now.getTime() - thresholdDays * 24 * 60 * 60 * 1000);

    let rows = await db("prospect")
        .join("inquiry", "inquiry.inquiry_id", "prospect.inquiry_id")
        .join("contact", "contact.contact_id", "inquiry.contact_id")
        .join("staff as owner", "owner.staff_id", "prospect.owner_staff_id")
        .whereNull("prospect.email_sent_at")
        .whereNotNull("prospect.owner_staff_id")
        .whereRaw("coalesce(prospect.owner_assigned_at, prospect.created_at) <= ?", [cutoff])
        .select(
            "prospect.prospect_id",
            "prospect.created_at",
            "prospect.owner_assigned_at",
            "contact.first_name",
            "contact.last_name",
            "contact.email",
            "owner.first_name as owner_first_name",
            "owner.last_name as owner_last_name",
            "owner.email as owner_email"
        )
        .orderByRaw("coalesce(prospect.owner_assigned_at, prospect.created_at) asc");

    return rows.map(function (row) {
        let startDate = row.owner_assigned_at || row.created_at;
        let assignedAt = startDate instanceof Date ? startDate : new Date(startDate);
        let ageDays = Number.isFinite(assignedAt.getTime())
            ? Math.floor((now.getTime() - assignedAt.getTime()) / (24 * 60 * 60 * 1000))
            : thresholdDays;
        row.prospect_name = [row.first_name, row.last_name].filter(Boolean).join(" ") || row.email;
        row.owner_name = [row.owner_first_name, row.owner_last_name].filter(Boolean).join(" ") || row.owner_email;
        row.age_days = ageDays;
        return row;
    });
}

module.exports = { listFlaggedInquiries };
