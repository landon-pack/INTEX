// Records staff actions and prepares audit history for the dashboard and individual records.
const RECORD_TYPES = ["entry", "prospect", "page", "staff", "partner", "conflict"];

// Handles staff label.
function staffLabel(row) {
    let first = String((row && row.first_name) || "").trim();
    let last = String((row && row.last_name) || "").trim();
    return [first, last].filter(Boolean).join(" ") || "Unknown";
}

// Records href.
function recordHref(recordType, recordId, pageSlug) {
    if (!recordId && recordType !== "partner") return "";
    if (recordType === "entry") return "/admin/entries/" + recordId;
    if (recordType === "prospect") return "/admin/prospects/" + recordId;
    if (recordType === "staff") return "/admin/staff/" + recordId + "/edit";
    if (recordType === "conflict") return "/admin/conflicts/" + recordId;
    if (recordType === "page" && pageSlug) return "/admin/pages/" + pageSlug;
    if (recordType === "partner") return "/admin/partners";
    return "";
}

// Records label.
function recordLabel(row) {
    if (row.record_type === "page" && row.page_name) {
        return row.page_name;
    }
    if (row.record_type && row.record_id) {
        return row.record_type + " " + row.record_id;
    }
    if (row.record_type) return row.record_type;
    return "—";
}

// Save the acting staff member, action, and record reference for later review.
async function recordAudit(db, opts) {
    try {
        if (!(await db.schema.hasTable("audit_log"))) return;
        let recordId = opts.recordId;
        if (recordId === "" || recordId == null) recordId = null;
        else recordId = Number(recordId);
        if (recordId != null && isNaN(recordId)) recordId = null;
        await db("audit_log").insert({
            staff_id: opts.staffId || null,
            action_name: String(opts.actionName || "Changed").slice(0, 80),
            record_type: opts.recordType ? String(opts.recordType).slice(0, 80) : null,
            record_id: recordId,
            details: opts.details ? String(opts.details).slice(0, 2000) : null
        });
    } catch (err) {
        console.error("audit_log insert failed", err);
    }
}

// Handles decorate row.
function decorateRow(row, formatStamp) {
    return {
        audit_log_id: row.audit_log_id,
        action_name: row.action_name,
        record_type: row.record_type,
        record_id: row.record_id,
        details: row.details || "",
        staff_name: staffLabel(row),
        occurred_at_label: formatStamp ? formatStamp(row.occurred_at) : String(row.occurred_at || ""),
        href: recordHref(row.record_type, row.record_id, row.page_slug),
        record_label: recordLabel(row)
    };
}

// Apply the dashboard filters before decorating the results with record labels and links.
async function loadAuditLog(db, options) {
    options = options || {};
    if (!(await db.schema.hasTable("audit_log"))) return [];
    let query = db("audit_log")
        .leftJoin("staff", "staff.staff_id", "audit_log.staff_id")
        .select("audit_log.*", "staff.first_name", "staff.last_name")
        .orderBy("audit_log.occurred_at", "desc")
        .orderBy("audit_log.audit_log_id", "desc")
        .limit(options.limit || 200);
    if (options.recordType && RECORD_TYPES.indexOf(options.recordType) !== -1) {
        query = query.where("audit_log.record_type", options.recordType);
    }
    let rows = await query;
    let pageIds = [];
    rows.forEach(function (row) {
        if (row.record_type === "page" && row.record_id) pageIds.push(row.record_id);
    });
    let pages = {};
    if (pageIds.length) {
        let pageRows = await db("page").whereIn("page_id", pageIds);
        pageRows.forEach(function (page) {
            pages[String(page.page_id)] = page;
        });
    }
    return rows.map(function (row) {
        if (row.record_type === "page" && row.record_id && pages[String(row.record_id)]) {
            row.page_slug = pages[String(row.record_id)].page_slug;
            row.page_name = pages[String(row.record_id)].page_name;
        }
        return decorateRow(row, options.formatStamp);
    });
}

// Limit history to the record currently open in the staff dashboard.
async function loadRecordHistory(db, recordType, recordId, formatStamp) {
    if (!(await db.schema.hasTable("audit_log"))) return [];
    if (!recordType || recordId == null || recordId === "") return [];
    let rows = await db("audit_log")
        .leftJoin("staff", "staff.staff_id", "audit_log.staff_id")
        .where({
            "audit_log.record_type": recordType,
            "audit_log.record_id": recordId
        })
        .select("audit_log.*", "staff.first_name", "staff.last_name")
        .orderBy("audit_log.occurred_at", "desc")
        .orderBy("audit_log.audit_log_id", "desc")
        .limit(100);
    return rows.map(function (row) {
        return decorateRow(row, formatStamp);
    });
}

// Loads recent audit history for one type of record.
async function loadTypeHistory(db, recordType, formatStamp) {
    if (!(await db.schema.hasTable("audit_log"))) return [];
    let rows = await db("audit_log")
        .leftJoin("staff", "staff.staff_id", "audit_log.staff_id")
        .where("audit_log.record_type", recordType)
        .select("audit_log.*", "staff.first_name", "staff.last_name")
        .orderBy("audit_log.occurred_at", "desc")
        .orderBy("audit_log.audit_log_id", "desc")
        .limit(50);
    return rows.map(function (row) {
        return decorateRow(row, formatStamp);
    });
}

module.exports = {
    RECORD_TYPES,
    recordAudit,
    loadAuditLog,
    loadRecordHistory,
    loadTypeHistory
};
