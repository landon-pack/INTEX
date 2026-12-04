// Sets up the database tables and adds new fields to older installations when the app starts.
// Tables match database.sql as closely as sqlite will allow.
// Postgres already loaded from that script skips createTable.

async function dropIfExists(db, name) {
    if (await db.schema.hasTable(name)) {
        await db.schema.dropTable(name);
    }
}

// Checks whether legacy prospect table.
async function isLegacyProspectTable(db) {
    if (!(await db.schema.hasTable("prospect"))) return false;
    return db.schema.hasColumn("prospect", "email");
}

// Handles reset legacy app tables.
async function resetLegacyAppTables(db) {
    if (!(await isLegacyProspectTable(db))) return false;
    let tables = [
        "block",
        "page_version",
        "page",
        "prospect_note",
        "prospect_pillar",
        "prospect_support",
        "status_change",
        "triage_override",
        "inquiry_triage",
        "prospect",
        "inquiry",
        "contact_organization",
        "contact",
        "organization",
        "photo_consent",
        "story_consent",
        "entry_photo",
        "field_conflict",
        "staff_pay_week",
        "field_entry",
        "project_community",
        "project",
        "community",
        "audit_log",
        "crm_status",
        "support_type",
        "pillar"
    ];
    for (let name of tables) {
        await dropIfExists(db, name);
    }
    if (await db.schema.hasTable("login_attempt") && !(await db.schema.hasColumn("login_attempt", "attempted_email"))) {
        await dropIfExists(db, "login_attempt");
    }
    return true;
}

// Creates table.
async function createTable(db, name, build) {
    if (await db.schema.hasTable(name)) return;
    await db.schema.createTable(name, build);
}

// Creates app tables.
async function createAppTables(db) {
    await createTable(db, "staff", function (table) {
        table.increments("staff_id");
        table.string("email").notNullable().unique();
        table.string("first_name").notNullable();
        table.string("last_name");
        table.string("role").notNullable();
        table.boolean("active").notNullable().defaultTo(true);
        table.text("password_hash");
        table.string("mfa_secret");
        table.boolean("mfa_enrolled").notNullable().defaultTo(false);
        table.decimal("hourly_wage", 10, 2);
        table.string("wage_currency", 3);
        table.timestamp("created_at").defaultTo(db.fn.now());
    });

    await createTable(db, "login_attempt", function (table) {
        table.increments("login_id");
        table.integer("staff_id").references("staff_id").inTable("staff");
        table.string("attempted_email").notNullable();
        table.timestamp("login_time").notNullable().defaultTo(db.fn.now());
        table.string("result").notNullable();
        table.string("ip_address");
    });

    await createTable(db, "inquiry_email_rate_limit", function (table) {
        table.string("email_hash", 64).notNullable();
        table.date("submission_day").notNullable();
        table.integer("accepted_count").notNullable().defaultTo(0);
        table.primary(["email_hash", "submission_day"]);
    });

    await createTable(db, "pillar", function (table) {
        table.increments("pillar_id");
        table.string("pillar_name").notNullable().unique();
    });

    await createTable(db, "support_type", function (table) {
        table.increments("support_type_id");
        table.string("support_name").notNullable().unique();
    });

    await createTable(db, "community", function (table) {
        table.increments("community_id");
        table.string("community_name").notNullable();
        table.string("province").notNullable();
        table.decimal("latitude", 9, 6);
        table.decimal("longitude", 9, 6);
        table.unique(["community_name", "province"]);
    });

    await createTable(db, "project", function (table) {
        table.increments("project_id");
        table.string("project_name").notNullable();
        table.integer("pillar_id").notNullable().references("pillar_id").inTable("pillar");
        table.string("project_kind").notNullable();
        table.text("description");
        table.date("start_date");
        table.text("self_sustaining_goal");
    });

    await createTable(db, "project_community", function (table) {
        table.integer("project_id").notNullable().references("project_id").inTable("project");
        table.integer("community_id").notNullable().references("community_id").inTable("community");
        table.primary(["project_id", "community_id"]);
    });

    await createTable(db, "field_entry", function (table) {
        table.increments("entry_id");
        table.integer("project_id").notNullable().references("project_id").inTable("project");
        table.integer("community_id");
        table.integer("recorded_by").notNullable().references("staff_id").inTable("staff");
        table.integer("reviewed_by").references("staff_id").inTable("staff");
        table.date("entry_date").notNullable();
        table.string("entry_type").notNullable();
        table.decimal("latitude", 9, 6);
        table.decimal("longitude", 9, 6);
        table.integer("people_served");
        table.integer("employees");
        table.decimal("hours_worked", 8, 2);
        table.decimal("monthly_revenue", 12, 2);
        table.string("currency", 3);
        table.text("note");
        table.text("story_text");
        table.text("public_highlight");
        table.string("review_status").notNullable().defaultTo("pending");
        table.timestamp("reviewed_at");
        table.string("client_id").unique();
        table.text("photo_json");
        table.string("reported_project");
        table.string("reported_place");
    });

    await createTable(db, "field_conflict", function (table) {
        table.increments("conflict_id");
        table.integer("left_entry_id").notNullable().references("entry_id").inTable("field_entry");
        table.integer("right_entry_id").notNullable().references("entry_id").inTable("field_entry");
        table.integer("project_id").references("project_id").inTable("project");
        table.integer("community_id");
        table.date("entry_date");
        table.string("status").notNullable().defaultTo("open");
        table.integer("resolved_entry_id").references("entry_id").inTable("field_entry");
        table.integer("resolved_by").references("staff_id").inTable("staff");
        table.timestamp("resolved_at");
        table.text("left_json");
        table.text("right_json");
    });

    await createTable(db, "staff_pay_week", function (table) {
        table.increments("pay_week_id");
        table.integer("staff_id").notNullable().references("staff_id").inTable("staff");
        table.date("week_start").notNullable();
        table.boolean("paid").notNullable().defaultTo(false);
        table.unique(["staff_id", "week_start"]);
    });

    await createTable(db, "entry_photo", function (table) {
        table.increments("photo_id");
        table.integer("entry_id").notNullable().references("entry_id").inTable("field_entry");
        table.integer("photo_order").notNullable().defaultTo(1);
        table.text("photo_file_key").notNullable();
        table.boolean("has_people").notNullable().defaultTo(true);
        table.smallint("crop_x").notNullable().defaultTo(50);
        table.smallint("crop_y").notNullable().defaultTo(50);
        table.smallint("crop_zoom").notNullable().defaultTo(100);
        table.text("caption");
        table.timestamp("uploaded_at").defaultTo(db.fn.now());
        table.unique(["entry_id", "photo_order"]);
    });

    await createTable(db, "photo_consent", function (table) {
        table.increments("photo_consent_id");
        table.integer("photo_id").notNullable().references("photo_id").inTable("entry_photo");
        table.string("person_first_name").notNullable();
        table.string("person_last_name");
        table.date("consent_date").notNullable();
        table.boolean("is_child").notNullable().defaultTo(false);
        table.string("guardian_first_name");
        table.string("guardian_last_name");
        table.timestamp("consent_withdrawn_at");
    });

    await createTable(db, "story_consent", function (table) {
        table.increments("story_consent_id");
        table.integer("entry_id").notNullable().references("entry_id").inTable("field_entry");
        table.string("person_first_name").notNullable();
        table.string("person_last_name");
        table.date("consent_date").notNullable();
        table.boolean("is_child").notNullable().defaultTo(false);
        table.string("guardian_first_name");
        table.string("guardian_last_name");
        table.timestamp("consent_withdrawn_at");
    });

    await createTable(db, "page", function (table) {
        table.increments("page_id");
        table.string("page_slug").notNullable().unique();
        table.string("page_name").notNullable();
        table.string("page_kind").notNullable();
        table.integer("published_version_id");
        table.boolean("in_menu").notNullable().defaultTo(false);
    });

    await createTable(db, "page_version", function (table) {
        table.increments("page_version_id");
        table.integer("page_id").notNullable().references("page_id").inTable("page");
        table.integer("saved_by").notNullable().references("staff_id").inTable("staff");
        table.integer("version_number").notNullable();
        table.string("status").notNullable().defaultTo("draft");
        table.timestamp("saved_at").notNullable().defaultTo(db.fn.now());
        table.timestamp("published_at");
        table.text("change_note");
        table.unique(["page_id", "version_number"]);
    });

    await createTable(db, "block", function (table) {
        table.increments("block_id");
        table.integer("page_version_id").notNullable().references("page_version_id").inTable("page_version");
        table.integer("block_order").notNullable();
        table.string("block_type").notNullable();
        table.text("heading");
        table.text("body_text");
        table.text("photo_file_key");
        table.text("photo_layout");
        table.text("caption");
        table.string("button_label");
        table.string("button_link");
        table.integer("source_entry_id").references("entry_id").inTable("field_entry");
        table.unique(["page_version_id", "block_order"]);
    });

    await createTable(db, "site_media", function (table) {
        table.increments("site_media_id");
        table.text("file_key").notNullable().unique();
        table.text("original_name").notNullable();
        table.string("mime_type", 80).notNullable();
        table.integer("byte_size").notNullable();
        table.binary("file_data");
        table.boolean("stored_in_s3").notNullable().defaultTo(false);
        table.integer("uploaded_by").notNullable().references("staff_id").inTable("staff");
        table.timestamp("uploaded_at").defaultTo(db.fn.now());
    });

    await createTable(db, "organization", function (table) {
        table.increments("organization_id");
        table.string("organization_name").notNullable().unique();
        table.string("organization_kind").notNullable();
    });

    await createTable(db, "contact", function (table) {
        table.increments("contact_id");
        table.string("first_name").notNullable();
        table.string("last_name");
        table.string("email").notNullable().unique();
        table.string("phone");
        table.string("country");
        table.string("state_or_province");
        table.timestamp("created_at").defaultTo(db.fn.now());
    });

    await createTable(db, "contact_organization", function (table) {
        table.integer("contact_id").notNullable().references("contact_id").inTable("contact");
        table.integer("organization_id").notNullable().references("organization_id").inTable("organization");
        table.string("role_title");
        table.boolean("is_primary_contact").notNullable().defaultTo(false);
        table.primary(["contact_id", "organization_id"]);
    });

    await createTable(db, "inquiry", function (table) {
        table.increments("inquiry_id");
        table.integer("contact_id").notNullable().references("contact_id").inTable("contact");
        table.integer("organization_id").references("organization_id").inTable("organization");
        table.string("inquiry_type").notNullable();
        table.text("message").notNullable();
        table.string("source_page").notNullable();
        table.string("university_program");
        table.string("giving_range");
        table.decimal("estimated_amount", 12, 2);
        table.string("currency", 3);
        table.boolean("consent_to_contact").notNullable();
        table.timestamp("consent_recorded_at").notNullable();
        table.boolean("newsletter").notNullable().defaultTo(false);
        table.timestamp("submitted_at").notNullable().defaultTo(db.fn.now());
        table.string("likely_value");
        table.boolean("is_spam").notNullable().defaultTo(false);
        table.string("spam_guess", 20);
    });

    // Keep each form submission as a snapshot so changed choices are not lost
    // when repeat inquiries are merged into the current inquiry record.
    await createTable(db, "inquiry_submission", function (table) {
        table.increments("inquiry_submission_id");
        table.integer("inquiry_id").notNullable().references("inquiry_id").inTable("inquiry").onDelete("CASCADE");
        table.string("submitted_email", 255).notNullable();
        table.string("first_name", 80).notNullable();
        table.string("last_name", 80);
        table.string("phone", 50);
        table.string("country", 100);
        table.string("organization_name", 200);
        table.string("organization_role", 120);
        table.string("inquiry_type", 30).notNullable();
        table.text("message").notNullable();
        table.string("source_page", 200).notNullable();
        table.string("university_program", 200);
        table.string("giving_range", 100);
        table.decimal("estimated_amount", 12, 2);
        table.string("currency", 3);
        table.boolean("consent_to_contact").notNullable();
        table.timestamp("consent_recorded_at").notNullable();
        table.boolean("newsletter").notNullable().defaultTo(false);
        table.timestamp("submitted_at").notNullable();
        table.boolean("is_reconstructed").notNullable().defaultTo(false);
        table.index(["submitted_email", "submitted_at"]);
    });

    await createTable(db, "inquiry_submission_pillar", function (table) {
        table.integer("inquiry_submission_id").notNullable().references("inquiry_submission_id").inTable("inquiry_submission").onDelete("CASCADE");
        table.integer("pillar_id").notNullable().references("pillar_id").inTable("pillar");
        table.primary(["inquiry_submission_id", "pillar_id"]);
    });

    await createTable(db, "inquiry_submission_support", function (table) {
        table.integer("inquiry_submission_id").notNullable().references("inquiry_submission_id").inTable("inquiry_submission").onDelete("CASCADE");
        table.integer("support_type_id").notNullable().references("support_type_id").inTable("support_type");
        table.primary(["inquiry_submission_id", "support_type_id"]);
    });

    await createTable(db, "crm_status", function (table) {
        table.increments("crm_status_id");
        table.string("status_name").notNullable().unique();
        table.integer("sort_order").notNullable().unique();
    });

    await createTable(db, "prospect", function (table) {
        table.increments("prospect_id");
        table.integer("organization_id").unique().references("organization_id").inTable("organization");
        table.integer("inquiry_id").unique().references("inquiry_id").inTable("inquiry");
        table.integer("owner_staff_id").references("staff_id").inTable("staff");
        table.integer("current_status_id").notNullable().references("crm_status_id").inTable("crm_status");
        table.timestamp("created_at").defaultTo(db.fn.now());
        table.timestamp("owner_assigned_at");
        table.timestamp("assignment_reminder_claimed_at");
        table.timestamp("assignment_reminder_sent_at");
        table.text("email_draft_subject");
        table.text("email_draft_body");
        table.timestamp("email_draft_at");
        table.timestamp("email_sent_at");
    });

    await createTable(db, "newsletter", function (table) {
        table.increments("newsletter_id");
        table.string("week_key").unique();
        table.date("date_start").notNullable();
        table.date("date_end").notNullable();
        table.string("status").notNullable().defaultTo("generating");
        table.string("subject", 200);
        table.text("body");
        table.text("facts_json");
        table.integer("generated_by").references("staff_id").inTable("staff");
        table.timestamp("generated_at");
        table.timestamp("sent_at");
        table.string("error_message", 300);
    });

    await createTable(db, "newsletter_delivery", function (table) {
        table.integer("newsletter_id").notNullable().references("newsletter_id").inTable("newsletter").onDelete("CASCADE");
        table.string("email").notNullable();
        table.string("recipient_name");
        table.string("delivery_status").notNullable().defaultTo("pending");
        table.timestamp("claimed_at");
        table.timestamp("sent_at");
        table.text("last_error");
        table.primary(["newsletter_id", "email"]);
    });

    await createTable(db, "prospect_pillar", function (table) {
        table.integer("prospect_id").notNullable().references("prospect_id").inTable("prospect");
        table.integer("pillar_id").notNullable().references("pillar_id").inTable("pillar");
        table.primary(["prospect_id", "pillar_id"]);
    });

    await createTable(db, "prospect_support", function (table) {
        table.integer("prospect_id").notNullable().references("prospect_id").inTable("prospect");
        table.integer("support_type_id").notNullable().references("support_type_id").inTable("support_type");
        table.primary(["prospect_id", "support_type_id"]);
    });

    await createTable(db, "prospect_note", function (table) {
        table.increments("note_id");
        table.integer("prospect_id").notNullable().references("prospect_id").inTable("prospect");
        table.integer("author_staff_id").notNullable().references("staff_id").inTable("staff");
        table.timestamp("note_at").notNullable().defaultTo(db.fn.now());
        table.text("note_text").notNullable();
    });

    await createTable(db, "status_change", function (table) {
        table.increments("status_change_id");
        table.integer("prospect_id").notNullable().references("prospect_id").inTable("prospect");
        table.integer("from_status_id").references("crm_status_id").inTable("crm_status");
        table.integer("to_status_id").notNullable().references("crm_status_id").inTable("crm_status");
        table.integer("changed_by_staff_id").references("staff_id").inTable("staff");
        table.timestamp("status_at").notNullable().defaultTo(db.fn.now());
    });

    await createTable(db, "audit_log", function (table) {
        table.increments("audit_log_id");
        table.integer("staff_id").references("staff_id").inTable("staff");
        table.string("action_name").notNullable();
        table.string("record_type");
        table.integer("record_id");
        table.timestamp("occurred_at").notNullable().defaultTo(db.fn.now());
        table.text("details");
    });

    await createTable(db, "inquiry_triage", function (table) {
        table.increments("triage_id");
        table.integer("prospect_id").notNullable().unique().references("prospect_id").inTable("prospect");
        table.string("predicted_inquiry_type").notNullable();
        table.string("predicted_pillar_name");
        table.string("predicted_likely_value").notNullable();
        table.boolean("predicted_is_spam").notNullable().defaultTo(false);
        table.integer("predicted_owner_staff_id").references("staff_id").inTable("staff");
        table.string("model_name").notNullable();
        table.text("reason");
        table.timestamp("applied_at").notNullable().defaultTo(db.fn.now());
        table.timestamp("confirmed_at");
    });

    await createTable(db, "triage_override", function (table) {
        table.increments("override_id");
        table.integer("prospect_id").notNullable().references("prospect_id").inTable("prospect");
        table.integer("staff_id").references("staff_id").inTable("staff");
        table.string("field_name").notNullable();
        table.text("predicted_value");
        table.text("actual_value");
        table.timestamp("overridden_at").notNullable().defaultTo(db.fn.now());
    });

    await createTable(db, "partner_suggestion", function (table) {
        table.increments("suggestion_id");
        table.string("organization_name").notNullable();
        table.string("website");
        table.string("location");
        table.text("mission_summary");
        table.text("alignment_reason");
        table.text("partnership_idea");
        table.string("contact_hint");
        table.string("search_focus");
        table.integer("generated_by").references("staff_id").inTable("staff");
        table.timestamp("generated_at").notNullable().defaultTo(db.fn.now());
    });
}

// Leave existing tables and data in place while adding newly required columns.
async function addColumnIfMissing(db, tableName, column, build) {
    if (!(await db.schema.hasTable(tableName))) return;
    if (await db.schema.hasColumn(tableName, column)) return;
    await db.schema.table(tableName, build);
}

// Apply changes that older installations need before the current app can use their data.
async function migrateFieldColumns(db) {
    await addColumnIfMissing(db, "site_media", "file_data", function (table) {
        table.binary("file_data");
    });
    await addColumnIfMissing(db, "site_media", "stored_in_s3", function (table) {
        table.boolean("stored_in_s3").notNullable().defaultTo(false);
    });
    await addColumnIfMissing(db, "block", "photo_layout", function (table) {
        table.text("photo_layout");
    });
    // Old and newly uploaded photos start with a centered preview at normal size.
    for (const [column, initial] of [["crop_x", 50], ["crop_y", 50], ["crop_zoom", 100]]) {
        await addColumnIfMissing(db, "entry_photo", column, function (table) {
            table.smallint(column).notNullable().defaultTo(initial);
        });
    }
    await addColumnIfMissing(db, "entry_photo", "has_people", function (table) {
        table.boolean("has_people").notNullable().defaultTo(true);
    });
    if (!(await db.schema.hasTable("staff_invoice_adjustment"))) {
        await db.schema.createTable("staff_invoice_adjustment", function (table) {
            table.increments("adjustment_id");
            table.integer("staff_id").notNullable().references("staff_id").inTable("staff");
            table.date("period_start").notNullable();
            table.date("period_end").notNullable();
            table.decimal("extra_amount", 12, 2).notNullable().defaultTo(0);
            table.string("currency", 3).notNullable();
            table.string("note", 250);
            table.integer("updated_by").references("staff_id").inTable("staff");
            table.timestamp("updated_at").notNullable().defaultTo(db.fn.now());
            table.unique(["staff_id", "period_start", "period_end"]);
        });
    }
    await addColumnIfMissing(db, "prospect", "owner_assigned_at", function (table) {
        table.timestamp("owner_assigned_at");
    });
    await addColumnIfMissing(db, "prospect", "assignment_reminder_claimed_at", function (table) {
        table.timestamp("assignment_reminder_claimed_at");
    });
    await addColumnIfMissing(db, "prospect", "assignment_reminder_sent_at", function (table) {
        table.timestamp("assignment_reminder_sent_at");
    });
    await db("prospect").whereNotNull("owner_staff_id").whereNull("owner_assigned_at")
        .update({ owner_assigned_at: db.raw("created_at") });
    await addColumnIfMissing(db, "staff", "hourly_wage", function (table) {
        table.decimal("hourly_wage", 10, 2);
    });
    await addColumnIfMissing(db, "staff", "wage_currency", function (table) {
        table.string("wage_currency", 3);
    });
    await addColumnIfMissing(db, "field_entry", "client_id", function (table) {
        table.string("client_id").unique();
    });
    await addColumnIfMissing(db, "field_entry", "photo_json", function (table) {
        table.text("photo_json");
    });
    await addColumnIfMissing(db, "field_entry", "reported_project", function (table) {
        table.string("reported_project");
    });
    await addColumnIfMissing(db, "field_entry", "reported_place", function (table) {
        table.string("reported_place");
    });
    await addColumnIfMissing(db, "community", "latitude", function (table) {
        table.decimal("latitude", 9, 6);
    });
    await addColumnIfMissing(db, "community", "longitude", function (table) {
        table.decimal("longitude", 9, 6);
    });
    await addColumnIfMissing(db, "page", "in_menu", function (table) {
        table.boolean("in_menu").notNullable().defaultTo(false);
    });
    await addColumnIfMissing(db, "prospect", "email_draft_subject", function (table) {
        table.text("email_draft_subject");
    });
    await addColumnIfMissing(db, "prospect", "email_draft_body", function (table) {
        table.text("email_draft_body");
    });
    await addColumnIfMissing(db, "prospect", "email_draft_at", function (table) {
        table.timestamp("email_draft_at");
    });
    await addColumnIfMissing(db, "prospect", "email_sent_at", function (table) {
        table.timestamp("email_sent_at");
    });
    await addColumnIfMissing(db, "field_entry", "public_highlight", function (table) {
        table.text("public_highlight");
    });
    await addColumnIfMissing(db, "inquiry", "likely_value", function (table) {
        table.string("likely_value");
    });
    await addColumnIfMissing(db, "inquiry", "is_spam", function (table) {
        table.boolean("is_spam").notNullable().defaultTo(false);
    });
    await addColumnIfMissing(db, "inquiry", "spam_guess", function (table) {
        table.string("spam_guess", 20);
    });
}

// Handles seed field catalog.
async function seedFieldCatalog(db) {
    let fieldWork = require("./field-work");
    let education = await db("pillar").where({ pillar_name: "Education" }).first();
    let needs = await db("pillar").where({ pillar_name: "Basic human needs" }).first();
    let jobs = await db("pillar").where({ pillar_name: "Job creation" }).first();
    let places = [
        { community_name: "Honiara", province: "Guadalcanal" },
        { community_name: "Auki", province: "Malaita" }
    ];
    for (let place of places) {
        let coords = fieldWork.coordsForName(place.community_name);
        let row = await db("community").where({
            community_name: place.community_name,
            province: place.province
        }).first();
        if (!row) {
            await db("community").insert({
                community_name: place.community_name,
                province: place.province,
                latitude: coords ? coords.latitude : null,
                longitude: coords ? coords.longitude : null
            });
        } else if (coords && (row.latitude == null || row.longitude == null)) {
            await db("community").where({ community_id: row.community_id }).update({
                latitude: coords.latitude,
                longitude: coords.longitude
            });
        }
    }
    let existingPlaces = await db("community");
    for (let row of existingPlaces) {
        if (row.latitude != null && row.longitude != null) continue;
        let coords = fieldWork.coordsForName(row.community_name);
        if (!coords) continue;
        await db("community").where({ community_id: row.community_id }).update({
            latitude: coords.latitude,
            longitude: coords.longitude
        });
    }
    let projects = [
        { project_name: "School fees", pillar_id: education && education.pillar_id, project_kind: "project" },
        { project_name: "WASH stations", pillar_id: needs && needs.pillar_id, project_kind: "project" },
        { project_name: "Food support", pillar_id: needs && needs.pillar_id, project_kind: "project" },
        { project_name: "Community shop", pillar_id: jobs && jobs.pillar_id, project_kind: "business" }
    ];
    for (let project of projects) {
        if (!project.pillar_id) continue;
        let row = await db("project").where({ project_name: project.project_name }).first();
        if (!row) {
            await db("project").insert({
                project_name: project.project_name,
                pillar_id: project.pillar_id,
                project_kind: project.project_kind
            });
        }
    }
    let honiara = await db("community").where({ community_name: "Honiara", province: "Guadalcanal" }).first();
    let auki = await db("community").where({ community_name: "Auki", province: "Malaita" }).first();
    let allProjects = await db("project");
    for (let project of allProjects) {
        for (let place of [honiara, auki]) {
            if (!place) continue;
            let link = await db("project_community").where({
                project_id: project.project_id,
                community_id: place.community_id
            }).first();
            if (!link) {
                await db("project_community").insert({
                    project_id: project.project_id,
                    community_id: place.community_id
                });
            }
        }
    }
}

// Handles seed lookups.
async function seedLookups(db) {
    let pillars = ["Education", "Basic human needs", "Job creation"];
    for (let name of pillars) {
        let row = await db("pillar").where({ pillar_name: name }).first();
        if (!row) await db("pillar").insert({ pillar_name: name });
    }
    let supports = ["Funding", "Student projects", "Mentoring", "Expertise", "In-kind support"];
    for (let name of supports) {
        let row = await db("support_type").where({ support_name: name }).first();
        if (!row) await db("support_type").insert({ support_name: name });
    }
    let statuses = ["New", "Contacted", "In conversation", "Partner/Donor", "Closed"];
    for (let i = 0; i < statuses.length; i += 1) {
        let row = await db("crm_status").where({ status_name: statuses[i] }).first();
        if (!row) await db("crm_status").insert({ status_name: statuses[i], sort_order: i + 1 });
    }
}

module.exports = {
    resetLegacyAppTables,
    createAppTables,
    seedLookups,
    migrateFieldColumns,
    seedFieldCatalog
};
