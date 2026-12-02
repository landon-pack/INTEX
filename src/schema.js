// Tables match database.sql as closely as sqlite will allow.
// Postgres already loaded from that script skips createTable.

async function dropIfExists(db, name) {
    if (await db.schema.hasTable(name)) {
        await db.schema.dropTable(name);
    }
}

async function isLegacyProspectTable(db) {
    if (!(await db.schema.hasTable("prospect"))) return false;
    return db.schema.hasColumn("prospect", "email");
}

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
        "prospect",
        "inquiry",
        "contact_organization",
        "contact",
        "organization",
        "photo_consent",
        "story_consent",
        "entry_photo",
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

async function createTable(db, name, build) {
    if (await db.schema.hasTable(name)) return;
    await db.schema.createTable(name, build);
}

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
        table.string("review_status").notNullable().defaultTo("pending");
        table.timestamp("reviewed_at");
    });

    await createTable(db, "entry_photo", function (table) {
        table.increments("photo_id");
        table.integer("entry_id").notNullable().references("entry_id").inTable("field_entry");
        table.integer("photo_order").notNullable().defaultTo(1);
        table.text("photo_file_key").notNullable();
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
        table.text("caption");
        table.string("button_label");
        table.string("button_link");
        table.integer("source_entry_id").references("entry_id").inTable("field_entry");
        table.unique(["page_version_id", "block_order"]);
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
}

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
    seedLookups
};
