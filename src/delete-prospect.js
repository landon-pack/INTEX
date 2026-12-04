// Removes an inquiry and its dependent records while preserving data shared by other inquiries.
// Delete the CRM record and its owned history, preserving shared contacts and organizations.
module.exports = async function deleteProspect(db, prospectId, staffId) {
    return db.transaction(async function (trx) {
        let query = trx("prospect").where({ prospect_id: prospectId });
        if (trx.client.config.client === "pg") query = query.forUpdate();
        const prospect = await query.first();
        if (!prospect) return false;
        for (const table of ["prospect_pillar", "prospect_support", "prospect_note", "status_change", "inquiry_triage", "triage_override"]) {
            await trx(table).where({ prospect_id: prospectId }).del();
        }
        await trx("prospect").where({ prospect_id: prospectId }).del();
        if (prospect.inquiry_id) {
            const submissions = trx("inquiry_submission").where({ inquiry_id: prospect.inquiry_id }).select("inquiry_submission_id");
            for (const table of ["inquiry_submission_pillar", "inquiry_submission_support"]) {
                await trx(table).whereIn("inquiry_submission_id", submissions).del();
            }
            await trx("inquiry_submission").where({ inquiry_id: prospect.inquiry_id }).del();
            await trx("inquiry").where({ inquiry_id: prospect.inquiry_id }).del();
        }
        await trx("audit_log").insert({
            staff_id: staffId,
            action_name: "Deleted inquiry",
            record_type: "prospect",
            record_id: prospectId,
            details: "Removed inquiry and its notes, status changes, triage, and submission history."
        });
        return true;
    });
};
