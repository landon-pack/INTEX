// Saves reports sent by field phones, flags competing edits, and calculates public
// results and payroll hours from approved reports.
let PLACE_COORDS = {
    honiara: { latitude: -9.445638, longitude: 159.97272 },
    auki: { latitude: -8.76755, longitude: 160.69745 },
    tulagi: { latitude: -9.1031, longitude: 160.1482 },
    gizo: { latitude: -8.103, longitude: 156.841 },
    kirakira: { latitude: -10.448, longitude: 161.92 },
    lata: { latitude: -10.725, longitude: 165.794 },
    buala: { latitude: -8.145, longitude: 159.592 },
    munda: { latitude: -8.328, longitude: 157.263 },
    taro: { latitude: -6.711, longitude: 156.397 },
    noro: { latitude: -8.242, longitude: 157.199 }
};

// Converts a submitted value to a finite number or returns null when it is invalid.
function asNumber(value) {
    if (value === "" || value === null || value === undefined) return null;
    let n = Number(value);
    return isNaN(n) ? null : n;
}

// Looks up the known coordinates for a named Solomon Islands location.
function coordsForName(name) {
    let raw = String(name || "").trim().toLowerCase();
    if (!raw) return null;
    if (PLACE_COORDS[raw]) return PLACE_COORDS[raw];
    let town = raw.split(",")[0].trim();
    return PLACE_COORDS[town] || null;
}

// Use valid saved coordinates first and try the reported place when coordinates are missing.
function mapCoordsForEntry(entry) {
    let lat = asNumber(entry && entry.latitude);
    let lng = asNumber(entry && entry.longitude);
    if (lat != null && lng != null) {
        return { latitude: lat, longitude: lng };
    }
    let named = coordsForName(entry && entry.community_name) || coordsForName(entry && entry.reported_place);
    if (named) return { latitude: named.latitude, longitude: named.longitude };
    let communityLat = asNumber(entry && entry.community_latitude);
    let communityLng = asNumber(entry && entry.community_longitude);
    if (communityLat != null && communityLng != null) {
        return { latitude: communityLat, longitude: communityLng };
    }
    return null;
}

// Converts date.
function asDate(value) {
    if (!value) return null;
    if (value instanceof Date && !isNaN(value.getTime())) {
        return value.toISOString().slice(0, 10);
    }
    let match = String(value).match(/(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : null;
}

// Handles entry snapshot.
function entrySnapshot(row) {
    return {
        entry_id: row.entry_id || null,
        client_id: row.client_id || null,
        project_id: row.project_id,
        community_id: row.community_id,
        entry_date: asDate(row.entry_date),
        people_served: asNumber(row.people_served),
        employees: asNumber(row.employees),
        hours_worked: asNumber(row.hours_worked),
        monthly_revenue: asNumber(row.monthly_revenue),
        currency: row.currency || null,
        note: row.note || "",
        latitude: asNumber(row.latitude),
        longitude: asNumber(row.longitude),
        recorded_by: row.recorded_by
    };
}

// Handles values differ.
function valuesDiffer(left, right) {
    let keys = ["people_served", "employees", "hours_worked", "monthly_revenue", "note", "currency"];
    for (let key of keys) {
        if (String(left[key] == null ? "" : left[key]) !== String(right[key] == null ? "" : right[key])) {
            return true;
        }
    }
    return false;
}

// Handles monday of.
function mondayOf(dateValue) {
    let raw = asDate(dateValue) || asDate(new Date().toISOString());
    let parts = raw.split("-");
    let day = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
    let weekday = day.getUTCDay();
    let diff = weekday === 0 ? -6 : 1 - weekday;
    day.setUTCDate(day.getUTCDate() + diff);
    return day.toISOString().slice(0, 10);
}

// Reads the builder's JSON data safely and uses a fallback when it is missing or invalid.
function parseJson(text, fallback) {
    if (!text) return fallback;
    try {
        return JSON.parse(text);
    } catch {
        return fallback;
    }
}

// Converts the field app's request body into a normalized database entry.
function payloadFromBody(body, staffId) {
    let revenue = asNumber(body.monthly_revenue);
    let lat = asNumber(body.latitude);
    let lng = asNumber(body.longitude);
    if ((lat == null) !== (lng == null)) {
        lat = null;
        lng = null;
    }
    return {
        client_id: body.client_id ? String(body.client_id) : null,
        project_id: asNumber(body.project_id),
        community_id: asNumber(body.community_id),
        recorded_by: staffId,
        entry_date: asDate(body.entry_date) || asDate(new Date().toISOString()),
        entry_type: "visit",
        latitude: lat,
        longitude: lng,
        people_served: asNumber(body.people_served),
        employees: asNumber(body.employees),
        hours_worked: asNumber(body.hours_worked),
        monthly_revenue: revenue,
        currency: revenue == null ? null : (body.currency || "SBD"),
        note: (body.note || "").trim() || null,
        review_status: "pending",
        photo_json: JSON.stringify(body.photos || []),
        reported_project: (body.project_name || "").trim() || null,
        reported_place: (body.place_name || "").trim() || null
    };
}

// Handles same name.
function sameName(left, right) {
    return String(left || "").trim().toLowerCase() === String(right || "").trim().toLowerCase();
}

// Finds or creates project.
async function findOrCreateProject(db, insertAndId, name, id) {
    if (id) {
        let byId = await db("project").where({ project_id: id }).first();
        if (byId) return byId.project_id;
    }
    let label = (name || "").trim();
    if (!label) return null;
    let rows = await db("project");
    let hit = rows.find(function (row) {
        return sameName(row.project_name, label);
    });
    if (hit) return hit.project_id;
    let pillar = await db("pillar").orderBy("pillar_id").first();
    if (!pillar) return null;
    return insertAndId("project", {
        project_name: label,
        pillar_id: pillar.pillar_id,
        project_kind: "project"
    }, "project_id");
}

// Finds or creates community.
async function findOrCreateCommunity(db, insertAndId, name, id) {
    if (id) {
        let byId = await db("community").where({ community_id: id }).first();
        if (byId) return byId.community_id;
    }
    let label = (name || "").trim();
    if (!label) return null;
    let rows = await db("community");
    let hit = rows.find(function (row) {
        return sameName(row.community_name, label);
    });
    if (hit) {
        let known = coordsForName(hit.community_name);
        if (known && (hit.latitude == null || hit.longitude == null)) {
            await db("community").where({ community_id: hit.community_id }).update({
                latitude: known.latitude,
                longitude: known.longitude
            });
        }
        return hit.community_id;
    }
    let known = coordsForName(label);
    return insertAndId("community", {
        community_name: label,
        province: "Field report",
        latitude: known ? known.latitude : null,
        longitude: known ? known.longitude : null
    }, "community_id");
}

// Ensures project place.
async function ensureProjectPlace(db, projectId, communityId) {
    if (!projectId || !communityId) return;
    let link = await db("project_community").where({
        project_id: projectId,
        community_id: communityId
    }).first();
    if (!link) {
        await db("project_community").insert({
            project_id: projectId,
            community_id: communityId
        });
    }
}

// Keep snapshots of both entries for review and reuse an existing conflict for the same pair.
async function openConflict(db, insertAndId, left, right) {
    let existing = await db("field_conflict")
        .where({ status: "open" })
        .andWhere(function () {
            this.where(function () {
                this.where("left_entry_id", left.entry_id).andWhere("right_entry_id", right.entry_id);
            }).orWhere(function () {
                this.where("left_entry_id", right.entry_id).andWhere("right_entry_id", left.entry_id);
            });
        })
        .first();
    if (existing) return existing.conflict_id;
    return insertAndId("field_conflict", {
        left_entry_id: left.entry_id,
        right_entry_id: right.entry_id,
        project_id: right.project_id,
        community_id: right.community_id,
        entry_date: right.entry_date,
        status: "open",
        left_json: JSON.stringify(entrySnapshot(left)),
        right_json: JSON.stringify(entrySnapshot(right))
    }, "conflict_id");
}

// Use the device-generated client ID to handle retries and preserve edits that need staff review.
async function syncOneEntry(db, insertAndId, staff, body) {
    let payload = payloadFromBody(body, staff.staff_id);
    if (!payload.client_id) {
        return { status: "error", error: "missing client_id" };
    }
    // The client ID matches retries to the same row. Only its author can edit it while pending.
    let existing = await db("field_entry").where({ client_id: payload.client_id }).first();
    if (existing) {
        let sameStaff = String(existing.recorded_by) === String(staff.staff_id);
        if (!sameStaff || existing.review_status !== "pending") {
            return {
                client_id: payload.client_id,
                entry_id: existing.entry_id,
                status: "locked",
                review_status: existing.review_status
            };
        }
        payload.project_id = await findOrCreateProject(db, insertAndId, payload.reported_project, payload.project_id);
        payload.community_id = await findOrCreateCommunity(db, insertAndId, payload.reported_place, payload.community_id);
        if (!payload.project_id || !payload.community_id) {
            return { client_id: payload.client_id, status: "error", error: "missing project" };
        }
        await ensureProjectPlace(db, payload.project_id, payload.community_id);
        await db("field_entry").where({ entry_id: existing.entry_id }).update({
            project_id: payload.project_id,
            community_id: payload.community_id,
            reported_project: payload.reported_project,
            reported_place: payload.reported_place,
            entry_date: payload.entry_date,
            people_served: payload.people_served,
            employees: payload.employees,
            hours_worked: payload.hours_worked,
            monthly_revenue: payload.monthly_revenue,
            currency: payload.currency,
            note: payload.note,
            latitude: payload.latitude,
            longitude: payload.longitude,
            photo_json: payload.photo_json
        });
        return {
            client_id: payload.client_id,
            entry_id: existing.entry_id,
            status: "saved",
            created: false,
            review_status: "pending"
        };
    }
    payload.project_id = await findOrCreateProject(db, insertAndId, payload.reported_project, payload.project_id);
    payload.community_id = await findOrCreateCommunity(db, insertAndId, payload.reported_place, payload.community_id);
    if (!payload.project_id || !payload.community_id) {
        return { client_id: payload.client_id, status: "error", error: "missing project" };
    }
    await ensureProjectPlace(db, payload.project_id, payload.community_id);

    if (body.entry_id) {
        let base = await db("field_entry").where({ entry_id: body.entry_id }).first();
        if (base && String(base.recorded_by) !== String(staff.staff_id) && valuesDiffer(entrySnapshot(base), payload)) {
            let entryId = await insertAndId("field_entry", payload, "entry_id");
            let created = await db("field_entry").where({ entry_id: entryId }).first();
            await openConflict(db, insertAndId, base, created);
            return { client_id: payload.client_id, entry_id: entryId, status: "saved", created: true };
        }
        if (base && base.review_status === "pending" && String(base.recorded_by) === String(staff.staff_id)) {
            await db("field_entry").where({ entry_id: base.entry_id }).update({
                people_served: payload.people_served,
                employees: payload.employees,
                hours_worked: payload.hours_worked,
                monthly_revenue: payload.monthly_revenue,
                currency: payload.currency,
                note: payload.note,
                latitude: payload.latitude,
                longitude: payload.longitude,
                photo_json: payload.photo_json
            });
            return { client_id: payload.client_id, entry_id: base.entry_id, status: "saved", created: false };
        }
    }

    // Different devices can record the same project, place, and date under different IDs.
    // Save both entries for staff review if this happens.
    let twins = await db("field_entry").where({
        project_id: payload.project_id,
        community_id: payload.community_id
    }).whereNot("recorded_by", staff.staff_id);
    let twin = twins.find(function (row) {
        return asDate(row.entry_date) === payload.entry_date;
    });

    let entryId = await insertAndId("field_entry", payload, "entry_id");
    if (twin) {
        let created = await db("field_entry").where({ entry_id: entryId }).first();
        await openConflict(db, insertAndId, twin, created);
    }
    return { client_id: payload.client_id, entry_id: entryId, status: "saved", created: true };
}

// Calculates the public impact totals from approved field entries.
async function publicImpactTotals(db) {
    // Field app records have a client ID; seed rows without one are not public impact data.
    let rows = await db("field_entry").where({ review_status: "approved" }).whereNotNull("client_id");
    let totals = {
        hasApproved: rows.length > 0,
        people_served: 0,
        employees: 0,
        hours_worked: 0,
        monthly_revenue: 0,
        as_of: null
    };
    for (let row of rows) {
        totals.people_served += asNumber(row.people_served) || 0;
        totals.employees += asNumber(row.employees) || 0;
        totals.hours_worked += asNumber(row.hours_worked) || 0;
        totals.monthly_revenue += asNumber(row.monthly_revenue) || 0;
        let day = asDate(row.entry_date);
        if (day && (!totals.as_of || day > totals.as_of)) totals.as_of = day;
    }
    return totals;
}

// Only approved field visits can appear on the public impact map.
async function publicImpactEntries(db) {
    let entries = await db("field_entry as e")
        .join("project as p", "p.project_id", "e.project_id")
        .leftJoin("community as c", "c.community_id", "e.community_id")
        .where("e.review_status", "approved")
        .whereNotNull("e.client_id")
        .select(
            "e.entry_id", "e.project_id", "e.entry_date", "e.entry_type", "e.latitude", "e.longitude",
            "e.people_served", "e.employees", "e.hours_worked", "e.monthly_revenue",
            "e.currency", "e.story_text", "e.public_highlight", "e.reported_place",
            "p.project_name", "p.project_kind", "p.description as project_description",
            "c.community_name", "c.province",
            "c.latitude as community_latitude", "c.longitude as community_longitude"
        )
        .orderBy("e.entry_date", "desc");

    // Photos need a saved consent record, and any withdrawal hides the photo.
    let entryIds = entries.map(function (entry) { return entry.entry_id; });
    let photos = entryIds.length
        ? await db("entry_photo").whereIn("entry_id", entryIds).orderBy("photo_order")
        : [];
    let photoIds = photos.map(function (photo) { return photo.photo_id; });
    let consents = photoIds.length
        ? await db("photo_consent").whereIn("photo_id", photoIds)
        : [];
    let storyConsents = entryIds.length
        ? await db("story_consent").whereIn("entry_id", entryIds)
        : [];

    entries.forEach(function (entry) {
        let storyRecords = storyConsents.filter(function (consent) {
            return String(consent.entry_id) === String(entry.entry_id);
        });
        let storyAllowed = hasActiveConsent(storyRecords);
        entry.public_story_text = storyAllowed ? entry.story_text : null;
        entry.public_highlight = storyAllowed ? entry.public_highlight : null;
        delete entry.story_text;

        let safePhoto = photos.find(function (photo) {
            if (String(photo.entry_id) !== String(entry.entry_id)) return false;
            return hasActiveConsent(consents.filter(function (consent) {
                return String(consent.photo_id) === String(photo.photo_id);
            }), photo.has_people);
        });
        entry.photo_url = safePhoto ? "/impact/photo/" + safePhoto.photo_id : null;
        entry.photo_caption = safePhoto ? safePhoto.caption : null;
        entry.crop_x = safePhoto?.crop_x ?? 50;
        entry.crop_y = safePhoto?.crop_y ?? 50;
        entry.crop_zoom = safePhoto?.crop_zoom ?? 100;
        let pin = mapCoordsForEntry(entry);
        if (pin) {
            entry.latitude = pin.latitude;
            entry.longitude = pin.longitude;
        }
    });

    return entries;
}

// Handles approved hours by week.
async function approvedHoursByWeek(db, staffId) {
    let rows = await db("field_entry").where({ recorded_by: staffId, review_status: "approved" });
    let weeks = {};
    for (let row of rows) {
        let start = mondayOf(row.entry_date);
        if (!weeks[start]) {
            weeks[start] = { week_start: start, hours: 0, revenue: 0 };
        }
        weeks[start].hours += asNumber(row.hours_worked) || 0;
        weeks[start].revenue += asNumber(row.monthly_revenue) || 0;
    }
    return weeks;
}

// Handles staff week summaries.
async function staffWeekSummaries(db, person) {
    let weeks = await approvedHoursByWeek(db, person.staff_id);
    let paidRows = await db("staff_pay_week").where({ staff_id: person.staff_id });
    let paidMap = {};
    paidRows.forEach(function (row) {
        paidMap[asDate(row.week_start)] = !!row.paid;
    });
    let wage = asNumber(person.hourly_wage) || 0;
    return Object.keys(weeks).sort().reverse().map(function (start) {
        let week = weeks[start];
        return {
            week_start: start,
            hours: week.hours,
            revenue: week.revenue,
            owed: Math.round(week.hours * wage * 100) / 100,
            paid: !!paidMap[start]
        };
    });
}

// Handles hours by staff in range.
async function hoursByStaffInRange(db, start, end) {
    let startDate = asDate(start);
    let endDate = asDate(end);
    if (!startDate || !endDate) return [];
    let rows = await db("field_entry").where({ review_status: "approved" });
    let totals = {};
    for (let row of rows) {
        let day = asDate(row.entry_date);
        if (!day || day < startDate || day > endDate) continue;
        if (row.recorded_by == null) continue;
        let key = String(row.recorded_by);
        if (!totals[key]) totals[key] = 0;
        totals[key] += asNumber(row.hours_worked) || 0;
    }
    return Object.keys(totals).map(function (key) {
        return {
            staff_id: Number(key),
            hours: Math.round(totals[key] * 100) / 100
        };
    });
}

// Handles this week hours.
function thisWeekHours(weeks) {
    let start = mondayOf(new Date().toISOString());
    for (let week of weeks) {
        if (week.week_start === start) return week;
    }
    return { hours: 0, owed: 0, revenue: 0 };
}

// Photos marked as showing no people need no records. Otherwise, every recorded consent must be active.
function hasActiveConsent(records, hasPeople) {
    if (hasPeople === false || hasPeople === 0 || hasPeople === "false") {
        return records.length === 0;
    }
    return records.length > 0 && records.every(function (record) {
        return !record.consent_withdrawn_at && String(record.person_first_name || "").trim()
            && record.consent_date && (!record.is_child || String(record.guardian_first_name || "").trim());
    });
}

module.exports = {
    hasActiveConsent,
    asNumber,
    asDate,
    coordsForName,
    mapCoordsForEntry,
    mondayOf,
    parseJson,
    payloadFromBody,
    syncOneEntry,
    publicImpactTotals,
    publicImpactEntries,
    staffWeekSummaries,
    hoursByStaffInRange,
    thisWeekHours,
    entrySnapshot
};
