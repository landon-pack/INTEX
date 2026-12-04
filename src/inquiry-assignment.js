const OWNER_NAMES = new Set(['landon pack', 'landon mcbride', 'bradley cox']);

function eligibleInquiryOwners(staff) {
    return staff.filter(person => {
        const name = `${person.first_name || ''} ${person.last_name || ''}`
            .trim().replace(/\s+/g, ' ').toLowerCase();
        return OWNER_NAMES.has(name);
    });
}

// The roster is already limited to active, eligible staff.
function selectInquiryOwner(roster) {
    const sorted = roster.slice().sort((a, b) =>
        Number(a.open_count || 0) - Number(b.open_count || 0) || Number(a.staff_id) - Number(b.staff_id));
    return sorted.length ? Number(sorted[0].staff_id) : null;
}

module.exports = { eligibleInquiryOwners, selectInquiryOwner };
