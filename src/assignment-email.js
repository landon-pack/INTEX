// Builds the owner assignment email from an inquiry record and its staff dashboard link.
// Build the staff notice sent when a prospect is assigned to an owner.

function escapeHtml(value) {
    return String(value == null ? "" : value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

// Chooses the prospect's saved name, or builds one from the contact name fields.
function prospectName(prospect) {
    if (prospect.prospect_name || prospect.name) {
        return String(prospect.prospect_name || prospect.name).trim();
    }
    return [prospect.first_name || prospect.contact_first_name, prospect.last_name || prospect.contact_last_name]
        .filter(Boolean)
        .join(" ")
        || String(prospect.organization_name || prospect.organization || "New prospect").trim();
}

// Converts the stored inquiry type into a readable label for the email.
function inquiryLabel(value) {
    let labels = {
        donor: "Donor inquiry",
        funder: "Funding inquiry",
        university: "University partnership",
        business: "Business partnership",
        volunteer: "Volunteer inquiry",
        other: "General inquiry"
    };
    let kind = String(value || "other").toLowerCase();
    return labels[kind] || "General inquiry";
}

// Records link.
function recordLink(baseUrl, prospectId) {
    let base = String(baseUrl || "").trim();
    let id = String(prospectId == null ? "" : prospectId).trim();
    let url;
    if (!base) throw new Error("An app base URL is required to build the assigned prospect link.");
    if (!/^\d+$/.test(id)) throw new Error("A valid prospect ID is required to build the assigned prospect link.");
    url = new URL(base);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new Error("The app base URL must use HTTP or HTTPS.");
    }
    url.pathname = url.pathname.replace(/\/+$/, "") + "/admin/prospects/" + encodeURIComponent(id);
    url.search = "";
    url.hash = "";
    return url.toString();
}

// Creates the staff assignment email with prospect details and a direct record link.
function buildAssignedProspectEmail(prospect, baseUrl) {
    prospect = prospect || {};
    let name = prospectName(prospect) || "New prospect";
    let email = String(prospect.email || "Not provided").trim();
    let inquiry = inquiryLabel(prospect.inquiry_type);
    let sourcePage = String(prospect.source_page || "Not recorded").trim();
    let url = recordLink(baseUrl, prospect.prospect_id);
    let subject = "New prospect assigned: " + name;
    let text = [
        "A new prospect has been assigned to you.",
        "",
        "Prospect: " + name,
        "Inquiry type: " + inquiry,
        "Email: " + email,
        "Submitted from: " + sourcePage,
        "",
        "Open the inquiry record:",
        url,
        "",
        "Please review the inquiry and follow up when you can.",
        "Solomon Rise & Care"
    ].join("\n");
    let html = [
        '<div style="font-family:Arial,sans-serif;color:#1c1917;line-height:1.5;max-width:600px">',
        '<p>A new prospect has been assigned to you.</p>',
        '<table role="presentation" style="border-collapse:collapse;margin:16px 0">',
        '<tr><th align="left" style="padding:5px 16px 5px 0">Prospect</th><td style="padding:5px 0">' + escapeHtml(name) + '</td></tr>',
        '<tr><th align="left" style="padding:5px 16px 5px 0">Inquiry type</th><td style="padding:5px 0">' + escapeHtml(inquiry) + '</td></tr>',
        '<tr><th align="left" style="padding:5px 16px 5px 0">Email</th><td style="padding:5px 0">' + escapeHtml(email) + '</td></tr>',
        '<tr><th align="left" style="padding:5px 16px 5px 0">Submitted from</th><td style="padding:5px 0">' + escapeHtml(sourcePage) + '</td></tr>',
        '</table>',
        '<p><a href="' + escapeHtml(url) + '" style="display:inline-block;background:#1f5f8b;color:#ffffff;padding:10px 16px;text-decoration:none;border-radius:4px">Open inquiry record</a></p>',
        '<p>Please review the inquiry and follow up when you can.</p>',
        '<p>Solomon Rise &amp; Care</p>',
        '</div>'
    ].join("");
    return { subject: subject, text: text, html: html, recordUrl: url };
}

module.exports = {
    buildAssignedProspectEmail: buildAssignedProspectEmail,
    recordLink: recordLink
};
