// Class-style Express app: requires at the top, then helpers, then app.get / app.post.
// Every database call goes through Knex (getDb). We do not use the pg client directly.
let express = require("express");
let app = express();
let path = require("path");
let bodyParser = require("body-parser");
let session = require("express-session");
let multer = require("multer");
let fs = require("fs");
let bcrypt = require("bcryptjs");
let nodemailer = require("nodemailer");
// otplib builds the 6-digit codes that Google Authenticator / Authy show.
let { generateSecret, generateURI, generate, verify } = require("otplib");

function isLocalDemo() {
    return !process.env.DB_HOST;
}
const { getDb, closeDb } = require("./src/db");

let STAFF_ROLES = ["admin", "editor", "viewer"];
let PROSPECT_STATUSES = ["New", "Contacted", "In conversation", "Partner/Donor", "Closed"];
let PROSPECT_KINDS = ["Person", "Organization"];
let PILLARS = ["Education", "Basic human needs", "Job creation"];
let SUPPORT_TYPES = ["funding", "student projects", "mentoring", "expertise", "in-kind"];
let PAGE_SIZE = 20;
let LOGIN_LOCK_AFTER = 5;
let LOGIN_LOCK_MINUTES = 15;

app.disable("x-powered-by");
app.set("trust proxy", 1);

// Read form submissions and JSON request bodies so route handlers can use req.body.
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());

// EJS renders the page templates, and the views folder tells Express where to find them.
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// One local stylesheet. Cache it so a return visit does not download it again.
app.use(express.static(path.join(__dirname, "public"), { maxAge: "7d" }));

// Sessions let the app keep visitor-specific data between requests without saving empty sessions.
app.use(session({
    secret: process.env.SESSION_SECRET || "intex_secret",
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: "lax",
        secure: "auto"
    }
}));

// Checkboxes can arrive as one string or an array. Always treat them as an array.
function asList(value) {
    if (value == null || value === "") return [];
    return Array.isArray(value) ? value : [value];
}

function clientIp(req) {
    return (req.headers["x-forwarded-for"] || req.ip || "").toString().split(",")[0].trim();
}

// Count Monday–Friday between two dates. Used for the 5-day "Needs reply" flag.
function weekdayCount(fromDate, toDate) {
    let count = 0;
    let day = new Date(fromDate);
    day.setHours(0, 0, 0, 0);
    let end = new Date(toDate);
    end.setHours(0, 0, 0, 0);
    while (day < end) {
        let weekday = day.getDay();
        if (weekday !== 0 && weekday !== 6) count += 1;
        day.setDate(day.getDate() + 1);
    }
    return count;
}

function csvCell(value) {
    let text = value == null ? "" : String(value);
    if (/[",\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
    return text;
}

// Optional email for inquiry auto-replies and owner notices. MFA does not use email.
async function sendMail(to, subject, text) {
    if (!to) return;
    if (!process.env.SMTP_HOST) {
        console.log("MAIL (no SMTP_HOST):", to, subject, text);
        return;
    }
    let transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        secure: process.env.SMTP_SECURE === "1",
        auth: process.env.SMTP_USER ? {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASSWORD
        } : undefined
    });
    await transporter.sendMail({
        from: process.env.MAIL_FROM || process.env.SMTP_USER,
        to: to,
        subject: subject,
        text: text
    });
}

// Create the ERD tables if they are missing. Safe to run on every start.
async function ensureTables() {
    let db = getDb();

    if (!(await db.schema.hasTable("community"))) {
        await db.schema.createTable("community", function (table) {
            table.increments("community_id");
            table.string("community").notNullable();
            table.string("province");
        });
    }

    if (!(await db.schema.hasTable("project"))) {
        await db.schema.createTable("project", function (table) {
            table.increments("project_id");
            table.integer("community_id").references("community_id").inTable("community");
            table.string("project").notNullable();
            table.string("pillar");
            table.string("kind");
            table.text("description");
            table.date("start_date");
            table.text("self_sustaining_goal");
        });
    }

    if (!(await db.schema.hasTable("staff"))) {
        await db.schema.createTable("staff", function (table) {
            table.increments("staff_id");
            table.string("email").notNullable().unique();
            table.string("name").notNullable();
            table.string("role").notNullable();
            table.boolean("active").notNullable().defaultTo(true);
            table.boolean("password_set").notNullable().defaultTo(false);
            table.boolean("mfa_enrolled").notNullable().defaultTo(false);
            // Not on the ERD drawing: we need these two columns to actually log people in.
            table.string("password_hash");
            table.string("mfa_secret");
        });
    }
    if (!(await db.schema.hasColumn("staff", "password_hash"))) {
        await db.schema.table("staff", function (table) {
            table.string("password_hash");
        });
    }
    if (!(await db.schema.hasColumn("staff", "mfa_secret"))) {
        await db.schema.table("staff", function (table) {
            table.string("mfa_secret");
        });
    }

    if (!(await db.schema.hasTable("login_attempt"))) {
        await db.schema.createTable("login_attempt", function (table) {
            table.increments("login_id");
            table.integer("staff_id").references("staff_id").inTable("staff");
            table.timestamp("login_time").notNullable().defaultTo(db.fn.now());
            table.string("result").notNullable();
            table.string("ip_address");
        });
    }

    if (!(await db.schema.hasTable("field_entry"))) {
        await db.schema.createTable("field_entry", function (table) {
            table.increments("entry_id");
            table.integer("project_id").references("project_id").inTable("project");
            table.integer("recorded_by").references("staff_id").inTable("staff");
            table.integer("reviewed_by").references("staff_id").inTable("staff");
            table.date("entry_date");
            table.string("entry_type");
            table.decimal("latitude", 10, 6);
            table.decimal("longitude", 10, 6);
            table.integer("people_served");
            table.integer("employees");
            table.decimal("hours_worked", 10, 2);
            table.decimal("monthly_revenue", 12, 2);
            table.text("note");
            table.string("review_status");
            table.timestamp("reviewed_at");
        });
    }

    if (!(await db.schema.hasTable("entry_photo"))) {
        await db.schema.createTable("entry_photo", function (table) {
            table.increments("photo_id");
            table.integer("entry_id").references("entry_id").inTable("field_entry");
            table.integer("photo_number");
            table.string("photo_file");
            table.string("consent_name");
            table.date("consent_date");
            table.boolean("is_child");
            table.string("guardian_name");
        });
    }

    if (!(await db.schema.hasTable("prospect"))) {
        await db.schema.createTable("prospect", function (table) {
            table.increments("prospect_id");
            table.integer("owner_staff_id").references("staff_id").inTable("staff");
            table.integer("interest_project_id").references("project_id").inTable("project");
            table.string("email").notNullable();
            table.string("prospect_name").notNullable();
            table.string("prospect_kind");
            table.string("contact_name");
            table.string("relationship");
            table.string("source");
            table.text("message");
            table.string("source_page");
            table.string("university_program");
            table.string("organization");
            table.string("org_role");
            table.string("country");
            table.string("phone");
            table.string("giving_range");
            table.decimal("estimated_amount", 12, 2);
            table.string("currency");
            table.date("next_follow_up");
            table.boolean("consent_to_contact");
            table.boolean("newsletter");
            table.index("email");
            table.index("owner_staff_id");
        });
    }

    if (!(await db.schema.hasTable("prospect_pillar"))) {
        await db.schema.createTable("prospect_pillar", function (table) {
            table.increments("prospect_pillar_id");
            table.integer("prospect_id").notNullable().references("prospect_id").inTable("prospect");
            table.string("pillar").notNullable();
        });
    }

    if (!(await db.schema.hasTable("prospect_support"))) {
        await db.schema.createTable("prospect_support", function (table) {
            table.increments("prospect_support_id");
            table.integer("prospect_id").notNullable().references("prospect_id").inTable("prospect");
            table.string("support_type").notNullable();
        });
    }

    if (!(await db.schema.hasTable("prospect_note"))) {
        await db.schema.createTable("prospect_note", function (table) {
            table.increments("note_id");
            table.integer("prospect_id").notNullable().references("prospect_id").inTable("prospect");
            table.integer("author_staff_id").references("staff_id").inTable("staff");
            table.timestamp("note_at").notNullable().defaultTo(db.fn.now());
            table.text("note_text").notNullable();
        });
    }

    if (!(await db.schema.hasTable("status_change"))) {
        await db.schema.createTable("status_change", function (table) {
            table.increments("status_change_id");
            table.integer("prospect_id").notNullable().references("prospect_id").inTable("prospect");
            table.string("status_name").notNullable();
            table.timestamp("status_at").notNullable().defaultTo(db.fn.now());
            table.index("prospect_id");
        });
    }

    if (!(await db.schema.hasTable("page"))) {
        await db.schema.createTable("page", function (table) {
            table.increments("page_id");
            table.string("page_slug").notNullable().unique();
            table.string("page_name");
            table.string("page_kind");
            table.integer("published_version");
        });
    }

    if (!(await db.schema.hasTable("page_version"))) {
        await db.schema.createTable("page_version", function (table) {
            table.increments("page_version_id");
            table.integer("page_id").references("page_id").inTable("page");
            table.integer("saved_by").references("staff_id").inTable("staff");
            table.integer("version_number");
            table.timestamp("saved_at").defaultTo(db.fn.now());
            table.text("change_note");
        });
    }

    // Local-only test login so you can click through Inquiries and Users.
    if (isLocalDemo()) {
        let demoEmail = "demo@solomonrise.org";
        let demo = await db("staff").where({ email: demoEmail }).first();
        if (!demo) {
            let secret = generateSecret();
            let ids = await db("staff").insert({
                email: demoEmail,
                name: "Demo Admin",
                role: "admin",
                active: true,
                password_set: true,
                mfa_enrolled: false,
                password_hash: await bcrypt.hash("demo123", 10),
                mfa_secret: secret
            });
            let staffId = ids[0] && ids[0].staff_id ? ids[0].staff_id : ids[0];
            let prospectIds = await db("prospect").insert({
                owner_staff_id: staffId,
                email: "maya.chen@example.com",
                prospect_name: "Maya Chen",
                prospect_kind: "Person",
                relationship: "individual donor",
                source: "website inquiry",
                message: "I want to help pay school fees for member families.",
                source_page: "/donate",
                country: "United States",
                phone: "+1-801-555-0142",
                giving_range: "1000-2000",
                consent_to_contact: true,
                newsletter: true
            });
            let prospectId = prospectIds[0] && prospectIds[0].prospect_id ? prospectIds[0].prospect_id : prospectIds[0];
            await db("status_change").insert({ prospect_id: prospectId, status_name: "New" });
            await db("prospect_pillar").insert({ prospect_id: prospectId, pillar: "Education" });
            await db("prospect_note").insert({
                prospect_id: prospectId,
                author_staff_id: staffId,
                note_text: "Sample note so you can see the record page."
            });
        }
    }

    if (process.env.STAFF_SEED_EMAIL && process.env.STAFF_SEED_PASSWORD) {
        let seedEmail = process.env.STAFF_SEED_EMAIL.trim().toLowerCase();
        let existingSeed = await db("staff").where({ email: seedEmail }).first();
        if (!existingSeed) {
            await db("staff").insert({
                email: seedEmail,
                name: process.env.STAFF_SEED_NAME || "Admin",
                role: "admin",
                active: true,
                password_set: true,
                mfa_enrolled: false,
                password_hash: await bcrypt.hash(process.env.STAFF_SEED_PASSWORD, 10)
            });
        }
    }

    if (!(await db.schema.hasTable("block"))) {
        await db.schema.createTable("block", function (table) {
            table.increments("block_id");
            table.integer("page_version_id").references("page_version_id").inTable("page_version");
            table.integer("block_order");
            table.string("block_type");
            table.string("heading");
            table.text("text");
            table.string("photo_file");
            table.string("caption");
            table.string("button_label");
            table.string("button_link");
            table.string("record_type");
        });
    }

    await seedManagedPages();
}

function latestStatusQuery(db) {
    return db("status_change")
        .select("prospect_id")
        .select(db.raw("status_name as current_status"))
        .select(db.raw("status_at as status_at"))
        .whereRaw(
            "status_change_id in (select max(status_change_id) from status_change group by prospect_id)"
        );
}

async function loadStaff(staffId) {
    if (!staffId) return null;
    return getDb()("staff").where({ staff_id: staffId, active: true }).first();
}

// Send people to /admin if they are not signed in.
function requireStaff(req, res, next) {
    if (!req.session.staffId) {
        return res.redirect("/admin");
    }
    loadStaff(req.session.staffId).then(function (staff) {
        if (!staff) {
            req.session.destroy(function () {
                res.redirect("/admin");
            });
            return;
        }
        req.staff = staff;
        next();
    }).catch(next);
}

// Extra gate for admin-only or editor pages.
function requireRole() {
    let allowed = Array.prototype.slice.call(arguments);
    return function (req, res, next) {
        if (!req.staff || allowed.indexOf(req.staff.role) === -1) {
            return res.status(403).send("You do not have access to that page.");
        }
        next();
    };
}

function canEditCrm(staff) {
    return staff && (staff.role === "admin" || staff.role === "editor");
}

async function recentFailures(email, ip) {
    let db = getDb();
    let since = new Date(Date.now() - LOGIN_LOCK_MINUTES * 60 * 1000);
    let staff = await db("staff").where({ email: email }).first();
    let query = db("login_attempt").where("login_time", ">=", since).andWhere("result", "failure");
    if (staff) query = query.andWhere("staff_id", staff.staff_id);
    else query = query.whereNull("staff_id").andWhere("ip_address", ip);
    let rows = await query;
    return rows.length;
}

async function recordLogin(staffId, result, ip) {
    await getDb()("login_attempt").insert({
        staff_id: staffId || null,
        result: result,
        ip_address: ip
    });
}

function applyProspectFilters(db, query, reqQuery) {
    let mine = reqQuery.owner === "me";
    if (mine && reqQuery.staffId) {
        query = query.where("prospect.owner_staff_id", reqQuery.staffId);
    }
    if (reqQuery.status) {
        query = query.where("latest.current_status", reqQuery.status);
    }
    if (reqQuery.kind) {
        query = query.where("prospect.prospect_kind", reqQuery.kind);
    }
    if (reqQuery.owner_id) {
        query = query.where("prospect.owner_staff_id", reqQuery.owner_id);
    }
    if (reqQuery.pillar) {
        query = query.whereIn("prospect.prospect_id", function () {
            this.select("prospect_id").from("prospect_pillar").where("pillar", reqQuery.pillar);
        });
    }
    let extra = (reqQuery.extra_value || "").trim().toLowerCase();
    if (extra && reqQuery.extra_field === "email") {
        query = query.whereRaw("lower(prospect.email) like ?", ["%" + extra + "%"]);
    }
    if (extra && reqQuery.extra_field === "country") {
        query = query.whereRaw("lower(coalesce(prospect.country, '')) like ?", ["%" + extra + "%"]);
    }
    return query;
}

async function listProspects(reqQuery, staffId, pageSize) {
    let db = getDb();
    let size = pageSize || PAGE_SIZE;
    let page = Math.max(1, Number(reqQuery.page) || 1);
    let offset = (page - 1) * size;
    let filterQuery = Object.assign({}, reqQuery, { staffId: staffId });

    let base = db("prospect")
        .leftJoin(latestStatusQuery(db).as("latest"), "latest.prospect_id", "prospect.prospect_id")
        .leftJoin("staff as owner", "owner.staff_id", "prospect.owner_staff_id");

    base = applyProspectFilters(db, base, filterQuery);
    if (reqQuery.q) {
        let needle = "%" + String(reqQuery.q).toLowerCase() + "%";
        base = base.where(function () {
            this.whereRaw("lower(prospect.prospect_name) like ?", [needle])
                .orWhereRaw("lower(coalesce(prospect.email, '')) like ?", [needle])
                .orWhereRaw("lower(coalesce(prospect.organization, '')) like ?", [needle]);
        });
    }
    if (reqQuery.q) {
        let needle = "%" + String(reqQuery.q).toLowerCase() + "%";
        base = base.where(function () {
            this.whereRaw("lower(prospect.prospect_name) like ?", [needle])
                .orWhereRaw("lower(coalesce(prospect.email, '')) like ?", [needle])
                .orWhereRaw("lower(coalesce(prospect.organization, '')) like ?", [needle]);
        });
    }

    let countRow = await base.clone().countDistinct("prospect.prospect_id as total").first();
    let total = Number(countRow && countRow.total ? countRow.total : 0);

    let rows = await base.clone()
        .select(
            "prospect.prospect_id",
            "prospect.prospect_name",
            "prospect.email",
            "prospect.prospect_kind",
            "prospect.organization",
            "prospect.estimated_amount",
            "prospect.giving_range",
            "prospect.currency",
            "prospect.next_follow_up",
            "prospect.owner_staff_id",
            "owner.name as owner_name",
            "latest.current_status",
            "latest.status_at"
        )
        .orderBy("prospect.prospect_id", "desc")
        .limit(size)
        .offset(offset);

    let ids = rows.map(function (row) { return row.prospect_id; });
    let notes = ids.length
        ? await db("prospect_note").whereIn("prospect_id", ids).select("prospect_id", "note_at")
        : [];
    let notesByProspect = {};
    notes.forEach(function (note) {
        notesByProspect[note.prospect_id] = (notesByProspect[note.prospect_id] || 0) + 1;
    });

    rows.forEach(function (row) {
        let opened = row.status_at || new Date();
        row.needs_reply = row.current_status === "New"
            && !notesByProspect[row.prospect_id]
            && weekdayCount(opened, new Date()) >= 5;
    });

    return { rows: rows, total: total, page: page, pages: Math.max(1, Math.ceil(total / size)) };
}

function relationshipFromInquiry(type) {
    let map = {
        donor: "individual donor",
        funder: "institutional funder",
        university: "university",
        business: "business partnership",
        volunteer: "volunteer/mentor",
        other: "other"
    };
    return map[type] || type || null;
}

function pillarLabel(value) {
    let map = {
        education: "Education",
        "basic-needs": "Basic human needs",
        "job-creation": "Job creation"
    };
    return map[value] || value;
}

function supportLabel(value) {
    let map = {
        funding: "funding",
        "student-projects": "student projects",
        mentoring: "mentoring",
        expertise: "expertise",
        "in-kind": "in-kind"
    };
    return map[value] || value;
}

async function savePillarsAndSupport(prospectId, pillars, supports) {
    let db = getDb();
    await db("prospect_pillar").where({ prospect_id: prospectId }).del();
    await db("prospect_support").where({ prospect_id: prospectId }).del();
    for (let pillar of pillars) {
        if (!pillar) continue;
        await db("prospect_pillar").insert({ prospect_id: prospectId, pillar: pillarLabel(pillar) });
    }
    for (let support of supports) {
        if (!support) continue;
        await db("prospect_support").insert({ prospect_id: prospectId, support_type: supportLabel(support) });
    }
}

// sqlite insert() returns [id]. Postgres needs returning("id").
async function insertAndId(table, fields, idColumn) {
    let db = getDb();
    if (isLocalDemo()) {
        let ids = await db(table).insert(fields);
        return ids[0];
    }
    let rows = await db(table).insert(fields).returning(idColumn);
    let row = rows[0];
    return row && row[idColumn] != null ? row[idColumn] : row;
}

let MANAGED_PAGES = [
    { slug: "home", name: "Home", view: "index", path: "/" },
    { slug: "about", name: "About", view: "about", path: "/about" },
    { slug: "get-involved", name: "Get Involved", view: "get-involved", path: "/get-involved" }
];

function managedPage(slug) {
    return MANAGED_PAGES.find(function (page) {
        return page.slug === slug;
    });
}

function starterBlocks(slug) {
    if (slug === "home") {
        return [
            { block_type: "kicker", heading: "Rising Together, Caring Forever" },
            { block_type: "hero", heading: "Uplift families by bridging need and opportunity.", text: "Solomon Rise and Care Association serves families in the Solomon Islands through education, safer homes, clean water, and humanitarian help, one family at a time." },
            { block_type: "body", text: "The work is guided by gospel principles. Primary beneficiaries are members of The Church of Jesus Christ of Latter-day Saints. Assistance also reaches others in the community when Church leaders direct it." },
            { block_type: "cta", button_label: "Get involved", button_link: "/get-involved" },
            { block_type: "cta", button_label: "Contact", button_link: "/contact" },
            { block_type: "heading", heading: "Results as of November 2026" },
            { block_type: "stat", heading: "977", text: "children and youth kept in school through school fees" },
            { block_type: "stat", heading: "105", text: "WASH stations built, serving 450+ people with water, toilets, showers, and sinks" },
            { block_type: "stat", heading: "65", text: "widows and single mothers receiving food support" },
            { block_type: "stat", heading: "110", text: "local employees" },
            { block_type: "stat", heading: "600+", text: "microloans given while the earlier small-business loan model was tested" },
            { block_type: "body", text: "These figures are SR&C program data as of November 2026. Headline results will later be calculated from approved field entries, each with an as-of date." },
            { block_type: "heading", heading: "Three ways the work happens" },
            { block_type: "pillar", heading: "Education", text: "Tuition from nursery through Form 7, the local equivalent of K–12. SRCA is an authorized provider of Church P-13 education funds. Uniforms, books, and supplies go only to families with no income. Mentoring covers academic and spiritual growth.", photo_file: "/images/education-visit.jpg", caption: "A classroom visit with students in green uniforms." },
            { block_type: "pillar", heading: "Clean water and shelter", text: "Water tanks, sinks, and sanitation at family homes. Structural repairs for widows, the elderly, and single parents, and homes reinforced against cyclones. Local crews do the building, so the work also creates jobs.", photo_file: "/images/home-construction.jpg", caption: "Local crews building a house." },
            { block_type: "pillar", heading: "Job creation", text: "About 9,000 young Solomon Islanders enter the job market each year, and only about 2,100 formal jobs are created. Most of the microloans did not last, because most borrowers had never held a job. The model now is a job first, then a business of their own.", button_label: "Our businesses", button_link: "/businesses" },
            { block_type: "cta", button_label: "Our work", button_link: "/work" },
            { block_type: "heading", heading: "How a family is included" },
            { block_type: "body", text: "Needs are found by local Church leaders, Relief Society sisters, and ministering visits. A local team in Honiara, including field officers, runs the work. Funding has come mainly from Corey and Janis Lindley in the United States, with other donors and potential Church grants. The association is widening that donor base." },
            { block_type: "cta", button_label: "About the association", button_link: "/about" }
        ];
    }
    if (slug === "about") {
        return [
            { block_type: "kicker", heading: "Rising Together, Caring Forever" },
            { block_type: "hero", heading: "About Solomon Rise and Care", text: "A charitable association in Honiara, founded with Solomon Islanders after Corey and Janis Lindley served an 18-month mission there." },
            { block_type: "heading", heading: "Our story" },
            { block_type: "body", text: "Solomon Rise and Care Association is a non-profit charitable association in the Solomon Islands, registered as CT 134 of 2026 under the Charitable Trust Act. A local team in Honiara runs the programs. Primary beneficiaries are members of The Church of Jesus Christ of Latter-day Saints. Help also reaches others in the community when Church leaders direct it." },
            { block_type: "body", text: "The vision is to uplift families by bridging the gap between need and opportunity, with dignity, faith, and self-reliance. The work is guided by gospel principles, humility, and a commitment to sustainable change, one family at a time." },
            { block_type: "heading", heading: "Founders" },
            { block_type: "pillar", heading: "Corey and Janis Lindley", text: "Corey and Janis Lindley founded the association with local Solomon Islanders after living in the country on an 18-month mission for The Church of Jesus Christ of Latter-day Saints. They continue to fund the work. They love the people of the Solomon Islands and feel a stewardship to use a portion of what they have been given to help communities there.\n\nCorey spent his career in the wellness industry, including as CFO of Nu Skin Enterprises and as CFO and later CEO of doTERRA International. Janis founded and supports several charities, including Bridle Up Hope in Mapleton, an equine-therapy program for girls and women. They have eight children and 31 grandchildren.", photo_file: "/images/founders-community.jpg", caption: "Corey and Janis Lindley standing with families on a beach in the Solomon Islands." },
            { block_type: "heading", heading: "The Honiara team" },
            { block_type: "pillar", heading: "Field officers", text: "Field officers and other staff, all active members of the Church, carry out the projects. Needs are assessed through local Church leaders, Relief Society sisters, and ministering assignments. Decisions are made by a committee in consultation with donors and partners.", photo_file: "/images/field-officers.jpg", caption: "Two Solomon Rise and Care field officers in blue shirts standing on a porch in Honiara." },
            { block_type: "heading", heading: "What we do" },
            { block_type: "pillar", heading: "Education", text: "Tuition from nursery to Form 7, school essentials for families with no income, mentoring, and, where possible, higher education and vocational training." },
            { block_type: "pillar", heading: "Homes and water", text: "Repairs for widows, the elderly, and single parents. Water tanks, sinks, and sanitation so families have safe drinking water." },
            { block_type: "pillar", heading: "Humanitarian help", text: "Aid during emergencies and disasters, and support for widows, the elderly, and families with disabilities, in partnership with local Church leaders." },
            { block_type: "cta", button_label: "Our work", button_link: "/work" },
            { block_type: "cta", button_label: "Contact", button_link: "/contact" }
        ];
    }
    return [
        { block_type: "kicker", heading: "Join the work" },
        { block_type: "hero", heading: "Bring your support, skills, or ideas.", text: "Solomon Rise and Care is widening its donor base beyond the Lindley family. People, universities, and businesses can help families in the Solomon Islands stay in school, live in safer homes, and learn a job." },
        { block_type: "body", text: "Choose the path that fits you. We’ll use your inquiry to understand what you have in mind and who should follow up." },
        { block_type: "heading", heading: "Ways to get involved" },
        { block_type: "pillar", heading: "Give or fund the work", text: "Support education, clean water and shelter, or locally led job creation. Funders can also contact us to discuss priorities, proposals, and reporting.", button_label: "Talk with us about giving", button_link: "/contact?type=donor", caption: "I represent a foundation or funder", record_type: "/contact?type=funder" },
        { block_type: "pillar", heading: "Partner as a university", text: "Bring a student team’s skills to a practical challenge. Tell us about your program, the problem you hope to work on, and the kind of support your team needs.", button_label: "Discuss a university project", button_link: "/contact?type=university" },
        { block_type: "pillar", heading: "Partner as a business", text: "Share business expertise, mentoring, or in-kind support, or explore ways to work with SR&C’s local businesses.", button_label: "Explore a business partnership", button_link: "/contact?type=business" },
        { block_type: "heading", heading: "Have a different way to help?" },
        { block_type: "body", text: "Volunteers and mentors can share their experience, time, or professional skills. Tell us what you would like to contribute and we’ll route your message to the right person." },
        { block_type: "cta", button_label: "Offer to volunteer or mentor", button_link: "/contact?type=volunteer" },
        { block_type: "cta", button_label: "Learn about our work", button_link: "/work" }
    ];
}

async function seedManagedPages() {
    let db = getDb();
    for (let page of MANAGED_PAGES) {
        let existing = await db("page").where({ page_slug: page.slug }).first();
        if (existing) continue;
        let pageId = await insertAndId("page", {
            page_slug: page.slug,
            page_name: page.name,
            page_kind: "blocks",
            published_version: 1
        }, "page_id");
        let versionId = await insertAndId("page_version", {
            page_id: pageId,
            version_number: 1,
            change_note: "Starter copy from the EJS page"
        }, "page_version_id");
        let order = 0;
        for (let block of starterBlocks(page.slug)) {
            order += 1;
            await db("block").insert({
                page_version_id: versionId,
                block_order: order,
                block_type: block.block_type,
                heading: block.heading || null,
                text: block.text || null,
                photo_file: block.photo_file || null,
                caption: block.caption || null,
                button_label: block.button_label || null,
                button_link: block.button_link || null,
                record_type: block.record_type || null
            });
        }
    }
}

async function pageBySlug(slug) {
    return getDb()("page").where({ page_slug: slug }).first();
}

async function versionFor(page, versionNumber) {
    let db = getDb();
    if (versionNumber) {
        return db("page_version").where({ page_id: page.page_id, version_number: versionNumber }).first();
    }
    return db("page_version").where({ page_id: page.page_id }).orderBy("version_number", "desc").first();
}

async function blocksForVersion(version) {
    if (!version) return [];
    return getDb()("block").where({ page_version_id: version.page_version_id }).orderBy("block_order");
}

async function publishedBlocks(slug) {
    let page = await pageBySlug(slug);
    if (!page || !page.published_version) return [];
    let version = await versionFor(page, page.published_version);
    return blocksForVersion(version);
}

async function renderManagedPage(slug, res, extra) {
    let meta = managedPage(slug);
    let blocks = [];
    try {
        blocks = await publishedBlocks(slug);
    } catch (err) {
        console.error(err);
    }
    res.render(meta.view, Object.assign({ blocks: blocks, previewNote: null }, extra || {}));
}

function canEditPages(staff) {
    return staff && (staff.role === "admin" || staff.role === "editor");
}

// Beanstalk health checks. /ready uses Knex so we know Postgres is reachable.
app.get("/health/live", (_req, res) => res.json({ status: "live" }));
app.get("/health/ready", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    // Beanstalk "ready" means Postgres is up. Local sqlite does not count.
    if (!process.env.DB_HOST) {
        return res.status(503).json({ status: "not ready" });
    }
    try {
        await getDb().raw("select 1");
        res.json({ status: "ready" });
    } catch {
        res.status(503).json({ status: "not ready" });
    }
});

app.get("/", async (req, res) => {
    console.log(req.hostname);
    console.log(req.url);
    await renderManagedPage("home", res);
});

app.get("/about", async (req, res) => {
    await renderManagedPage("about", res);
});

app.get("/work", (req, res) => {
    res.render("work");
});

app.get("/impact", (req, res) => {
    res.render("impact");
});

app.get("/businesses", (req, res) => {
    res.render("businesses");
});

app.get("/accountability", (req, res) => {
    res.render("accountability");
});

app.get("/donate", (req, res) => {
    res.render("donation");
});

app.get("/get-involved", async (req, res) => {
    await renderManagedPage("get-involved", res);
});

// Public inquiry form. POST inserts a prospect row; that is the inquiry table in the CRM.
app.get("/contact", (req, res) => {
    // Keep only inquiry types that the contact form recognizes, then pass the selection to its template.
    let inquiryTypes = ["donor", "funder", "university", "business", "volunteer", "other"];
    let inquiryType = inquiryTypes.includes(req.query.type) ? req.query.type : "";
    res.render("contact", {
        inquiryType: inquiryType,
        sent: req.query.sent === "1"
    });
});

app.post("/contact", async (req, res) => {
    if (req.body.company_url) {
        return res.redirect("/contact?sent=1");
    }
    let ip = clientIp(req);
    try {
        let db = getDb();
        let hourAgo = new Date(Date.now() - 60 * 60 * 1000);
        let recent = await db("prospect")
            .where("email", req.body.email)
            .andWhere("source", "website inquiry")
            .count("prospect_id as total")
            .first();
        let sameIp = await db("login_attempt")
            .where("ip_address", ip)
            .andWhere("login_time", ">=", hourAgo)
            .count("login_id as total")
            .first();
        if (Number(sameIp && sameIp.total) > 30) {
            return res.status(429).send("Please try again later.");
        }

        let email = (req.body.email || "").trim().toLowerCase();
        let name = (req.body.name || "").trim();
        if (!email || !name || req.body.consent !== "yes") {
            return res.status(400).send("Name, email, and consent are required.");
        }

        // Each form submit is a new inquiry row (prospect table). Same email still shows as a repeat on the record.
        let kind = req.body.organization ? "Organization" : "Person";
        let fields = {
            email: email,
            prospect_name: name,
            prospect_kind: kind,
            contact_name: kind === "Organization" ? name : null,
            relationship: relationshipFromInquiry(req.body.inquiryType),
            source: "website inquiry",
            message: req.body.message || null,
            source_page: req.body.sourcePage || "/contact",
            university_program: req.body.universityProgram || null,
            organization: req.body.organization || null,
            org_role: null,
            country: req.body.country || null,
            phone: req.body.phone || null,
            giving_range: req.body.givingRange || null,
            consent_to_contact: true,
            newsletter: req.body.newsletter === "yes"
        };

        let prospectId = await insertAndId("prospect", fields, "prospect_id");
        await db("status_change").insert({
            prospect_id: prospectId,
            status_name: "New"
        });

        await savePillarsAndSupport(prospectId, asList(req.body.pillars), asList(req.body.supportTypes));

        await sendMail(
            email,
            "We received your message — Solomon Rise & Care",
            "Thank you for contacting Solomon Rise & Care. A staff member will follow up."
        );

        void recent;
        res.redirect("/contact?sent=1");
    } catch (err) {
        console.error(err);
        res.status(503).send("The inquiry could not be saved right now.");
    }
});

// Staff login: email + password, then authenticator app code.
app.get("/admin", (req, res) => {
    if (req.session.staffId) {
        return res.redirect("/admin/prospects");
    }
    res.render("admin", { error: req.query.error === "1", localDemo: isLocalDemo() });
});

app.post("/admin/login", async (req, res) => {
    let email = (req.body.email || "").trim().toLowerCase();
    let password = req.body.password || "";
    let ip = clientIp(req);
    try {
        // Same generic error for a bad email, a bad password, or too many tries.
        if (await recentFailures(email, ip) >= LOGIN_LOCK_AFTER) {
            return res.redirect("/admin?error=1");
        }
        let staff = await getDb()("staff").where({ email: email, active: true }).first();
        let passwordOk = staff && staff.password_hash && await bcrypt.compare(password, staff.password_hash);
        if (!passwordOk) {
            await recordLogin(staff ? staff.staff_id : null, "failure", ip);
            return res.redirect("/admin?error=1");
        }
        // Password is good. Do not set staffId yet — they still need the app code.
        req.session.pendingStaffId = staff.staff_id;
        res.redirect("/admin/mfa");
    } catch (err) {
        console.error(err);
        res.redirect("/admin?error=1");
    }
});

// First visit: if they have not set up an app yet, make a secret and show it.
app.get("/admin/mfa", async (req, res) => {
    if (!req.session.pendingStaffId) {
        return res.redirect("/admin");
    }
    try {
        let staff = await getDb()("staff").where({ staff_id: req.session.pendingStaffId }).first();
        if (!staff) {
            return res.redirect("/admin");
        }
        let setupSecret = null;
        let otpauth = null;
        if (!staff.mfa_enrolled) {
            if (!staff.mfa_secret) {
                // TOTP secret. The phone app turns this into a new 6-digit code every 30 seconds.
                let secret = generateSecret();
                await getDb()("staff").where({ staff_id: staff.staff_id }).update({ mfa_secret: secret });
                staff.mfa_secret = secret;
            }
            setupSecret = staff.mfa_secret;
            otpauth = await Promise.resolve(generateURI({
                issuer: "Solomon Rise and Care",
                label: staff.email,
                secret: staff.mfa_secret
            }));
        }
        let testCode = isLocalDemo() && staff.mfa_secret ? await generate({ secret: staff.mfa_secret }) : null;
        res.render("admin-mfa", { error: false, setupSecret: setupSecret, otpauth: otpauth, testCode: testCode });
    } catch (err) {
        console.error(err);
        res.redirect("/admin?error=1");
    }
});

app.post("/admin/mfa", async (req, res) => {
    let code = (req.body.code || "").trim();
    let ip = clientIp(req);
    try {
        if (!req.session.pendingStaffId) {
            return res.redirect("/admin");
        }
        let staff = await getDb()("staff").where({ staff_id: req.session.pendingStaffId }).first();
        if (!staff || !staff.mfa_secret) {
            return res.redirect("/admin");
        }
        let result = await verify({ secret: staff.mfa_secret, token: code });
        if (!result.valid) {
            await recordLogin(staff.staff_id, "failure", ip);
            return res.render("admin-mfa", {
                error: true,
                setupSecret: staff.mfa_enrolled ? null : staff.mfa_secret,
                otpauth: staff.mfa_enrolled ? null : await Promise.resolve(generateURI({
                    issuer: "Solomon Rise and Care",
                    label: staff.email,
                    secret: staff.mfa_secret
                })),
                testCode: isLocalDemo() ? await generate({ secret: staff.mfa_secret }) : null
            });
        }
        await getDb()("staff").where({ staff_id: staff.staff_id }).update({ mfa_enrolled: true });
        await recordLogin(staff.staff_id, "success", ip);
        req.session.staffId = staff.staff_id;
        req.session.pendingStaffId = null;
        res.redirect("/admin/prospects");
    } catch (err) {
        console.error(err);
        res.redirect("/admin?error=1");
    }
});

app.get("/admin/logout", (req, res) => {
    req.session.destroy(function () {
        res.redirect("/admin");
    });
});

app.get("/admin/pages", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    try {
        let rows = await getDb()("page").whereIn("page_slug", MANAGED_PAGES.map(function (page) {
            return page.slug;
        })).orderBy("page_name");
        res.render("admin-pages", {
            staff: req.staff,
            pages: rows,
            canEdit: canEditPages(req.staff),
            saved: req.query.saved === "1",
            published: req.query.published === "1"
        });
    } catch (err) {
        console.error(err);
        res.status(503).send("Pages could not be loaded.");
    }
});

app.get("/admin/pages/:slug/preview", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let meta = managedPage(req.params.slug);
    if (!meta) return res.status(404).send("Page not found.");
    try {
        let page = await pageBySlug(meta.slug);
        let version = await versionFor(page);
        let blocks = await blocksForVersion(version);
        res.render(meta.view, { blocks: blocks, previewNote: "Draft preview. This is not the public page yet." });
    } catch (err) {
        console.error(err);
        res.status(503).send("The preview could not be loaded.");
    }
});

app.get("/admin/pages/:slug", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let meta = managedPage(req.params.slug);
    if (!meta) return res.status(404).send("Page not found.");
    try {
        let page = await pageBySlug(meta.slug);
        if (!page) return res.status(404).send("Page not found.");
        let version = await versionFor(page);
        let blocks = await blocksForVersion(version);
        let versions = await getDb()("page_version").where({ page_id: page.page_id }).orderBy("version_number", "desc");
        res.render("admin-page-edit", {
            staff: req.staff,
            meta: meta,
            page: page,
            blocks: blocks,
            versions: versions,
            canEdit: canEditPages(req.staff)
        });
    } catch (err) {
        console.error(err);
        res.status(503).send("The page could not be loaded.");
    }
});

app.post("/admin/pages/:slug", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let meta = managedPage(req.params.slug);
    if (!meta) return res.status(404).send("Page not found.");
    try {
        let db = getDb();
        let page = await pageBySlug(meta.slug);
        let latest = await versionFor(page);
        let nextNumber = latest ? latest.version_number + 1 : 1;
        let versionId = await insertAndId("page_version", {
            page_id: page.page_id,
            saved_by: req.staff.staff_id,
            version_number: nextNumber,
            change_note: req.body.change_note || "Draft saved"
        }, "page_version_id");
        let types = asList(req.body.block_type);
        let headings = asList(req.body.heading);
        let texts = asList(req.body.text);
        let photos = asList(req.body.photo_file);
        let captions = asList(req.body.caption);
        let buttons = asList(req.body.button_label);
        let links = asList(req.body.button_link);
        let extras = asList(req.body.record_type);
        for (let i = 0; i < types.length; i += 1) {
            await db("block").insert({
                page_version_id: versionId,
                block_order: i + 1,
                block_type: types[i],
                heading: headings[i] || null,
                text: texts[i] || null,
                photo_file: photos[i] || null,
                caption: captions[i] || null,
                button_label: buttons[i] || null,
                button_link: links[i] || null,
                record_type: extras[i] || null
            });
        }
        res.redirect("/admin/pages/" + meta.slug + "?saved=1");
    } catch (err) {
        console.error(err);
        res.status(503).send("The draft could not be saved.");
    }
});

app.post("/admin/pages/:slug/publish", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let meta = managedPage(req.params.slug);
    if (!meta) return res.status(404).send("Page not found.");
    try {
        let page = await pageBySlug(meta.slug);
        let latest = await versionFor(page);
        if (!latest) return res.status(400).send("Save a draft first.");
        await getDb()("page").where({ page_id: page.page_id }).update({ published_version: latest.version_number });
        res.redirect("/admin/pages?published=1");
    } catch (err) {
        console.error(err);
        res.status(503).send("The page could not be published.");
    }
});

app.post("/admin/pages/:slug/restore", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let meta = managedPage(req.params.slug);
    if (!meta) return res.status(404).send("Page not found.");
    try {
        let db = getDb();
        let page = await pageBySlug(meta.slug);
        let source = await versionFor(page, Number(req.body.version_number));
        if (!source) return res.status(404).send("Version not found.");
        let blocks = await blocksForVersion(source);
        let latest = await versionFor(page);
        let nextNumber = latest ? latest.version_number + 1 : 1;
        let versionId = await insertAndId("page_version", {
            page_id: page.page_id,
            saved_by: req.staff.staff_id,
            version_number: nextNumber,
            change_note: "Restored version " + source.version_number
        }, "page_version_id");
        for (let block of blocks) {
            await db("block").insert({
                page_version_id: versionId,
                block_order: block.block_order,
                block_type: block.block_type,
                heading: block.heading,
                text: block.text,
                photo_file: block.photo_file,
                caption: block.caption,
                button_label: block.button_label,
                button_link: block.button_link,
                record_type: block.record_type
            });
        }
        res.redirect("/admin/pages/" + meta.slug + "?saved=1");
    } catch (err) {
        console.error(err);
        res.status(503).send("That version could not be restored.");
    }
});

// Prospects list = Salesforce "opportunities" list, backed by the prospect table.
app.get("/admin/prospects", requireStaff, async (req, res) => {
    try {
        let list = await listProspects(req.query, req.staff.staff_id);
        let owners = await getDb()("staff").where({ active: true }).orderBy("name").select("staff_id", "name");
        res.render("admin-prospects", {
            staff: req.staff,
            prospects: list.rows,
            total: list.total,
            page: list.page,
            pages: list.pages,
            query: req.query,
            owners: owners,
            statuses: PROSPECT_STATUSES,
            kinds: PROSPECT_KINDS,
            pillars: PILLARS,
            canExport: req.staff.role === "admin",
            canEdit: canEditCrm(req.staff)
        });
    } catch (err) {
        console.error(err);
        res.status(503).send("Inquiries could not be loaded.");
    }
});

app.get("/admin/prospects.csv", requireStaff, requireRole("admin"), async (req, res) => {
    try {
        req.query.page = "1";
        let list = await listProspects(req.query, req.staff.staff_id, 5000);
        let lines = [["prospect_id", "prospect_name", "email", "prospect_kind", "organization", "status", "owner"].join(",")];
        list.rows.forEach(function (row) {
            lines.push([
                csvCell(row.prospect_id),
                csvCell(row.prospect_name),
                csvCell(row.email),
                csvCell(row.prospect_kind),
                csvCell(row.organization),
                csvCell(row.current_status),
                csvCell(row.owner_name)
            ].join(","));
        });
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", "attachment; filename=prospects.csv");
        res.send(lines.join("\n"));
    } catch (err) {
        console.error(err);
        res.status(503).send("Export failed.");
    }
});

app.get("/admin/prospects/new", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let owners = await getDb()("staff").where({ active: true }).orderBy("name").select("staff_id", "name");
    let projects = await getDb()("project").orderBy("project").select("project_id", "project");
    res.render("admin-prospect-edit", {
        staff: req.staff,
        prospect: {},
        pillarsSelected: [],
        supportsSelected: [],
        owners: owners,
        projects: projects,
        statuses: PROSPECT_STATUSES,
        kinds: PROSPECT_KINDS,
        pillars: PILLARS,
        supports: SUPPORT_TYPES,
        isNew: true
    });
});

app.post("/admin/prospects/new", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    try {
        let db = getDb();
        let inserted = await insertAndId("prospect", {
            owner_staff_id: req.body.owner_staff_id || null,
            interest_project_id: req.body.interest_project_id || null,
            email: (req.body.email || "").trim().toLowerCase(),
            prospect_name: req.body.prospect_name,
            prospect_kind: req.body.prospect_kind,
            contact_name: req.body.contact_name || null,
            relationship: req.body.relationship || null,
            source: req.body.source || "staff",
            message: req.body.message || null,
            source_page: req.body.source_page || null,
            university_program: req.body.university_program || null,
            organization: req.body.organization || null,
            org_role: req.body.org_role || null,
            country: req.body.country || null,
            phone: req.body.phone || null,
            giving_range: req.body.giving_range || null,
            estimated_amount: req.body.estimated_amount || null,
            currency: req.body.currency || null,
            next_follow_up: req.body.next_follow_up || null,
            consent_to_contact: req.body.consent_to_contact === "yes",
            newsletter: req.body.newsletter === "yes"
        }, "prospect_id");
        let prospectId = inserted;
        await db("status_change").insert({
            prospect_id: prospectId,
            status_name: req.body.status_name || "New"
        });
        await savePillarsAndSupport(prospectId, asList(req.body.pillars), asList(req.body.supports));
        if (req.body.owner_staff_id) {
            let owner = await db("staff").where({ staff_id: req.body.owner_staff_id }).first();
            if (owner) {
                await sendMail(owner.email, "An inquiry was assigned to you", req.body.prospect_name + " is now assigned to you.");
            }
        }
        res.redirect("/admin/prospects/" + prospectId);
    } catch (err) {
        console.error(err);
        res.status(503).send("The inquiry could not be saved.");
    }
});

app.get("/admin/prospects/:id", requireStaff, async (req, res) => {
    try {
        let db = getDb();
        let prospect = await db("prospect")
            .leftJoin("staff as owner", "owner.staff_id", "prospect.owner_staff_id")
            .leftJoin("project", "project.project_id", "prospect.interest_project_id")
            .where("prospect.prospect_id", req.params.id)
            .select("prospect.*", "owner.name as owner_name", "project.project as interest_project")
            .first();
        if (!prospect) return res.status(404).send("Inquiry not found.");
        let latest = await db("status_change").where({ prospect_id: prospect.prospect_id }).orderBy("status_change_id", "desc").first();
        let history = await db("status_change").where({ prospect_id: prospect.prospect_id }).orderBy("status_at", "desc");
        let notes = await db("prospect_note")
            .leftJoin("staff as author", "author.staff_id", "prospect_note.author_staff_id")
            .where("prospect_note.prospect_id", prospect.prospect_id)
            .select("prospect_note.*", "author.name as author_name")
            .orderBy("note_at", "desc");
        let pillars = await db("prospect_pillar").where({ prospect_id: prospect.prospect_id });
        let supports = await db("prospect_support").where({ prospect_id: prospect.prospect_id });
        let owners = await db("staff").where({ active: true }).orderBy("name").select("staff_id", "name");
        let sameEmail = await db("prospect").where({ email: prospect.email }).count("prospect_id as total").first();
        res.render("admin-prospect", {
            staff: req.staff,
            prospect: prospect,
            currentStatus: latest ? latest.status_name : "New",
            history: history,
            notes: notes,
            pillars: pillars,
            supports: supports,
            owners: owners,
            statuses: PROSPECT_STATUSES,
            canEdit: canEditCrm(req.staff),
            sameEmailCount: Number(sameEmail.total || 1)
        });
    } catch (err) {
        console.error(err);
        res.status(503).send("The prospect could not be loaded.");
    }
});

app.get("/admin/prospects/:id/edit", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let db = getDb();
    let prospect = await db("prospect").where({ prospect_id: req.params.id }).first();
        if (!prospect) return res.status(404).send("Inquiry not found.");
    let latest = await db("status_change").where({ prospect_id: prospect.prospect_id }).orderBy("status_change_id", "desc").first();
    prospect.status_name = latest ? latest.status_name : "New";
    let pillarsSelected = (await db("prospect_pillar").where({ prospect_id: prospect.prospect_id })).map(function (row) { return row.pillar; });
    let supportsSelected = (await db("prospect_support").where({ prospect_id: prospect.prospect_id })).map(function (row) { return row.support_type; });
    let owners = await db("staff").where({ active: true }).orderBy("name").select("staff_id", "name");
    let projects = await db("project").orderBy("project").select("project_id", "project");
    res.render("admin-prospect-edit", {
        staff: req.staff,
        prospect: prospect,
        pillarsSelected: pillarsSelected,
        supportsSelected: supportsSelected,
        owners: owners,
        projects: projects,
        statuses: PROSPECT_STATUSES,
        kinds: PROSPECT_KINDS,
        pillars: PILLARS,
        supports: SUPPORT_TYPES,
        isNew: false
    });
});

app.post("/admin/prospects/:id/edit", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    try {
        let db = getDb();
        let previous = await db("prospect").where({ prospect_id: req.params.id }).first();
        if (!previous) return res.status(404).send("Inquiry not found.");
        await db("prospect").where({ prospect_id: req.params.id }).update({
            owner_staff_id: req.body.owner_staff_id || null,
            interest_project_id: req.body.interest_project_id || null,
            email: (req.body.email || "").trim().toLowerCase(),
            prospect_name: req.body.prospect_name,
            prospect_kind: req.body.prospect_kind,
            contact_name: req.body.contact_name || null,
            relationship: req.body.relationship || null,
            source: req.body.source || previous.source,
            message: req.body.message || null,
            source_page: req.body.source_page || null,
            university_program: req.body.university_program || null,
            organization: req.body.organization || null,
            org_role: req.body.org_role || null,
            country: req.body.country || null,
            phone: req.body.phone || null,
            giving_range: req.body.giving_range || null,
            estimated_amount: req.body.estimated_amount || null,
            currency: req.body.currency || null,
            next_follow_up: req.body.next_follow_up || null,
            consent_to_contact: req.body.consent_to_contact === "yes",
            newsletter: req.body.newsletter === "yes"
        });
        await savePillarsAndSupport(req.params.id, asList(req.body.pillars), asList(req.body.supports));
        if (req.body.owner_staff_id && String(req.body.owner_staff_id) !== String(previous.owner_staff_id || "")) {
            let owner = await db("staff").where({ staff_id: req.body.owner_staff_id }).first();
            if (owner) {
                await sendMail(owner.email, "An inquiry was assigned to you", req.body.prospect_name + " is now assigned to you.");
            }
        }
        res.redirect("/admin/prospects/" + req.params.id);
    } catch (err) {
        console.error(err);
        res.status(503).send("The inquiry could not be saved.");
    }
});

app.post("/admin/prospects/:id/status", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    if (PROSPECT_STATUSES.indexOf(req.body.status_name) === -1) {
        return res.status(400).send("Unknown status.");
    }
    await getDb()("status_change").insert({
        prospect_id: req.params.id,
        status_name: req.body.status_name
    });
    res.redirect("/admin/prospects/" + req.params.id);
});

app.post("/admin/prospects/:id/owner", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    let db = getDb();
    let previous = await db("prospect").where({ prospect_id: req.params.id }).first();
    await db("prospect").where({ prospect_id: req.params.id }).update({
        owner_staff_id: req.body.owner_staff_id || null
    });
    if (req.body.owner_staff_id && previous && String(req.body.owner_staff_id) !== String(previous.owner_staff_id || "")) {
        let owner = await db("staff").where({ staff_id: req.body.owner_staff_id }).first();
        if (owner) {
            await sendMail(owner.email, "A prospect was assigned to you", (previous.prospect_name || "A prospect") + " is now assigned to you.");
        }
    }
    res.redirect("/admin/prospects/" + req.params.id);
});

app.post("/admin/prospects/:id/notes", requireStaff, requireRole("admin", "editor"), async (req, res) => {
    if (!(req.body.note_text || "").trim()) {
        return res.redirect("/admin/prospects/" + req.params.id);
    }
    await getDb()("prospect_note").insert({
        prospect_id: req.params.id,
        author_staff_id: req.staff.staff_id,
        note_text: req.body.note_text.trim()
    });
    res.redirect("/admin/prospects/" + req.params.id);
});

// Users tab. Matches the staff table on the ERD.
app.get("/admin/staff", requireStaff, requireRole("admin"), async (req, res) => {
    let people = await getDb()("staff").orderBy("name");
    res.render("admin-staff", { staff: req.staff, people: people });
});

app.get("/admin/staff/new", requireStaff, requireRole("admin"), (req, res) => {
    res.render("admin-staff-edit", { staff: req.staff, person: {}, isNew: true, roles: STAFF_ROLES });
});

app.post("/admin/staff/new", requireStaff, requireRole("admin"), async (req, res) => {
    try {
        let passwordHash = null;
        let passwordSet = false;
        if (req.body.password) {
            passwordHash = await bcrypt.hash(req.body.password, 10);
            passwordSet = true;
        }
        await getDb()("staff").insert({
            email: (req.body.email || "").trim().toLowerCase(),
            name: req.body.name,
            role: STAFF_ROLES.indexOf(req.body.role) === -1 ? "viewer" : req.body.role,
            active: req.body.active !== "no",
            password_set: passwordSet,
            mfa_enrolled: false,
            password_hash: passwordHash
        });
        res.redirect("/admin/staff");
    } catch (err) {
        console.error(err);
        res.status(503).send("The user could not be saved.");
    }
});

app.get("/admin/staff/:id/edit", requireStaff, requireRole("admin"), async (req, res) => {
    let person = await getDb()("staff").where({ staff_id: req.params.id }).first();
    if (!person) return res.status(404).send("Staff member not found.");
    res.render("admin-staff-edit", { staff: req.staff, person: person, isNew: false, roles: STAFF_ROLES });
});

app.post("/admin/staff/:id/edit", requireStaff, requireRole("admin"), async (req, res) => {
    try {
        let updates = {
            email: (req.body.email || "").trim().toLowerCase(),
            name: req.body.name,
            role: STAFF_ROLES.indexOf(req.body.role) === -1 ? "viewer" : req.body.role,
            active: req.body.active !== "no"
        };
        if (req.body.password) {
            updates.password_hash = await bcrypt.hash(req.body.password, 10);
            updates.password_set = true;
        }
        // Lets them scan a new authenticator app on the next sign-in.
        if (req.body.reset_mfa === "yes") {
            updates.mfa_enrolled = false;
            updates.mfa_secret = null;
        }
        await getDb()("staff").where({ staff_id: req.params.id }).update(updates);
        res.redirect("/admin/staff");
    } catch (err) {
        console.error(err);
        res.status(503).send("The user could not be saved.");
    }
});

if (require.main === module) {
    const server = app.listen(process.env.PORT || 3000, "0.0.0.0", async () => {
        try {
            await ensureTables();
            console.log("INTEX listening");
        } catch (err) {
            console.error("Database tables could not be created", err.message);
            console.log("INTEX listening");
        }
    });
    process.on("SIGTERM", () => {
        server.close(async () => {
            await closeDb();
            process.exit(0);
        });
        setTimeout(() => process.exit(1), 10000).unref();
    });
}
module.exports = app;
module.exports.ensureTables = ensureTables;
module.exports.closeDb = closeDb;
